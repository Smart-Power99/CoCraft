import { randomUUID } from "node:crypto";
import { now } from "./db.mjs";
import { fail } from "./http.mjs";

export const userRef = (id, name) => id ? { id, name } : null;

export function toFileRef(row) {
  return {
    id: row.id, mediaType: row.media_type, size: row.size, width: row.width, height: row.height,
    url: `/api/files/${row.id}`,
  };
}

function toMessage(row, attachments) {
  return {
    id: row.id, roomId: row.room_id, seq: row.seq, rev: row.rev, kind: row.kind,
    text: row.text, reasoning: row.reasoning, reasoningMs: row.reasoning_ms,
    attachments,
    createdAt: row.created_at, updatedAt: row.updated_at,
    author: userRef(row.author_id, row.author_name),
    clientId: row.client_id, askAi: Boolean(row.ask_ai), skill: row.skill,
    replyTo: row.reply_to, status: row.status,
    error: row.error_code ? { code: row.error_code, message: row.error_message } : null,
    stoppedBy: userRef(row.stopped_by, row.stopper_name),
    event: row.event, data: row.data ? JSON.parse(row.data) : null,
  };
}

const selectMessage = `SELECT m.*, author.nickname AS author_name, stopper.nickname AS stopper_name
  FROM messages m
  LEFT JOIN users author ON author.id = m.author_id
  LEFT JOIN users stopper ON stopper.id = m.stopped_by`;

export const replayLimit = 500;

export function createMessages(db) {
  const advance = db.prepare("UPDATE rooms SET seq = seq + 1, updated_at = ? WHERE id = ? RETURNING seq");
  const lookup = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.id = ?`);
  const insert = db.prepare(`INSERT INTO messages
    (id, room_id, seq, rev, kind, author_id, text, client_id, ask_ai, skill, reply_to, status, event, data,
      created_at, updated_at, attachments)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const linkFile = db.prepare(`UPDATE files SET message_id = ?
    WHERE id = ? AND room_id = ? AND uploader_id = ? AND message_id IS NULL AND state = 'ready'`);
  const messageFiles = db.prepare(`SELECT f.* FROM json_each(?) AS attachment
    JOIN files f ON f.id = attachment.value AND f.message_id = ?
    ORDER BY attachment.key`);
  const lastAttachmentCount = db.prepare(`SELECT json_array_length(attachments) AS count
    FROM messages WHERE room_id = ? ORDER BY seq DESC LIMIT 1`);
  const page = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`);
  const replay = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.rev > ? ORDER BY m.rev LIMIT ?`);
  const byClientId = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.author_id = ? AND m.client_id = ?`);
  const history = db.prepare(`SELECT m.id, m.kind, m.text, m.attachments, u.nickname AS author_name
    FROM messages m LEFT JOIN users u ON u.id = m.author_id
    WHERE m.room_id = ? AND m.seq <= ? AND (m.kind = 'user' OR (m.kind = 'ai' AND m.status IN ('done', 'stopped')))
    ORDER BY m.seq DESC LIMIT 40`);
  const ordinaryChat = "m.room_id = ? AND m.kind = 'user' AND m.ask_ai = 0";
  const autoChat = `SELECT m.id, m.seq, m.text, m.created_at AS at, u.nickname AS name
    FROM messages m LEFT JOIN users u ON u.id = m.author_id WHERE ${ordinaryChat}`;
  const autoHistory = db.prepare(autoChat + " AND m.seq <= ? ORDER BY m.seq DESC LIMIT 20");
  const autoBatch = db.prepare(autoChat + " AND m.seq > ? ORDER BY m.seq");
  const autoWindow = db.prepare(`SELECT count(*) AS count, min(m.created_at) AS firstAt, max(m.created_at) AS lastAt
    FROM messages m WHERE ${ordinaryChat} AND m.seq > ?`);
  const finish = db.prepare(`UPDATE messages SET rev = ?, text = ?, reasoning = ?, reasoning_ms = ?,
    status = ?, error_code = ?, error_message = ?, stopped_by = ?, updated_at = ? WHERE id = ?`);

  const attachmentsOf = row => row.attachments === "[]" ? [] : messageFiles.all(row.attachments, row.id);
  const hydrate = row => toMessage(row, attachmentsOf(row).map(toFileRef));

  function get(roomId, id) {
    const row = lookup.get(roomId, id);
    return row ? hydrate(row) : null;
  }

  return {
    get,
    existing(roomId, userId, clientId) {
      const row = byClientId.get(roomId, userId, clientId);
      return row ? hydrate(row) : null;
    },
    imagePreview(roomId) {
      const count = lastAttachmentCount.get(roomId)?.count;
      if (!count) return "";
      return count === 1 ? "[图片]" : `[${count} 张图片]`;
    },
    history: (roomId, throughSeq) => history.all(roomId, throughSeq).map(row => ({ ...row, attachments: attachmentsOf(row) })),
    autoHistory: (roomId, throughSeq) => autoHistory.all(roomId, throughSeq).reverse(),
    autoBatch: (roomId, afterSeq) => autoBatch.all(roomId, afterSeq),
    autoWindow: (roomId, afterSeq) => autoWindow.get(roomId, afterSeq),
    streaming: () => db.prepare(`SELECT id, room_id, text, reasoning, reasoning_ms FROM messages
      WHERE status = 'streaming' ORDER BY room_id, seq`).all(),
    isStreaming: roomId => Boolean(db.prepare("SELECT 1 FROM messages WHERE room_id = ? AND status = 'streaming' LIMIT 1").get(roomId)),
    // All callers insert within the same transaction as the associated mutation.
    add(roomId, {
      kind, authorId, text = "", clientId = null, askAi = false, skill = null,
      replyTo = null, status = null, event = null, data = null, attachmentIds = [],
    }) {
      const id = randomUUID();
      const time = now();
      const { seq } = advance.get(time, roomId);
      insert.run(id, roomId, seq, seq, kind, authorId, text, clientId, Number(askAi),
        skill, replyTo, status, event, data ? JSON.stringify(data) : null, time, time, JSON.stringify(attachmentIds));
      for (const fileId of attachmentIds) {
        if (!linkFile.run(id, fileId, roomId, authorId).changes) {
          fail("invalid_input", "附件必须是你在本房间上传且尚未发送的图片，每张只能添加一次");
        }
      }
      return get(roomId, id);
    },
    finish(roomId, id, { text, reasoning, reasoningMs, status, error = null, stoppedBy = null }) {
      const time = now();
      const { seq: rev } = advance.get(time, roomId);
      finish.run(rev, text, reasoning, reasoningMs, status, error?.code ?? null, error?.message ?? null, stoppedBy, time, id);
      return get(roomId, id);
    },
    page(roomId, before = Number.MAX_SAFE_INTEGER, limit = 50) {
      const rows = page.all(roomId, before, limit + 1);
      return { messages: rows.slice(0, limit).reverse().map(hydrate), hasMore: rows.length > limit };
    },
    replay(roomId, after) {
      const rows = replay.all(roomId, after, replayLimit + 1);
      return rows.length > replayLimit ? null : rows.map(hydrate);
    },
  };
}

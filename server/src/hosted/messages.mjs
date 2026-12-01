import { randomUUID } from "node:crypto";
import { now } from "./db.mjs";

export const userRef = (id, name) => id ? { id, name } : null;

export function toFileRef(row) {
  return {
    id: row.id, mediaType: row.media_type, size: row.size, width: row.width, height: row.height,
    url: `/api/files/${row.id}`,
  };
}

function toMessage(row) {
  return {
    id: row.id, roomId: row.room_id, seq: row.seq, rev: row.rev, kind: row.kind,
    text: row.text, reasoning: row.reasoning, reasoningMs: row.reasoning_ms,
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
    (id, room_id, seq, rev, kind, author_id, text, client_id, ask_ai, skill, reply_to, status, event, data, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const page = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.seq < ? ORDER BY m.seq DESC LIMIT ?`);
  const replay = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.rev > ? ORDER BY m.rev LIMIT ?`);
  const byClientId = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.author_id = ? AND m.client_id = ?`);
  const history = db.prepare(`SELECT m.id, m.kind, m.text, u.nickname AS author_name
    FROM messages m LEFT JOIN users u ON u.id = m.author_id
    WHERE m.room_id = ? AND m.seq <= ? AND (m.kind = 'user' OR (m.kind = 'ai' AND m.status IN ('done', 'stopped')))
    ORDER BY m.seq DESC LIMIT 40`);
  const finish = db.prepare(`UPDATE messages SET rev = ?, text = ?, reasoning = ?, reasoning_ms = ?,
    status = ?, error_code = ?, error_message = ?, stopped_by = ?, updated_at = ? WHERE id = ?`);

  function get(roomId, id) {
    const row = lookup.get(roomId, id);
    return row ? toMessage(row) : null;
  }

  return {
    get,
    existing(roomId, userId, clientId) {
      const row = byClientId.get(roomId, userId, clientId);
      return row ? toMessage(row) : null;
    },
    history: (roomId, throughSeq) => history.all(roomId, throughSeq),
    streaming: () => db.prepare(`SELECT id, room_id, text, reasoning, reasoning_ms FROM messages
      WHERE status = 'streaming' ORDER BY room_id, seq`).all(),
    isStreaming: roomId => Boolean(db.prepare("SELECT 1 FROM messages WHERE room_id = ? AND status = 'streaming' LIMIT 1").get(roomId)),
    // All callers insert within the same transaction as the associated mutation.
    add(roomId, {
      kind, authorId, text = "", clientId = null, askAi = false, skill = null,
      replyTo = null, status = null, event = null, data = null,
    }) {
      const id = randomUUID();
      const time = now();
      const { seq } = advance.get(time, roomId);
      insert.run(id, roomId, seq, seq, kind, authorId, text, clientId, Number(askAi),
        skill, replyTo, status, event, data ? JSON.stringify(data) : null, time, time);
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
      return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore: rows.length > limit };
    },
    replay(roomId, after) {
      const rows = replay.all(roomId, after, replayLimit + 1);
      return rows.length > replayLimit ? null : rows.map(toMessage);
    },
  };
}

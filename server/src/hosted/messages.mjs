import { randomUUID } from "node:crypto";
import { now } from "./db.mjs";

export const userRef = (id, name) => id ? { id, name } : null;

function toMessage(row) {
  return {
    id: row.id, roomId: row.room_id, seq: row.seq, rev: row.rev, kind: row.kind,
    text: row.text, createdAt: row.created_at, updatedAt: row.updated_at,
    author: userRef(row.author_id, row.author_name),
    clientId: row.client_id, askAi: Boolean(row.ask_ai), skill: row.skill,
    replyTo: row.reply_to, status: row.status,
    error: row.error_code ? { code: row.error_code, message: row.error_message } : null,
    stoppedBy: userRef(row.stopped_by, row.stopper_name),
    event: row.event, data: row.data ? JSON.parse(row.data) : null,
    ...(row.purpose ? { purpose: row.purpose } : {}),
  };
}

const selectMessage = `SELECT m.*, author.nickname AS author_name, stopper.nickname AS stopper_name
  FROM messages m
  LEFT JOIN users author ON author.id = m.author_id
  LEFT JOIN users stopper ON stopper.id = m.stopped_by`;

const lineage = `WITH RECURSIVE lineage(id, parent_id) AS (
  SELECT id, reply_to FROM messages WHERE room_id = ?1 AND id = ?2
  UNION ALL
  SELECT m.id, m.reply_to FROM messages m JOIN lineage l ON l.parent_id = m.id WHERE m.room_id = ?1
)`;

export const replayLimit = 500;

export function createMessages(db) {
  const advance = db.prepare("UPDATE rooms SET seq = seq + 1, updated_at = ? WHERE id = ? RETURNING seq");
  const lookup = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.id = ?`);
  const insert = db.prepare(`INSERT INTO messages
    (id, room_id, seq, rev, kind, author_id, text, client_id, ask_ai, skill, reply_to, status, event, data, created_at, updated_at, purpose)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  const page = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.seq < ? AND m.purpose IS NULL ORDER BY m.seq DESC LIMIT ?`);
  const replay = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.rev > ? ORDER BY m.rev LIMIT ?`);
  const byClientId = db.prepare(`${selectMessage} WHERE m.room_id = ? AND m.author_id = ? AND m.client_id = ?`);
  const history = db.prepare(`SELECT m.id, m.seq, m.kind, m.text, u.nickname AS author_name
    FROM messages m LEFT JOIN users u ON u.id = m.author_id
    WHERE m.room_id = ? AND m.seq <= ? AND m.purpose IS NULL
      AND (m.kind = 'user' OR (m.kind = 'ai' AND m.status IN ('done', 'stopped')))
    ORDER BY m.seq DESC LIMIT 40`);
  const modelHistory = db.prepare(`${lineage}
    SELECT m.id, m.kind, m.text FROM lineage l JOIN messages m ON m.id = l.id
    WHERE m.kind = 'user' OR (m.kind = 'ai' AND m.status IN ('done', 'stopped'))
    ORDER BY m.seq DESC LIMIT 24`);
  const modelPage = db.prepare(`${lineage}
    ${selectMessage} JOIN lineage l ON l.id = m.id WHERE m.seq < ?3 ORDER BY m.seq DESC LIMIT ?4`);
  const modelTip = db.prepare(`WITH RECURSIVE descendants(id, seq) AS (
    SELECT id, seq FROM messages WHERE room_id = ?1 AND id = ?2
    UNION ALL
    SELECT m.id, m.seq FROM messages m JOIN descendants d ON d.id = m.reply_to WHERE m.room_id = ?1
  ) SELECT id FROM descendants ORDER BY seq DESC LIMIT 1`);
  const versions = db.prepare("SELECT id FROM messages WHERE room_id = ? AND reply_to = ? AND kind = 'ai' ORDER BY seq");
  const modelState = db.prepare("SELECT model_head_id AS head, model_branch_rev AS revision, seq AS rev FROM rooms WHERE id = ?");
  const extendModel = db.prepare("UPDATE rooms SET model_head_id = ? WHERE id = ?");
  const selectModel = db.prepare(`UPDATE rooms SET model_head_id = ?, seq = seq + 1, model_branch_rev = seq + 1
    WHERE id = ? AND model_head_id IS NOT ?`);
  const latestPurpose = db.prepare(`SELECT id FROM messages
    WHERE room_id=? AND purpose=? AND kind='ai' AND (? IS NULL OR status=?)
    ORDER BY seq DESC LIMIT 1`);
  const finish = db.prepare(`UPDATE messages SET rev = ?, text = ?, status = ?, error_code = ?, error_message = ?,
    stopped_by = ?, updated_at = ?, data = COALESCE(?, data) WHERE id = ?`);
  const updateData = db.prepare("UPDATE messages SET rev = ?, updated_at = ?, data = ? WHERE id = ?");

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
    modelHistory: (roomId, throughId) => modelHistory.all({ 1: roomId, 2: throughId }),
    modelState: roomId => modelState.get(roomId),
    extendModel: (roomId, id) => extendModel.run(id, roomId),
    selectModel: (roomId, id) => Boolean(selectModel.run(id, roomId, id).changes),
    modelTip: (roomId, id) => modelTip.get({ 1: roomId, 2: id })?.id,
    latestPurpose(roomId, purpose, status = null) {
      const row = latestPurpose.get(roomId, purpose, status, status);
      return row && get(roomId, row.id);
    },
    streaming: () => db.prepare("SELECT id, room_id, text FROM messages WHERE status = 'streaming' ORDER BY room_id, seq").all(),
    isStreaming: roomId => Boolean(db.prepare("SELECT 1 FROM messages WHERE room_id = ? AND status = 'streaming' LIMIT 1").get(roomId)),
    // All callers insert within the same transaction as the associated mutation.
    add(roomId, {
      kind, authorId, text = "", clientId = null, askAi = false, skill = null,
      replyTo = null, status = null, event = null, data = null, purpose = null,
    }) {
      const id = randomUUID();
      const time = now();
      const { seq } = advance.get(time, roomId);
      insert.run(id, roomId, seq, seq, kind, authorId, text, clientId, Number(askAi),
        skill, replyTo, status, event, data ? JSON.stringify(data) : null, time, time, purpose);
      return get(roomId, id);
    },
    finish(roomId, id, { text, status, error = null, stoppedBy = null, data = null }) {
      const time = now();
      const { seq: rev } = advance.get(time, roomId);
      finish.run(rev, text, status, error?.code ?? null, error?.message ?? null, stoppedBy, time,
        data && JSON.stringify(data), id);
      return get(roomId, id);
    },
    updateData(roomId, id, data) {
      const time = now();
      const { seq: rev } = advance.get(time, roomId);
      updateData.run(rev, time, JSON.stringify(data), id);
      return get(roomId, id);
    },
    page(roomId, before = Number.MAX_SAFE_INTEGER, limit = 50) {
      const rows = page.all(roomId, before, limit + 1);
      return { messages: rows.slice(0, limit).reverse().map(toMessage), hasMore: rows.length > limit };
    },
    modelPage(roomId, head, before = Number.MAX_SAFE_INTEGER, limit = 50) {
      const rows = modelPage.all({ 1: roomId, 2: head, 3: before, 4: limit + 1 });
      const messages = rows.slice(0, limit).reverse().map(row => {
        const message = toMessage(row);
        if (message.kind !== "ai") return message;
        const siblings = versions.all(roomId, message.replyTo);
        if (siblings.length < 2) return message;
        const index = siblings.findIndex(({ id }) => id === message.id);
        return { ...message, branches: { index: index + 1, count: siblings.length,
          previousId: siblings[index - 1]?.id ?? null, nextId: siblings[index + 1]?.id ?? null } };
      });
      return { messages, hasMore: rows.length > limit };
    },
    replay(roomId, after) {
      const rows = replay.all(roomId, after, replayLimit + 1);
      return rows.length > replayLimit ? null : rows.map(toMessage);
    },
  };
}

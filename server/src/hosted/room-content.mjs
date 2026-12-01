import { z } from "zod";
import { json } from "../shared/http.mjs";
import { now, transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { requireWriter } from "./rooms.mjs";

const clientId = z.string().regex(/^[A-Za-z0-9_-]{8,64}$/);
const submit = z.object({
  clientId, text: z.string().trim().min(1).max(4000),
  sourceId: z.uuid().optional(), baseId: z.uuid().optional(),
});
const confirm = z.object({ messageId: z.uuid() });
const empty = z.object({});

export function createRoomContent({ db, messages, events, ai }) {
  const operations = db.prepare(`
    SELECT m.id, m.kind, m.status, m.error_message AS error, m.event, m.created_at AS createdAt,
      COALESCE(t.text,m.text) AS text, t.reply_to AS sourceId,
      json_extract(t.data, '$.baseId') AS baseId, u.nickname AS author,
      CASE WHEN m.kind='ai' AND m.status='done' THEN m.id
        WHEN m.event='work.adopted' THEN m.reply_to END AS resultId
    FROM messages m JOIN users u ON u.id=m.author_id
    LEFT JOIN messages t ON t.id=CASE WHEN m.kind='ai' THEN m.reply_to
      WHEN m.event='work.adopted' THEN (SELECT reply_to FROM messages WHERE id=m.reply_to) END
    WHERE m.room_id=? AND m.purpose='operation' AND m.kind IN ('ai','system')
    ORDER BY m.seq DESC LIMIT 100`);
  const confirmed = db.prepare(`
    SELECT m.id, m.text, c.work_root AS workRoot, trigger.text AS title
    FROM room_confirmations c JOIN messages m ON m.id=c.message_id
    LEFT JOIN messages trigger ON trigger.id=m.reply_to AND c.work_root IS NOT NULL
    WHERE c.room_id=? ORDER BY c.created_at DESC, c.rowid DESC`);
  const hasConfirmation = db.prepare("SELECT 1 FROM room_confirmations WHERE room_id=? AND message_id=?");
  const sourceByNumber = db.prepare(`SELECT id FROM messages WHERE room_id=? AND seq=?
    AND purpose IS NULL AND kind IN ('user','ai')`);
  const workRoot = db.prepare(`WITH RECURSIVE chain(id, parent) AS (
    SELECT m.id, json_extract(t.data, '$.baseId') FROM messages m JOIN messages t ON t.id=m.reply_to
      WHERE m.room_id=? AND m.id=?
    UNION ALL
    SELECT m.id, json_extract(t.data, '$.baseId')
      FROM chain JOIN messages m ON m.id=chain.parent JOIN messages t ON t.id=m.reply_to
  ) SELECT id FROM chain WHERE parent IS NULL`);

  function discussion(roomId, id) {
    const item = messages.get(roomId, id);
    if (!item || item.purpose || item.kind === "system") fail("not_found", "没有找到这条讨论消息");
    return item;
  }

  function work(roomId, id) {
    const result = messages.get(roomId, id);
    if (result?.purpose !== "operation" || result.kind !== "ai" || result.status !== "done") {
      fail("not_found", "没有找到这个作品版本");
    }
    const trigger = messages.get(roomId, result.replyTo);
    const baseId = trigger.data?.baseId ?? null;
    return { id, title: trigger.text, text: result.text, baseId,
      adopted: Boolean(hasConfirmation.get(roomId, id)) };
  }

  function notes(roomId) {
    const latest = messages.latestPurpose(roomId, "notes");
    const note = messages.latestPurpose(roomId, "notes", "done");
    const ids = new Set();
    const text = note?.text.replace(/\[\[#(\d{1,15})\]\]/g, (_full, key) => {
      const found = sourceByNumber.get(roomId, Number(key));
      if (found && ids.size < 20) ids.add(found.id);
      return "";
    });
    return {
      latest: latest ? { status: latest.status, error: latest.error?.message ?? null } : null,
      note: note ? { text, sources: Array.from(ids, id => {
        const { author, text, kind } = discussion(roomId, id);
        return { id, author: kind === "ai" ? "AI" : author?.name, text: text.slice(0, 400) };
      }) } : null,
      confirmed: confirmed.all(roomId).map(({ id, text, title, workRoot }) => ({
        id, text: title ?? text, work: Boolean(workRoot),
      })),
    };
  }

  function record(room, user, id) {
    const item = messages.get(room.id, id);
    const isWork = item?.purpose === "operation";
    if (isWork) work(room.id, id);
    else if (discussion(room.id, id).kind !== "user") fail("invalid_input", "请选择成员发出的消息");
    const root = isWork ? workRoot.get(room.id, id).id : null;
    const event = transaction(db, () => {
      if (hasConfirmation.get(room.id, id)) return null;
      if (root) db.prepare("DELETE FROM room_confirmations WHERE room_id=? AND work_root=?").run(room.id, root);
      db.prepare("INSERT INTO room_confirmations (room_id,message_id,confirmed_by,work_root,created_at) VALUES (?,?,?,?,?)")
        .run(room.id, id, user.id, root, now());
      return messages.add(room.id, {
        kind: "system", authorId: user.id, purpose: isWork ? "operation" : "notes",
        event: isWork ? "work.adopted" : "notes.confirmed", replyTo: id,
        text: isWork ? messages.get(room.id, item.replyTo).text : "",
      });
    });
    if (event) events.message(event);
  }

  return async function serve(action, { req, res, body, access, initial }) {
    const { method } = req;
    const roomId = initial.room.id;
    if (action === "operations") {
      if (method === "GET") return json(res, 200, { operations: operations.all(roomId).map(item => ({
        ...item, status: item.status ?? "done",
        kind: item.event === "work.adopted" ? "adopt" : item.event === "work.exported" ? "export" : item.baseId ? "revise" : "generate",
      })) });
      if (method === "POST") {
        const { sourceId, baseId, ...input } = await body(submit);
        const { room, user } = access();
        requireWriter(room);
        if (sourceId) discussion(room.id, sourceId);
        if (baseId) work(room.id, baseId);
        const result = ai.post(room, user, input, { purpose: "operation", sourceId, baseId });
        return json(res, result.duplicate ? 200 : 202, {});
      }
    }
    if (action === "notes") {
      if (method === "GET") return json(res, 200, notes(roomId));
      if (method === "POST") {
        const input = await body(z.object({ clientId }));
        const { room, user } = access();
        const result = ai.post(room, user, { ...input, text: "更新聊天笔记" }, { purpose: "notes" });
        return json(res, result.duplicate ? 200 : 202, {});
      }
    }
    if (action === "confirmations" && method === "POST") {
      const { messageId } = await body(confirm);
      const { room, user } = access();
      requireWriter(room);
      record(room, user, messageId);
      return res.writeHead(204).end();
    }
    if (action === "export" && method === "POST") {
      await body(empty);
      const { room, user } = access();
      const { content, event } = transaction(db, () => {
        const rows = confirmed.all(room.id);
        if (!rows.length) fail("invalid_input", "确认事项或采用作品后即可导出");
        const content = [`# ${room.name.replace(/\s+/g, " ")}`, ...rows.map(row => row.text)].join("\n\n---\n\n");
        return { content, event: messages.add(room.id, {
          kind: "system", authorId: user.id, purpose: "operation", event: "work.exported", text: `导出 ${rows.length} 项`,
        }) };
      });
      events.message(event);
      return json(res, 200, { content });
    }
    const item = /^(works|source)\/([^/]+)$/.exec(action ?? "");
    if (item && method === "GET") return json(res, 200, item[1] === "works" ? work(roomId, item[2]) : discussion(roomId, item[2]));
    fail("not_found");
  };
}

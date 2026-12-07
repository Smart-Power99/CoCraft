import { z } from "zod";
import { transaction } from "./db.mjs";
import { fail } from "./http.mjs";
import { requireWriter } from "./rooms.mjs";

export const searchContextInput = z.strictObject({
  query: z.string().trim().min(1).max(100), kind: z.enum(["history", "works"]).default("history"),
});
export const taskMemoryInput = z.strictObject({
  enabled: z.boolean(), text: z.string().trim().max(2000), expectedRevision: z.uuid().nullable(),
});
const noMemory = Object.freeze({ enabled: false, text: "", revision: null });

export function createContextData(db, rooms) {
  transaction(db, () => {
    const installed = db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_context_search'").get();
    if (!installed) db.exec(`
      CREATE VIRTUAL TABLE agent_context_search USING fts5(text, content='messages', content_rowid='rowid', tokenize='trigram');
      INSERT INTO agent_context_search(agent_context_search) VALUES('rebuild');
      CREATE TRIGGER agent_context_search_insert AFTER INSERT ON messages BEGIN
        INSERT INTO agent_context_search(rowid,text) VALUES (new.rowid,new.text);
      END;
      CREATE TRIGGER agent_context_search_update AFTER UPDATE OF text ON messages WHEN old.text IS NOT new.text BEGIN
        INSERT INTO agent_context_search(agent_context_search,rowid,text) VALUES ('delete',old.rowid,old.text);
        INSERT INTO agent_context_search(rowid,text) VALUES (new.rowid,new.text);
      END;
      CREATE TRIGGER agent_context_search_delete AFTER DELETE ON messages BEGIN
        INSERT INTO agent_context_search(agent_context_search,rowid,text) VALUES ('delete',old.rowid,old.text);
      END;
      CREATE TABLE agent_task_memory (
        session_id TEXT PRIMARY KEY REFERENCES rooms(id) ON DELETE CASCADE,
        actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        text TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)), revision TEXT NOT NULL
      ) STRICT;
    `);
  });
  const searchScope = `m.room_id=? AND ((?='works' AND m.purpose='operation' AND m.kind='ai' AND m.status='done')
        OR (?='history' AND m.purpose IS NULL AND (m.kind='user' OR (m.kind='ai' AND m.status IN ('done','stopped')))))
    ORDER BY m.seq DESC LIMIT 20`;
  const find = db.prepare(`SELECT m.id, m.seq, snippet(agent_context_search,0,'','','…',18) AS excerpt
    FROM agent_context_search JOIN messages m ON m.rowid=agent_context_search.rowid
    WHERE agent_context_search MATCH ? AND ${searchScope}`);
  // FTS5's trigram tokenizer cannot match one- or two-character terms such as「北门」.
  const findShort = db.prepare(`WITH term AS (SELECT lower(?) AS needle) SELECT m.id,m.seq,
    substr(m.text,max(instr(lower(m.text),term.needle)-80,1),200) AS excerpt
    FROM messages m CROSS JOIN term WHERE instr(lower(m.text),term.needle)>0 AND ${searchScope}`);
  const read = db.prepare("SELECT text,revision,enabled FROM agent_task_memory WHERE session_id=? AND actor_id=?");
  const clear = db.prepare("DELETE FROM agent_task_memory WHERE session_id=? AND actor_id=?");
  const upsert = db.prepare(`INSERT INTO agent_task_memory VALUES (?,?,?,?,?) ON CONFLICT(session_id) DO UPDATE SET
    text=excluded.text, enabled=excluded.enabled, revision=excluded.revision WHERE actor_id=excluded.actor_id`);

  function memory(sessionId, actorId, write = false) {
    const room = rooms.requireMember(sessionId, actorId);
    if (!room.private_chat) fail("not_found");
    if (write) requireWriter(room);
    const row = read.get(sessionId, actorId);
    return row ? { ...row, enabled: Boolean(row.enabled) } : noMemory;
  }
  return {
    memory,
    search(sessionId, actorId, { query, kind }) {
      const room = rooms.requireMember(sessionId, actorId);
      if (kind === "works" && room.private_chat) fail("not_found");
      const literal = '"' + query.replaceAll('"', '""') + '"';
      const matched = Array.from(query).length < 3
        ? findShort.all(query, sessionId, kind, kind)
        : find.all(literal, sessionId, kind, kind);
      return matched.map(row => ({ ...row, excerpt: Array.from(row.excerpt).slice(0, 400).join("") }));
    },
    save(sessionId, actorId, { enabled, text, expectedRevision }) {
      return transaction(db, () => {
        if (memory(sessionId, actorId, true).revision !== expectedRevision) fail("conflict");
        const revision = crypto.randomUUID();
        if (upsert.run(sessionId, actorId, text, Number(enabled), revision).changes !== 1) fail("forbidden");
        return { enabled, text, revision };
      });
    },
    clear(sessionId, actorId) {
      return transaction(db, () => {
        memory(sessionId, actorId, true);
        clear.run(sessionId, actorId);
      });
    },
  };
}

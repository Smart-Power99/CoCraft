import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { defaultGateway } from "../shared/litellm.mjs";
import { migrateHarness } from "../harness/persistence/migrations.mjs";

export function createStore(directory, { chatHarness = false } = {}) {
  mkdirSync(directory, {recursive: true, mode: 0o700});
  const db = new DatabaseSync(join(directory, "workspace.sqlite"));
  db.exec(`
    PRAGMA journal_mode = WAL;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS settings (id INTEGER PRIMARY KEY CHECK (id=1), value TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS threads (id TEXT PRIMARY KEY, title TEXT NOT NULL, updatedAt TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS messages (
      threadId TEXT NOT NULL REFERENCES threads(id), id TEXT NOT NULL, value TEXT NOT NULL, PRIMARY KEY(threadId,id)
    );
    CREATE TABLE IF NOT EXISTS images (
      id TEXT PRIMARY KEY, threadId TEXT NOT NULL REFERENCES threads(id), prompt TEXT NOT NULL,
      createdAt TEXT NOT NULL, mediaType TEXT NOT NULL, bytes BLOB NOT NULL
    );
    CREATE TABLE IF NOT EXISTS image_references (
      imageId TEXT NOT NULL REFERENCES images(id), referenceId TEXT NOT NULL REFERENCES images(id),
      position INTEGER NOT NULL, PRIMARY KEY(imageId,position), UNIQUE(imageId,referenceId)
    );
    CREATE INDEX IF NOT EXISTS images_by_thread ON images(threadId);
  `);
  if (chatHarness) migrateHarness(db);
  function transaction(fn) {
    db.exec("BEGIN IMMEDIATE");
    try { const value = fn(); db.exec("COMMIT"); return value; }
    catch (error) { db.exec("ROLLBACK"); throw error; }
  }
  const now = () => new Date().toISOString();
  const imageDto = row => ({
    id: row.id, prompt: row.prompt, mediaType: row.mediaType, createdAt: row.createdAt, url: `/api/images/${row.id}`,
    referenceIds: db.prepare("SELECT referenceId FROM image_references WHERE imageId=? ORDER BY position")
      .all(row.id).map(({referenceId})=>referenceId),
  });
  return {
    ...(chatHarness && { harnessDatabase: db }),
    close: () => db.close(),
    getSettings() {
      const row = db.prepare("SELECT value FROM settings WHERE id=1").get();
      return row ? JSON.parse(row.value) : {baseURL:defaultGateway, chatModel:"", imageModel:"", apiKey:""};
    },
    setSettings(value) { db.prepare("INSERT OR REPLACE INTO settings VALUES (1,?)").run(JSON.stringify(value)); },
    createThread() {
      const thread = {id:randomUUID(), title:"新对话", updatedAt:now()};
      db.prepare("INSERT INTO threads VALUES (?,?,?)").run(thread.id, thread.title, thread.updatedAt);
      return thread;
    },
    listThreads: () => db.prepare("SELECT * FROM threads ORDER BY updatedAt DESC,rowid DESC").all(),
    thread: id => db.prepare("SELECT * FROM threads WHERE id=?").get(id),
    message: (threadId, id) => db.prepare("SELECT 1 FROM messages WHERE threadId=? AND id=?").get(threadId, id),
    messages: id => db.prepare("SELECT value FROM messages WHERE threadId=? ORDER BY rowid").all(id).map(row=>JSON.parse(row.value)),
    images: id => db.prepare("SELECT id,prompt,mediaType,createdAt FROM images WHERE threadId=? ORDER BY rowid").all(id).map(imageDto),
    saveMessage(threadId, msg, firstTitle) {
      transaction(() => {
        db.prepare("INSERT INTO messages VALUES (?,?,?)").run(threadId,msg.id,JSON.stringify(msg));
        db.prepare("UPDATE threads SET updatedAt=?, title=COALESCE(?,title) WHERE id=?").run(now(),firstTitle ?? null,threadId);
      });
    },
    saveImage(threadId, prompt, mediaType, bytes, referenceIds) {
      const id=randomUUID(), createdAt=now();
      transaction(() => {
        db.prepare("INSERT INTO images VALUES (?,?,?,?,?,?)").run(id,threadId,prompt,createdAt,mediaType,bytes);
        const insert = db.prepare("INSERT INTO image_references VALUES (?,?,?)");
        referenceIds.forEach((referenceId,position)=>insert.run(id,referenceId,position));
        db.prepare("UPDATE threads SET updatedAt=?,title=CASE WHEN title='新对话' THEN ? ELSE title END WHERE id=?")
          .run(createdAt,Array.from(prompt).slice(0,36).join(""),threadId);
      });
      return imageDto({id,prompt,mediaType,createdAt});
    },
    reference: (threadId,id) => db.prepare("SELECT bytes FROM images WHERE threadId=? AND id=?").get(threadId,id),
    image: id => db.prepare("SELECT mediaType,bytes FROM images WHERE id=?").get(id),
  };
}

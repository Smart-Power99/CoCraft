import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const schemaV1 = `
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    nickname TEXT NOT NULL, nickname_key TEXT NOT NULL UNIQUE,
    password_hash TEXT NOT NULL, is_admin INTEGER NOT NULL DEFAULT 0,
    model_source TEXT NOT NULL DEFAULT 'default' CHECK (model_source IN ('default','own')),
    gateway_url TEXT, gateway_model TEXT, gateway_key_enc TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id_hash TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id),
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, last_seen_at TEXT NOT NULL
  );
  CREATE TABLE rooms (
    id TEXT PRIMARY KEY, name TEXT NOT NULL,
    owner_id TEXT NOT NULL REFERENCES users(id),
    seq INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL
  );
  CREATE TABLE members (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('owner','editor','viewer')),
    joined_at TEXT NOT NULL, last_read_seq INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (room_id, user_id)
  );
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    created_by TEXT NOT NULL REFERENCES users(id),
    role TEXT NOT NULL CHECK (role IN ('editor','viewer')),
    token_hash TEXT NOT NULL UNIQUE, token_enc TEXT NOT NULL,
    uses INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL, revoked_at TEXT, created_at TEXT NOT NULL
  );
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    room_id TEXT NOT NULL REFERENCES rooms(id),
    seq INTEGER NOT NULL, rev INTEGER NOT NULL,
    kind TEXT NOT NULL CHECK (kind IN ('user','ai','system')),
    author_id TEXT REFERENCES users(id), client_id TEXT,
    text TEXT NOT NULL DEFAULT '', ask_ai INTEGER NOT NULL DEFAULT 0,
    skill TEXT, reply_to TEXT REFERENCES messages(id),
    status TEXT CHECK (status IN ('streaming','done','stopped','failed')),
    error_code TEXT, error_message TEXT, stopped_by TEXT REFERENCES users(id),
    event TEXT, data TEXT,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (room_id, seq), UNIQUE (room_id, rev), UNIQUE (room_id, author_id, client_id)
  );
  CREATE TABLE usage_daily (
    user_id TEXT NOT NULL, day TEXT NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (user_id, day)
  );
  CREATE TABLE ai_pending_usage (
    message_id TEXT PRIMARY KEY REFERENCES messages(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    day TEXT NOT NULL, has_text INTEGER NOT NULL DEFAULT 0
  );
  CREATE INDEX members_by_user ON members(user_id);
  CREATE INDEX invites_by_room ON invites(room_id);
  CREATE INDEX sessions_by_user ON sessions(user_id);
`;

const schemaV3 = `
  ALTER TABLE messages ADD COLUMN attachments TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE users ADD COLUMN gateway_vision INTEGER NOT NULL DEFAULT 0 CHECK (gateway_vision IN (0, 1));
  CREATE TABLE files (
    id TEXT PRIMARY KEY, room_id TEXT NOT NULL REFERENCES rooms(id),
    uploader_id TEXT NOT NULL REFERENCES users(id), storage_key TEXT NOT NULL,
    media_type TEXT NOT NULL, size INTEGER NOT NULL, width INTEGER NOT NULL, height INTEGER NOT NULL,
    sha256 TEXT NOT NULL, message_id TEXT REFERENCES messages(id), created_at TEXT NOT NULL,
    state TEXT NOT NULL DEFAULT 'ready' CHECK (state IN ('uploading', 'ready', 'deleting'))
  );
  CREATE INDEX files_by_uploader ON files(uploader_id) WHERE message_id IS NULL AND state = 'ready';
  CREATE INDEX files_pending ON files(state, created_at) WHERE message_id IS NULL;
  CREATE TABLE upload_usage_daily (
    uploader_id TEXT NOT NULL REFERENCES users(id), day TEXT NOT NULL, count INTEGER NOT NULL,
    PRIMARY KEY (uploader_id, day)
  );
  PRAGMA user_version = 3;
`;

export function transaction(db, work) {
  db.exec("BEGIN IMMEDIATE");
  try {
    const result = work();
    db.exec("COMMIT");
    return result;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

export function openDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "hosted.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    transaction(db, () => {
      const { user_version: version } = db.prepare("PRAGMA user_version").get();
      if (version === 3) return;
      if (version < 0 || version > 3) throw new Error("数据库版本高于当前服务支持的版本");
      // The unique (room_id, rev) constraint supplies the replay index.
      if (version === 0) db.exec(schemaV1);
      if (version < 2) db.exec(`
        ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';
        ALTER TABLE messages ADD COLUMN reasoning_ms INTEGER;
        PRAGMA user_version = 2;
      `);
      db.exec(schemaV3);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export const now = () => new Date().toISOString();

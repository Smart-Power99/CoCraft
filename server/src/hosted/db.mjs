import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const schema = `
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

const roomContentSchema = `
  ALTER TABLE rooms ADD COLUMN private_chat INTEGER NOT NULL DEFAULT 0 CHECK (private_chat IN (0,1));
  ALTER TABLE messages ADD COLUMN purpose TEXT CHECK (purpose IN ('operation','notes'));
  CREATE INDEX private_chats_by_owner ON rooms(owner_id, updated_at) WHERE private_chat = 1;
  CREATE INDEX room_content_by_purpose ON messages(room_id, purpose, seq) WHERE purpose IS NOT NULL;
  CREATE TABLE room_confirmations (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    message_id TEXT NOT NULL REFERENCES messages(id),
    confirmed_by TEXT NOT NULL REFERENCES users(id),
    work_root TEXT REFERENCES messages(id),
    created_at TEXT NOT NULL,
    PRIMARY KEY (room_id, message_id)
  );
`;

const preferencesSchema = `
  ALTER TABLE users ADD COLUMN gateway_models TEXT NOT NULL DEFAULT '[]';
  UPDATE users SET gateway_models = json_array(gateway_model) WHERE gateway_model IS NOT NULL;
  ALTER TABLE users ADD COLUMN disabled_skills TEXT NOT NULL DEFAULT '[]';
  ALTER TABLE users ADD COLUMN default_skill TEXT;
`;

const workbenchesSchema = `
  CREATE TABLE room_workbenches (
    room_id TEXT NOT NULL REFERENCES rooms(id),
    user_id TEXT NOT NULL REFERENCES users(id),
    chat_id TEXT NOT NULL UNIQUE REFERENCES rooms(id),
    PRIMARY KEY (room_id, user_id)
  );
`;

const roomAgentSchema = `
  CREATE TABLE room_agent (
    id INTEGER PRIMARY KEY CHECK (id = 1),
    settings TEXT NOT NULL,
    key_enc TEXT
  );
  UPDATE messages SET data = json_set(json_remove(data, '$.partner'), '$.groupAi', json('true'))
    WHERE json_extract(data, '$.partner') = 'lobehub';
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
      // The unique (room_id, rev) constraint supplies the replay index.
      if (version > 5) throw new Error("数据库版本高于当前服务支持的版本");
      if (version === 0) db.exec(schema);
      if (version < 2) db.exec(roomContentSchema);
      if (version < 3) db.exec(preferencesSchema);
      if (version < 4) db.exec(workbenchesSchema);
      if (version < 5) db.exec(roomAgentSchema + "PRAGMA user_version = 5;");
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export const now = () => new Date().toISOString();

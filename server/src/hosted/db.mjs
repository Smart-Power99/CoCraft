import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { transaction } from "../shared/sqlite-transaction.mjs";
export { transaction } from "../shared/sqlite-transaction.mjs";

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

const modelChatSchema = `
  ALTER TABLE rooms ADD COLUMN model_head_id TEXT REFERENCES messages(id);
  ALTER TABLE rooms ADD COLUMN model_branch_rev INTEGER NOT NULL DEFAULT 0;
  CREATE INDEX message_children ON messages(room_id, reply_to, seq);

  WITH questions AS (
    SELECT m.id, m.room_id, m.seq, lag(m.id) OVER (PARTITION BY m.room_id ORDER BY m.seq) AS previous_id
    FROM messages m JOIN rooms r ON r.id = m.room_id
    WHERE r.private_chat = 1 AND m.kind = 'user' AND m.purpose IS NULL
      AND NOT EXISTS (SELECT 1 FROM room_workbenches WHERE chat_id = r.id)
  )
  UPDATE messages AS m SET reply_to = (
    SELECT coalesce(
      (SELECT a.id FROM messages a WHERE a.room_id = q.room_id AND a.reply_to = q.previous_id
        AND a.kind = 'ai' AND a.seq < q.seq ORDER BY a.seq DESC LIMIT 1),
      q.previous_id
    ) FROM questions q WHERE q.id = m.id
  ) WHERE m.id IN (SELECT id FROM questions);

  UPDATE rooms AS r SET model_head_id = (
    SELECT coalesce(
      (SELECT a.id FROM messages a WHERE a.room_id = r.id AND a.reply_to = q.id
        AND a.kind = 'ai' ORDER BY a.seq DESC LIMIT 1),
      q.id
    ) FROM messages q
    WHERE q.room_id = r.id AND q.kind = 'user' AND q.purpose IS NULL ORDER BY q.seq DESC LIMIT 1
  ) WHERE r.private_chat = 1 AND NOT EXISTS (SELECT 1 FROM room_workbenches WHERE chat_id = r.id);
`;

const reasoningAndImagesSchema = `
  ALTER TABLE messages ADD COLUMN reasoning TEXT NOT NULL DEFAULT '';
  ALTER TABLE messages ADD COLUMN reasoning_ms INTEGER;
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
`;

function migrateAutoSummary(db) {
  const columns = new Set(db.prepare("SELECT name FROM pragma_table_info('rooms')").all().map(row => row.name));
  if (!columns.has("auto_enabled")) {
    db.exec("ALTER TABLE rooms ADD COLUMN auto_enabled INTEGER NOT NULL DEFAULT 1 CHECK (auto_enabled IN (0,1));");
  }
  if (!columns.has("auto_seq")) {
    db.exec(`
      ALTER TABLE rooms ADD COLUMN auto_seq INTEGER NOT NULL DEFAULT 0;
      UPDATE rooms SET auto_seq = coalesce((SELECT max(seq) FROM messages WHERE room_id = rooms.id), 0);
    `);
  }
  db.exec(`
    CREATE TABLE IF NOT EXISTS auto_usage (
      room_id TEXT NOT NULL REFERENCES rooms(id), day TEXT NOT NULL, count INTEGER NOT NULL,
      PRIMARY KEY (room_id, day)
    );
    PRAGMA user_version = 9;
  `);
}

export function openDatabase(directory) {
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(join(directory, "hosted.sqlite"));
  try {
    db.exec("PRAGMA busy_timeout = 5000; PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;");
    transaction(db, () => {
      const { user_version: version } = db.prepare("PRAGMA user_version").get();
      // The unique (room_id, rev) constraint supplies the replay index.
      if (version > 10) throw new Error("数据库版本高于当前服务支持的版本");
      if (version === 0) db.exec(schema);
      if (version < 2) db.exec(roomContentSchema);
      if (version < 3) db.exec(preferencesSchema);
      if (version < 4) db.exec(workbenchesSchema);
      if (version < 5) db.exec(roomAgentSchema);
      if (version < 6) db.exec("ALTER TABLE users ADD COLUMN gateway_reasoning TEXT NOT NULL DEFAULT '{}';");
      if (version < 7) db.exec(modelChatSchema);
      // 降级演练或独立构建可能已在低版本号上带出 v8 的列；重复执行会因列已存在而失败。
      if (version < 8) {
        const hasReasoning = db.prepare("SELECT 1 FROM pragma_table_info('messages') WHERE name = 'reasoning'").get();
        db.exec((hasReasoning ? "" : reasoningAndImagesSchema) + "PRAGMA user_version = 8;");
      }
      if (version < 9) migrateAutoSummary(db);
      if (version < 10) {
        const hasConcurrency = db.prepare("SELECT 1 FROM pragma_table_info('rooms') WHERE name = 'ai_concurrency'").get();
        if (!hasConcurrency) db.exec(`ALTER TABLE rooms ADD COLUMN ai_concurrency INTEGER NOT NULL DEFAULT 3
          CHECK (typeof(ai_concurrency) = 'integer' AND ai_concurrency >= 1);`);
        db.exec("PRAGMA user_version = 10;");
      }
      db.exec(`CREATE TABLE IF NOT EXISTS room_workbench_drafts (
        chat_id TEXT PRIMARY KEY REFERENCES room_workbenches(chat_id) ON DELETE CASCADE,
        base_id TEXT REFERENCES messages(id), text TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK (revision > 0)
      )`);
    });
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export const now = () => new Date().toISOString();

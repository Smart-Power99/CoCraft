import { transaction } from "../../shared/sqlite-transaction.mjs";

export const harnessVersion = 5;

const schema = `
  CREATE TABLE agent_runs (
    id TEXT PRIMARY KEY,
    actor_id TEXT NOT NULL, session_id TEXT NOT NULL, client_request_id TEXT NOT NULL,
    room_id TEXT, visibility TEXT NOT NULL CHECK (visibility IN ('private','room')),
    root_run_id TEXT NOT NULL, parent_run_id TEXT,
    status TEXT NOT NULL CHECK (status IN ('CREATED','QUEUED','RUNNING','SUSPENDED','CANCELLING','COMPLETED','FAILED','CANCELLED')),
    version INTEGER NOT NULL CHECK (version >= 0), last_event_seq INTEGER NOT NULL CHECK (last_event_seq >= 1),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1),
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (actor_id, session_id, client_request_id), UNIQUE (id, actor_id, session_id),
    FOREIGN KEY (root_run_id, actor_id, session_id) REFERENCES agent_runs(id, actor_id, session_id) ON DELETE RESTRICT,
    FOREIGN KEY (parent_run_id, actor_id, session_id) REFERENCES agent_runs(id, actor_id, session_id) ON DELETE RESTRICT,
    CHECK (json_extract(data,'$.id') IS id AND json_extract(data,'$.actorId') IS actor_id
      AND json_extract(data,'$.input.scope.sessionId') IS session_id
      AND json_extract(data,'$.input.clientRequestId') IS client_request_id
      AND json_extract(data,'$.input.scope.roomId') IS room_id AND json_extract(data,'$.input.scope.visibility') IS visibility
      AND json_extract(data,'$.rootRunId') IS root_run_id AND json_extract(data,'$.parentRunId') IS parent_run_id
      AND json_extract(data,'$.status') IS status AND json_extract(data,'$.version') IS version
      AND json_extract(data,'$.lastEventSeq') IS last_event_seq AND json_extract(data,'$.schemaVersion') IS schema_version)
  ) STRICT;
  CREATE INDEX agent_runs_session ON agent_runs(actor_id, session_id, created_at);
  CREATE INDEX agent_runs_room ON agent_runs(room_id, visibility, created_at);
  CREATE INDEX agent_runs_parent ON agent_runs(parent_run_id);
  CREATE INDEX agent_runs_root ON agent_runs(root_run_id);

  CREATE TABLE agent_steps (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE RESTRICT,
    step_index INTEGER NOT NULL CHECK (step_index >= 0), version INTEGER NOT NULL CHECK (version >= 0),
    status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','DENIED','CANCELLED','UNKNOWN')),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (run_id, step_index), UNIQUE (run_id, id),
    CHECK (json_extract(data,'$.id') IS id AND json_extract(data,'$.runId') IS run_id
      AND json_extract(data,'$.index') IS step_index AND json_extract(data,'$.version') IS version
      AND json_extract(data,'$.status') IS status AND json_extract(data,'$.schemaVersion') IS schema_version)
  ) STRICT;
  CREATE TABLE agent_tool_calls (
    id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE RESTRICT,
    step_id TEXT NOT NULL, call_id TEXT NOT NULL, version INTEGER NOT NULL CHECK (version >= 0),
    status TEXT NOT NULL CHECK (status IN ('PENDING','RUNNING','COMPLETED','FAILED','DENIED','CANCELLED','UNKNOWN')),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1), created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)),
    UNIQUE (run_id, call_id),
    FOREIGN KEY (run_id, step_id) REFERENCES agent_steps(run_id,id) ON DELETE RESTRICT,
    CHECK (json_extract(data,'$.id') IS id AND json_extract(data,'$.runId') IS run_id
      AND json_extract(data,'$.stepId') IS step_id AND json_extract(data,'$.callId') IS call_id
      AND json_extract(data,'$.version') IS version AND json_extract(data,'$.status') IS status
      AND json_extract(data,'$.schemaVersion') IS schema_version)
  ) STRICT;
  CREATE INDEX agent_tool_calls_step ON agent_tool_calls(run_id, step_id);

  CREATE TABLE agent_events (
    id TEXT NOT NULL UNIQUE, run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE RESTRICT,
    seq INTEGER NOT NULL CHECK (seq >= 1), type TEXT NOT NULL,
    schema_version INTEGER NOT NULL CHECK (schema_version = 1), created_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)), PRIMARY KEY (run_id, seq),
    CHECK (json_extract(data,'$.id') IS id AND json_extract(data,'$.runId') IS run_id
      AND json_extract(data,'$.seq') IS seq AND json_extract(data,'$.type') IS type
      AND json_extract(data,'$.schemaVersion') IS schema_version)
  ) STRICT;
  CREATE TABLE agent_checkpoints (
    run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE RESTRICT,
    version INTEGER NOT NULL CHECK (version >= 0), last_event_seq INTEGER NOT NULL CHECK (last_event_seq >= 1),
    schema_version INTEGER NOT NULL CHECK (schema_version = 1), created_at TEXT NOT NULL,
    data TEXT NOT NULL CHECK (json_valid(data)), PRIMARY KEY (run_id, version),
    FOREIGN KEY (run_id,last_event_seq) REFERENCES agent_events(run_id,seq) ON DELETE RESTRICT,
    CHECK (json_extract(data,'$.runId') IS run_id AND json_extract(data,'$.version') IS version
      AND json_extract(data,'$.lastEventSeq') IS last_event_seq AND json_extract(data,'$.schemaVersion') IS schema_version)
  ) STRICT;
`;

// Explicit invocation only. Hosted's opted-in startup calls this; disabled startup does not.
// Never change the host application's PRAGMA user_version.
export function migrateHarness(db) {
  if (!db.prepare("PRAGMA foreign_keys").get().foreign_keys || db.isTransaction) {
    throw new Error("Harness 迁移需要启用外键且不在现有事务内");
  }
  return transaction(db, () => {
    db.exec("CREATE TABLE IF NOT EXISTS harness_migrations (version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL) STRICT;");
    const version = db.prepare("SELECT coalesce(max(version),0) AS version FROM harness_migrations").get().version;
    if (version > harnessVersion) throw new Error("Harness 数据版本高于当前支持版本");
    if (version === 0) {
      db.exec(schema);
      db.prepare("INSERT INTO harness_migrations VALUES (1,?)").run(new Date().toISOString());
    }
    if (version < 2) {
      db.exec(`CREATE TABLE agent_run_queue (
        run_id TEXT PRIMARY KEY REFERENCES agent_runs(id) ON DELETE RESTRICT,
        queued_at TEXT NOT NULL, priority INTEGER NOT NULL DEFAULT 0,
        attempt INTEGER NOT NULL DEFAULT 0 CHECK(attempt >= 0),
        lease_owner TEXT, lease_until INTEGER,
        fencing_token INTEGER NOT NULL DEFAULT 0 CHECK(fencing_token >= 0),
        CHECK ((lease_owner IS NULL) = (lease_until IS NULL))
      ) STRICT;
      CREATE INDEX agent_run_queue_order ON agent_run_queue(priority DESC, queued_at, run_id);`);
      // Deliberately do not enqueue M1's unfinished runs: their execution outcome is unknown.
      db.prepare("INSERT INTO harness_migrations VALUES (2,?)").run(new Date().toISOString());
    }
    if (version < 3) {
      db.exec(`CREATE TABLE agent_approvals (
        id TEXT PRIMARY KEY, run_id TEXT NOT NULL REFERENCES agent_runs(id) ON DELETE RESTRICT,
        tool_call_id TEXT NOT NULL UNIQUE REFERENCES agent_tool_calls(id) ON DELETE RESTRICT,
        status TEXT NOT NULL CHECK(status IN ('pending','approved','denied','expired','cancelled')),
        expires_at TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)),
        CHECK(json_extract(data,'$.id') IS id AND json_extract(data,'$.runId') IS run_id
          AND json_extract(data,'$.toolCallId') IS tool_call_id AND json_extract(data,'$.status') IS status
          AND json_extract(data,'$.expiresAt') IS expires_at)
      ) STRICT;
      CREATE INDEX agent_approvals_run ON agent_approvals(run_id);
      CREATE INDEX agent_approvals_expiry ON agent_approvals(expires_at) WHERE status='pending';`);
      db.prepare("INSERT INTO harness_migrations VALUES (3,?)").run(new Date().toISOString());
    }
    if (version < 4) {
      db.exec(`CREATE TABLE agent_skill_packages (
        id TEXT PRIMARY KEY, kind TEXT NOT NULL CHECK(kind IN ('personal','room','approved')),
        scope_id TEXT NOT NULL, slug TEXT NOT NULL, revision TEXT NOT NULL, enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        UNIQUE(kind, scope_id, slug)
      ) STRICT;
      CREATE TABLE agent_skill_versions (
        package_id TEXT NOT NULL REFERENCES agent_skill_packages(id) ON DELETE CASCADE,
        revision TEXT NOT NULL, data TEXT NOT NULL CHECK(json_valid(data)), PRIMARY KEY(package_id,revision)
      ) STRICT;
      CREATE TABLE agent_mcp_servers (
        id TEXT PRIMARY KEY, actor_id TEXT NOT NULL, workspace_id TEXT NOT NULL, endpoint TEXT NOT NULL,
        revision INTEGER NOT NULL CHECK(revision>=1), enabled INTEGER NOT NULL CHECK(enabled IN (0,1)),
        credential TEXT, tools TEXT NOT NULL CHECK(json_valid(tools)), status TEXT NOT NULL, checked_at TEXT
      ) STRICT;
      CREATE INDEX agent_mcp_servers_scope ON agent_mcp_servers(actor_id,workspace_id);`);
      db.prepare("INSERT INTO harness_migrations VALUES (4,?)").run(new Date().toISOString());
    }
    if (version < 5) {
      db.exec(`CREATE TABLE agent_tool_payloads (
        tool_call_id TEXT PRIMARY KEY REFERENCES agent_tool_calls(id) ON DELETE CASCADE,
        ciphertext TEXT NOT NULL
      ) STRICT;`);
      db.prepare("INSERT INTO harness_migrations VALUES (5,?)").run(new Date().toISOString());
    }
    return harnessVersion;
  });
}

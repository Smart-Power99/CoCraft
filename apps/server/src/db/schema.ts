import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type {
  Checkpoint,
  FileOpinion,
  ActionOutcome,
  ModelApi,
  ManagedModel,
  SessionFileKind,
  RunError,
  RunEvent,
} from "@cocraft/protocol";
import { sql } from "drizzle-orm";
import {
  boolean,
  bigint,
  check,
  customType,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";

const createdAt = () => timestamp("created_at", { withTimezone: true }).notNull().defaultNow();

export const accounts = pgTable("accounts", {
  id: uuid("id").primaryKey().defaultRandom(),
  username: text("username").unique().notNull(),
  passwordHash: text("password_hash").notNull(),
  admin: boolean("admin").notNull().default(false),
  presence: text("presence", { enum: ["online", "focus", "dnd"] })
    .notNull()
    .default("online"),
  createdAt: createdAt(),
});

export const accountAgents = pgTable("account_agents", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  agents: jsonb("agents").$type<import("@cocraft/protocol").AgentProfile[]>().notNull(),
  revision: integer("revision").notNull(),
});

export const accountMemories = pgTable("account_memories", {
  accountId: uuid("account_id")
    .primaryKey()
    .references(() => accounts.id, { onDelete: "cascade" }),
  enabled: boolean("enabled").notNull(),
  memory: text("memory").notNull(),
  revision: integer("revision").notNull(),
});

export const logins = pgTable("logins", {
  digest: text("digest").primaryKey(),
  accountId: uuid("account_id")
    .notNull()
    .references(() => accounts.id, { onDelete: "cascade" }),
  expires: timestamp("expires", { withTimezone: true }).notNull(),
});

export const projects = pgTable(
  "projects",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    ownerId: uuid("owner_id")
      .notNull()
      .references(() => accounts.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    notes: text("notes").notNull().default(""),
    autoNotes: jsonb("auto_notes").$type<string[]>().notNull().default([]),
    autoEnabled: boolean("auto_enabled").notNull().default(true),
    revision: integer("revision").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("projects_owner_idx").on(t.ownerId)],
);

export const sessions = pgTable("sessions", {
  projectId: uuid("project_id").references(() => projects.id, { onDelete: "set null" }),
  ownerId: uuid("owner_id").references(() => accounts.id),
  id: uuid("id").primaryKey().defaultRandom(),
  title: text("title"),
  createdAt: createdAt(),
});

export const sessionContexts = pgTable("session_contexts", {
  sessionId: uuid("session_id")
    .primaryKey()
    .references(() => sessions.id, { onDelete: "cascade" }),
  rules: text("rules").notNull(),
  memory: text("memory").notNull(),
  policy: text("policy", { enum: ["standard", "local", "readonly"] }).notNull(),
  revision: integer("revision").notNull(),
});

export const runs = pgTable(
  "runs",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    status: text("status", { enum: ["running", "succeeded", "failed", "cancelled"] }).notNull(),
    model: text("model").notNull(),
    parentRunId: uuid("parent_run_id").unique("runs_one_successor"),
    checkpoint: jsonb("checkpoint").$type<Checkpoint>(),
    outcomes: jsonb("action_outcomes").$type<Record<string, ActionOutcome>>().notNull().default({}),
    artifacts: jsonb("artifacts")
      .$type<
        { id: string; name: string; digest: string; opinion?: FileOpinion & { focus: string } }[]
      >()
      .notNull()
      .default([]),
    error: jsonb("error").$type<RunError>(),
    createdAt: createdAt(),
    finishedAt: timestamp("finished_at", { withTimezone: true }),
  },
  (table) => [
    index("runs_session_id_idx").on(table.sessionId),
    uniqueIndex("runs_one_running_per_session")
      .on(table.sessionId)
      .where(sql`${table.status} = 'running'`),
    check(
      "runs_status_check",
      sql`${table.status} in ('running', 'succeeded', 'failed', 'cancelled')`,
    ),
  ],
);

export const sessionMessages = pgTable(
  "session_messages",
  {
    id: bigint("id", { mode: "number" }).primaryKey().generatedAlwaysAsIdentity(),
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id),
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    message: jsonb("message").$type<AgentMessage>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [index("session_messages_session_id_idx").on(table.sessionId, table.id)],
);

export const runEvents = pgTable(
  "run_events",
  {
    runId: uuid("run_id")
      .notNull()
      .references(() => runs.id),
    seq: integer("seq").notNull(),
    type: text("type").$type<RunEvent["type"]>().notNull(),
    data: jsonb("data").$type<RunEvent["data"]>().notNull(),
    createdAt: createdAt(),
  },
  (table) => [primaryKey({ columns: [table.runId, table.seq] })],
);

export const modelConnections = pgTable("model_connections", {
  displayName: text("display_name"),
  id: text("id").primaryKey(),
  api: text("api").$type<ModelApi>().notNull(),
  baseUrl: text("base_url").notNull(),
  model: jsonb("model").$type<ManagedModel | ManagedModel[]>().notNull(),
  sealedKey: text("sealed_key"),
});

const bytea = customType<{ data: Buffer; driverData: Uint8Array }>({
  dataType: () => "bytea",
  fromDriver: (bytes) => Buffer.from(bytes),
});

export const officeFiles = pgTable(
  "office_files",
  {
    sessionId: uuid("session_id")
      .notNull()
      .references(() => sessions.id, { onDelete: "cascade" }),
    id: text("id").notNull(),
    parentId: text("parent_id"),
    source: jsonb("source").$type<import("@cocraft/protocol").FileSource>(),
    restoredFrom: text("restored_from"),
    authored: boolean("authored").notNull().default(false),
    runId: uuid("run_id").references(() => runs.id, { onDelete: "cascade" }),
    name: text("name").notNull(),
    kind: text("kind").$type<SessionFileKind>().notNull(),
    size: integer("size").notNull(),
    bytes: bytea("bytes").notNull(),
    createdAt: createdAt(),
  },
  (table) => [
    primaryKey({ columns: [table.sessionId, table.id] }),
    uniqueIndex("office_files_one_revision").on(table.sessionId, table.parentId),
  ],
);

export const installedSkills = pgTable("installed_skills", {
  origin: text("origin"),
  files: jsonb("files").$type<{ path: string; content: string }[]>().notNull().default([]),
  previousFiles: jsonb("previous_files").$type<{ path: string; content: string }[]>(),
  revision: integer("revision").notNull().default(1),
  previousSource: text("previous_source"),
  id: text("id").primaryKey(),
  source: text("source").notNull(),
  createdAt: createdAt(),
});
export const managedMcp = pgTable("managed_mcp", {
  id: text("id").primaryKey(),
  url: text("url").notNull(),
  sealedToken: text("sealed_token"),
  createdAt: createdAt(),
});

export const disabledPlugins = pgTable("disabled_plugins", { id: text("id").primaryKey() });

export const rooms = pgTable("rooms", {
  id: uuid("id").primaryKey().defaultRandom(),
  name: text("name").notNull(),
  ownerId: uuid("owner_id")
    .notNull()
    .references(() => accounts.id),
  invite: uuid("invite").unique().notNull().defaultRandom(),
  revision: integer("revision").notNull().default(0),
  createdAt: createdAt(),
});
export const members = pgTable(
  "room_members",
  {
    sessionId: uuid("session_id")
      .unique()
      .references(() => sessions.id, { onDelete: "set null" }),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    accountId: uuid("account_id")
      .notNull()
      .references(() => accounts.id),
  },
  (t) => [primaryKey({ columns: [t.roomId, t.accountId] })],
);
export const items = pgTable(
  "room_items",
  {
    id: uuid("id").primaryKey().defaultRandom(),
    roomId: uuid("room_id")
      .notNull()
      .references(() => rooms.id, { onDelete: "cascade" }),
    author: uuid("author")
      .notNull()
      .references(() => accounts.id),
    body: text("body").notNull(),
    title: text("title"),
    kind: text("kind").$type<SessionFileKind>(),
    bytes: bytea("bytes"),
    x: integer("x").notNull(),
    y: integer("y").notNull(),
    onCanvas: boolean("on_canvas").notNull().default(true),
    version: integer("version").notNull().default(0),
    createdAt: createdAt(),
  },
  (t) => [index("room_timeline").on(t.roomId, t.createdAt)],
);

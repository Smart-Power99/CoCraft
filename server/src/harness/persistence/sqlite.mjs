import { randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { transaction } from "../../shared/sqlite-transaction.mjs";
import { HarnessError } from "../core/errors.mjs";
import { authorizeRun, persistenceGuard } from "../core/persistence-policy.mjs";
import { assertEntityStatusTransition, assertRunStatusTransition } from "../core/state-machine.mjs";
import { HarnessEvent } from "../events/contracts.mjs";
import { Checkpoint, Counter, Run, Step, ToolCall } from "../schemas/contracts.mjs";
import { CheckpointQuery, CommitEntities, EventQuery, RunQuery } from "./contracts.mjs";

const final = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const runTypes = { CREATED: "run.created", QUEUED: "run.queued", RUNNING: "run.started", SUSPENDED: "run.suspended",
  CANCELLING: "run.cancelling", COMPLETED: "run.completed", FAILED: "run.failed", CANCELLED: "run.cancelled" };
const stepStatuses = { "step.created": "PENDING", "step.started": "RUNNING", "step.completed": "COMPLETED",
  "step.failed": "FAILED", "step.denied": "DENIED", "step.cancelled": "CANCELLED", "step.unknown": "UNKNOWN" };

function parse(schema, value) {
  const parsed = schema.safeParse(value);
  if (!parsed.success) throw new HarnessError("invalid_input", { cause: parsed.error });
  return parsed.data;
}
function safe(work) {
  try { return work(); }
  catch (cause) {
    if (cause instanceof HarnessError) throw cause;
    const primary = cause.errcode & 255;
    throw new HarnessError(primary === 5 || primary === 6 ? "storage_busy" : primary === 19 ? "conflict" : "internal_error", { cause });
  }
}
function decode(schema, row) { return row ? schema.parse(JSON.parse(row.data)) : null; }
function identity(run) {
  const { status, suspension, error, usage, version, lastEventSeq, updatedAt, ...immutable } = run;
  return immutable;
}
function request(run) { return { input: run.input, definition: run.definition, trigger: run.trigger, parentRunId: run.parentRunId }; }
function requireEqual(a, b) { if (!equal(a, b)) throw new HarnessError("invalid_input"); }

/**
 * Requires an explicitly migrated connection and a trusted synchronous authorization policy.
 * Does not open files, migrate, choose a principal, or publish.
 * All transaction bodies are synchronous. Only committed values leave these async methods.
 */
export function createSQLiteRepositories(db, { authorize, secrets = [] } = {}) {
  if (typeof authorize !== "function") throw new Error("Harness 存储需要显式同步授权策略");
  const inspect = persistenceGuard(secrets);
  if (!db.prepare("PRAGMA foreign_keys").get().foreign_keys || db.isTransaction
    || db.prepare("SELECT max(version) AS version FROM harness_migrations").get().version !== 1) {
    throw new Error("Harness 存储需要已迁移、启用外键且不在事务内的连接");
  }
  const findRun = db.prepare("SELECT data FROM agent_runs WHERE id=?");
  const byRequest = db.prepare("SELECT data FROM agent_runs WHERE actor_id=? AND session_id=? AND client_request_id=?");
  const findCheckpoint = db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? AND (? IS NULL OR version=?) ORDER BY version DESC LIMIT 1");
  const insertEvent = db.prepare("INSERT INTO agent_events(id,run_id,seq,type,schema_version,created_at,data) VALUES (?,?,?,?,?,?,?)");
  const insertRun = db.prepare(`INSERT INTO agent_runs
    (id,actor_id,session_id,client_request_id,room_id,visibility,root_run_id,parent_run_id,status,version,last_event_seq,schema_version,created_at,updated_at,data)
    VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const updateRun = db.prepare(`UPDATE agent_runs SET status=?,version=?,last_event_seq=last_event_seq+?,updated_at=?,data=?
    WHERE id=? AND version=? RETURNING last_event_seq`);
  const insertCheckpoint = db.prepare("INSERT INTO agent_checkpoints(run_id,version,last_event_seq,schema_version,created_at,data) VALUES (?,?,?,?,?,?)");
  const readEvents = db.prepare("SELECT data FROM agent_events WHERE run_id=? AND seq>? ORDER BY seq LIMIT ?");
  const entityStatements = {};
  for (const [kind, table] of [["step", "agent_steps"], ["toolCall", "agent_tool_calls"]]) {
    entityStatements[kind] = {
      get: db.prepare(`SELECT data FROM ${table} WHERE run_id=? AND id=?`),
      insert: db.prepare(kind === "step" ? `INSERT INTO agent_steps
        (id,run_id,step_index,version,status,schema_version,created_at,updated_at,data) VALUES (?,?,?,?,?,?,?,?,?)`
        : `INSERT INTO agent_tool_calls
        (id,run_id,step_id,call_id,version,status,schema_version,created_at,updated_at,data) VALUES (?,?,?,?,?,?,?,?,?,?)`),
      update: db.prepare(`UPDATE ${table} SET status=?,version=?,updated_at=?,data=? WHERE run_id=? AND id=? AND version=?`),
    };
  }
  function append(event) {
    insertEvent.run(event.id, event.runId, event.seq, event.type, event.schemaVersion, event.timestamp, JSON.stringify(event));
  }
  function checkpointAt(runId, version) { return decode(Checkpoint, findCheckpoint.get(runId, version ?? null, version ?? null)); }

  function writeEntity(kind, mutation, event) {
    const { record, expectedVersion } = mutation;
    const statements = entityStatements[kind];
    if (record.runId !== event.runId || Date.parse(record.updatedAt) > Date.parse(event.timestamp)) throw new HarnessError("invalid_input");
    if (kind === "step") {
      if (event.payload.stepId !== record.id || event.stepId !== record.id || stepStatuses[event.type] !== record.status) throw new HarnessError("invalid_input");
    } else if (!event.type.startsWith("tool.") || event.payload.toolCallId !== record.id || event.payload.status !== record.status
      || (event.stepId !== undefined && event.stepId !== record.stepId)) {
      throw new HarnessError("invalid_input");
    }
    if (expectedVersion === null) {
      if (record.version !== 0 || record.status !== "PENDING") throw new HarnessError("invalid_input");
      const values = kind === "step" ? [record.id, record.runId, record.index] : [record.id, record.runId, record.stepId, record.callId];
      statements.insert.run(...values, record.version, record.status, record.schemaVersion, record.createdAt, record.updatedAt, JSON.stringify(record));
    } else {
      const previous = decode(kind === "step" ? Step : ToolCall, statements.get.get(record.runId, record.id));
      if (!previous || previous.version !== expectedVersion) throw new HarnessError("conflict");
      if (record.version !== expectedVersion + 1 || Date.parse(record.updatedAt) < Date.parse(previous.updatedAt)) throw new HarnessError("invalid_input");
      const immutable = value => {
        const { status, version, updatedAt, ...fields } = value;
        if (kind === "toolCall") delete fields.resultRef;
        return fields;
      };
      requireEqual(immutable(record), immutable(previous));
      assertEntityStatusTransition(previous, record);
      if (statements.update.run(record.status, record.version, record.updatedAt, JSON.stringify(record), record.runId, record.id, expectedVersion).changes !== 1) {
        throw new HarnessError("conflict");
      }
    }
  }

  return {
    runs: {
      async get(query) { return safe(() => {
        const run = decode(Run, findRun.get(parse(RunQuery, query).runId));
        if (run) authorizeRun(authorize, "read", run);
        return run;
      }); },
      async create(value) {
        return safe(() => {
          const input = parse(Run, value);
          authorizeRun(authorize, "create", input);
          inspect(input);
          if (input.status !== "CREATED" || input.version !== 0 || input.lastEventSeq !== 0) throw new HarnessError("invalid_input");
          return transaction(db, () => {
            authorizeRun(authorize, "create", input);
            const existing = decode(Run, byRequest.get(input.actorId, input.input.scope.sessionId, input.input.clientRequestId));
            if (existing) {
              authorizeRun(authorize, "read", existing);
              if (!equal(request(existing), request(input))) throw new HarnessError("conflict");
              return { run: existing, duplicate: true };
            }
            if (input.parentRunId) {
              const parent = decode(Run, findRun.get(input.parentRunId));
              if (!parent || parent.rootRunId !== input.rootRunId || parent.actorId !== input.actorId
                || parent.input.scope.sessionId !== input.input.scope.sessionId || parent.input.scope.roomId !== input.input.scope.roomId
                || (parent.input.scope.visibility === "private" && input.input.scope.visibility === "room")) throw new HarnessError("invalid_input");
            }
            const run = { ...input, lastEventSeq: 1 };
            insertRun.run(run.id, run.actorId, run.input.scope.sessionId, run.input.clientRequestId, run.input.scope.roomId ?? null,
              run.input.scope.visibility, run.rootRunId, run.parentRunId, run.status, run.version, run.lastEventSeq,
              run.schemaVersion, run.createdAt, run.updatedAt, JSON.stringify(run));
            append(HarnessEvent.parse({ schemaVersion: 1, id: randomUUID(), runId: run.id, actorId: run.actorId, scope: run.input.scope,
              seq: 1, type: "run.created", timestamp: run.createdAt, traceId: run.traceId, payload: { status: "CREATED" } }));
            return { run, duplicate: false };
          });
        });
      },
      async commit(value, expectedVersion, rawEvent, rawCheckpoint, rawEntities = {}) {
        return safe(() => {
          const proposed = parse(Run, value);
          expectedVersion = parse(Counter, expectedVersion);
          const batch = Array.isArray(rawEvent) ? rawEvent.map(value => parse(HarnessEvent, value)) : [parse(HarnessEvent, rawEvent)];
          const event = batch.at(-1);
          const checkpoint = rawCheckpoint === undefined ? null : parse(Checkpoint, rawCheckpoint);
          const entities = parse(CommitEntities, rawEntities);
          if (!event || (Array.isArray(rawEvent) && (batch.length !== 2 || batch[0].type !== "message.completed"
            || event.type !== "run.completed" || !checkpoint || entities.step || entities.toolCall))) throw new HarnessError("invalid_input");
          if (batch.length === 2) requireEqual(checkpoint.messages, [batch[0].payload.message]);
          inspect([proposed, batch, checkpoint, entities]);
          return transaction(db, () => {
            const previous = decode(Run, findRun.get(proposed.id));
            if (!previous) throw new HarnessError("not_found");
            authorizeRun(authorize, "commit", previous);
            if (previous.version !== expectedVersion) throw new HarnessError("conflict");
            if (final.has(previous.status)) {
              const kind = entities.step ? "step" : "toolCall";
              const mutation = entities[kind];
              const oldEntity = mutation && decode(kind === "step" ? Step : ToolCall,
                entityStatements[kind].get.get(previous.id, mutation.record.id));
              // A terminal Run remains terminal, but an unknown external outcome can still be reconciled.
              if (proposed.status !== previous.status || !oldEntity || oldEntity.status !== "UNKNOWN"
                || !["COMPLETED", "FAILED"].includes(mutation.record.status)) {
                throw new HarnessError("invalid_transition", { traceId: previous.traceId });
              }
            }
            requireEqual(identity(proposed), identity(previous));
            if (proposed.version !== expectedVersion + 1 || proposed.lastEventSeq !== previous.lastEventSeq
              || Date.parse(proposed.updatedAt) < Date.parse(previous.updatedAt)) throw new HarnessError("invalid_input");
            for (const [index, item] of batch.entries()) {
              requireEqual([item.runId, item.actorId, item.scope, item.traceId, item.timestamp],
                [previous.id, previous.actorId, previous.input.scope, previous.traceId, proposed.updatedAt]);
              if (item.seq !== previous.lastEventSeq + index + 1) throw new HarnessError("conflict");
            }
            if (proposed.status !== previous.status) {
              assertRunStatusTransition(previous, proposed);
              const type = previous.status === "SUSPENDED" && proposed.status === "QUEUED" ? "run.resumed" : runTypes[proposed.status];
              if (event.type !== type || event.payload.status !== proposed.status) throw new HarnessError("invalid_input");
            } else {
              if (event.type.startsWith("run.")) throw new HarnessError("invalid_transition");
              requireEqual([proposed.suspension, proposed.error], [previous.suspension, previous.error]);
            }
            if (event.type === "run.failed") {
              requireEqual(proposed.error, { ...new HarnessError(proposed.error.code).toJSON(), traceId: proposed.traceId });
              requireEqual(event.payload.error, proposed.error);
            }
            if (event.type === "usage.updated") requireEqual(event.payload.usage, proposed.usage);
            else requireEqual(proposed.usage, previous.usage);
            if (event.type === "run.suspended") {
              requireEqual(event.payload.suspension, proposed.suspension);
              if (!checkpoint || checkpoint.phase !== "suspended" || checkpoint.version !== proposed.suspension.checkpointVersion) throw new HarnessError("invalid_input");
            }
            if (previous.status === "SUSPENDED" && !checkpointAt(previous.id, previous.suspension.checkpointVersion)) {
              throw new HarnessError("resume_not_ready");
            }
            const run = { ...proposed, lastEventSeq: previous.lastEventSeq + batch.length };
            const updated = updateRun.get(run.status, run.version, batch.length, run.updatedAt, JSON.stringify(run), run.id, expectedVersion);
            if (!updated) throw new HarnessError("conflict");
            if (entities.step) writeEntity("step", entities.step, event);
            if (entities.toolCall) writeEntity("toolCall", entities.toolCall, event);
            if ((event.type.startsWith("step.") && !entities.step) || (event.type.startsWith("tool.") && !entities.toolCall)) throw new HarnessError("invalid_input");
            for (const item of batch) {
              if (item.stepId && !entityStatements.step.get.get(run.id, item.stepId)) throw new HarnessError("invalid_input");
              if ("toolCallId" in item.payload && !entityStatements.toolCall.get.get(run.id, item.payload.toolCallId)) throw new HarnessError("invalid_input");
            }
            for (const item of batch) append(item);
            if (checkpoint) {
              const latest = checkpointAt(run.id);
              if (checkpoint.runId !== run.id || checkpoint.lastEventSeq !== previous.lastEventSeq
                || Date.parse(checkpoint.createdAt) > Date.parse(run.updatedAt)) throw new HarnessError("invalid_input");
              if (latest && checkpoint.version <= latest.version) throw new HarnessError("conflict");
              for (const id of checkpoint.pendingToolCallIds) {
                if (!entityStatements.toolCall.get.get(run.id, id)) throw new HarnessError("invalid_input");
              }
              const saved = { ...checkpoint, lastEventSeq: run.lastEventSeq };
              if (event.type === "checkpoint.saved") requireEqual(event.payload, { version: saved.version, lastEventSeq: saved.lastEventSeq });
              insertCheckpoint.run(saved.runId, saved.version, saved.lastEventSeq, saved.schemaVersion, saved.createdAt, JSON.stringify(saved));
            } else if (event.type === "checkpoint.saved") throw new HarnessError("invalid_input");
            return run;
          });
        });
      },
    },
    events: {
      async read(query) {
        return safe(() => { const { runId, afterSeq, limit } = parse(EventQuery, query);
          const run = decode(Run, findRun.get(runId));
          if (run) authorizeRun(authorize, "events", run);
          return readEvents.all(runId, afterSeq, limit).map(row => decode(HarnessEvent, row)); });
      },
    },
    checkpoints: {
      async get(query) { return safe(() => {
        const { runId, version } = parse(CheckpointQuery, query);
        const run = decode(Run, findRun.get(runId));
        if (run) authorizeRun(authorize, "checkpoint", run);
        return checkpointAt(runId, version);
      }); },
    },
  };
}

import { createHash, randomUUID } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { transaction } from "../../shared/sqlite-transaction.mjs";
import { HarnessError } from "../core/errors.mjs";
import { recoveryAction } from "../core/recovery.mjs";
import { authorizeRun, persistenceGuard } from "../core/persistence-policy.mjs";
import { assertEntityStatusTransition, assertRunStatusTransition, transitionRun, transitionStep, transitionToolCall } from "../core/state-machine.mjs";
import { failedToolResult, toolResultForStorage, toolResultForModel } from "../tools/results.mjs";
import { HarnessEvent } from "../events/contracts.mjs";
import { Checkpoint, Counter, Run, Step, ToolCall, ToolResult } from "../schemas/contracts.mjs";
import { Approval } from "../schemas/approval.mjs";
import { ElicitationRequest, inputToolId, matchesElicitation } from "../schemas/elicitation.mjs";
import { canonicalJson } from "../schemas/canonical-json.mjs";
import { ownsLease } from "./queue.mjs";
import { ApprovalQuery, CheckpointQuery, CommitEntities, DecideApproval, EventQuery, InputQuery, RunQuery, SubmitInput,
  ToolCallQuery } from "./contracts.mjs";
import { harnessVersion } from "./migrations.mjs";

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
function request(run) { return { input: run.input, definition: run.definition, trigger: run.trigger, parentRunId: run.parentRunId, retryOfRunId: run.retryOfRunId }; }
function requireEqual(a, b) { if (!equal(a, b)) throw new HarnessError("invalid_input"); }

/**
 * Requires an explicitly migrated connection and a trusted synchronous authorization policy.
 * Does not open files, migrate, choose a principal, or publish.
 * All transaction bodies are synchronous. Only committed values leave these async methods.
 */
export function createSQLiteRepositories(db, { authorize, secrets = [], lease } = {}) {
  if (typeof authorize !== "function") throw new Error("Harness 存储需要显式同步授权策略");
  const inspect = persistenceGuard(secrets);
  if (!db.prepare("PRAGMA foreign_keys").get().foreign_keys || db.isTransaction
    || db.prepare("SELECT max(version) AS version FROM harness_migrations").get().version !== harnessVersion) {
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
  const unfinishedCalls = db.prepare("SELECT data FROM agent_tool_calls WHERE run_id=? AND status IN ('PENDING','RUNNING') ORDER BY created_at,id");
  const findApproval = db.prepare("SELECT data FROM agent_approvals WHERE run_id=? AND id=?");
  const findCallApproval = db.prepare("SELECT data FROM agent_approvals WHERE run_id=? AND tool_call_id=?");
  const insertApproval = db.prepare("INSERT INTO agent_approvals (id,run_id,tool_call_id,status,expires_at,data) VALUES (?,?,?,?,?,?)");
  const updateApproval = db.prepare("UPDATE agent_approvals SET status=?,data=? WHERE run_id=? AND id=? AND status='pending'");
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
  function inputCall(runId, requestId) {
    const call = decode(ToolCall, entityStatements.toolCall.get.get(runId, requestId));
    return call?.definition?.id === inputToolId ? call : null;
  }

  function matchApproval(run, approval, event) {
    const wait = run.suspension;
    const call = decode(ToolCall, entityStatements.toolCall.get.get(run.id, approval.toolCallId));
    if (wait?.reason !== "approval" || wait.approvalId !== approval.id || wait.expiresAt !== approval.expiresAt
      || approval.runId !== run.id || approval.requestedBy !== run.actorId || approval.executorId !== run.actorId
      || event.payload.approvalId !== approval.id || event.payload.toolCallId !== approval.toolCallId
      || call?.status !== "PENDING" || call.stepId !== event.stepId || !run.definition.tools.includes(approval.tool.id)) {
      throw new HarnessError("invalid_input");
    }
    requireEqual(approval.tool, call.definition);
    requireEqual(approval.paramsHash, createHash("sha256").update(JSON.stringify(canonicalJson(call.arguments))).digest("hex"));
    return call;
  }
  function requestApproval(run, approval, requested, checkpoint) {
    const call = matchApproval(run, approval, requested);
    if (approval.status !== "pending" || approval.createdAt !== run.updatedAt || !checkpoint?.pendingToolCallIds.includes(call.id)) {
      throw new HarnessError("invalid_input");
    }
    insertApproval.run(approval.id, run.id, call.id, approval.status, approval.expiresAt, JSON.stringify(approval));
  }
  function decideApproval(run, approval, event) {
    matchApproval(run, approval, event);
    const before = decode(Approval, findApproval.get(run.id, approval.id));
    if (!before || before.status !== "pending") throw new HarnessError("conflict");
    const binding = ({ status, decidedBy, decidedAt, ...fields }) => fields;
    requireEqual(binding(before), binding(approval));
    if (approval.status === "pending" || approval.decidedAt !== run.updatedAt
      || (approval.status === "expired" ? event.type !== "approval.expired"
        : event.type !== "approval.resolved" || run.input.scope.visibility !== "private" || approval.decidedBy !== run.actorId)) {
      throw new HarnessError("forbidden");
    }
    if (updateApproval.run(approval.status, JSON.stringify(approval), run.id, approval.id).changes !== 1) throw new HarnessError("conflict");
  }
  function pauseEvents(run, now) {
    let seq = run.lastEventSeq;
    return (type, payload, stepId) => ({ schemaVersion: 1, id: randomUUID(), runId: run.id, actorId: run.actorId,
      scope: run.input.scope, traceId: run.traceId, seq: ++seq, timestamp: now, type, payload, ...(stepId && { stepId }) });
  }
  async function endPause(run, saved, call, code, actorId, continuation, now) {
    const step = decode(Step, entityStatements.step.get.get(run.id, saved.execution.stepId));
    if (call?.status !== "PENDING" || step?.status !== "RUNNING") throw new HarnessError("resume_not_ready");
    const cancelled = code === "cancelled";
    const next = transitionRun(run, cancelled ? { type: "cancel", expectedVersion: run.version }
      : { type: "fail", code, expectedVersion: run.version }, { now });
    const endedStep = transitionStep(step, { type: "cancelled", expectedVersion: step.version },
      { now, cancellation: { runId: run.id, entityId: step.id, confirmationId: run.suspension.id } });
    const endedTool = transitionToolCall(call, { type: "cancel", expectedVersion: call.version }, { now });
    endedTool.result = toolResultForStorage(failedToolResult("cancelled", new HarnessError(code)));
    const event = pauseEvents(run, now);
    return repositories.runs.commit(next, run.version, [event("step.cancelled", { stepId: step.id }, step.id),
      event("tool.cancelled", { toolCallId: call.id, status: endedTool.status }, call.stepId),
      cancelled ? event("run.cancelled", { status: next.status, cancelledBy: actorId }) : event("run.failed", { status: next.status, error: next.error })],
    { ...saved, version: saved.version + 1, createdAt: now, lastEventSeq: run.lastEventSeq, pendingToolCallIds: [] },
    { ...continuation, step: { record: endedStep, expectedVersion: step.version },
      abandonedTools: [{ record: endedTool, expectedVersion: call.version }] });
  }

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
        if (kind === "toolCall") { delete fields.result; delete fields.resultRef; delete fields.externalJobId; }
        return fields;
      };
      requireEqual(immutable(record), immutable(previous));
      if (kind === "toolCall" && ((previous.externalJobId && record.externalJobId !== previous.externalJobId)
        || (!previous.externalJobId && record.externalJobId && previous.status !== "RUNNING" && previous.status !== "UNKNOWN"))) {
        throw new HarnessError("invalid_input");
      }
      if (event.type === "tool.receipt") {
        if (record.status !== "RUNNING" || previous.status !== "RUNNING" || !record.idempotencyKey
          || previous.externalJobId || !record.externalJobId || record.resultRef !== previous.resultRef
          || record.result !== undefined) throw new HarnessError("invalid_input");
      } else assertEntityStatusTransition(previous, record);
      if (statements.update.run(record.status, record.version, record.updatedAt, JSON.stringify(record), record.runId, record.id, expectedVersion).changes !== 1) {
        throw new HarnessError("conflict");
      }
    }
  }

  const repositories = {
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
            if (input.retryOfRunId) {
              const source = decode(Run, findRun.get(input.retryOfRunId));
              if (!source) throw new HarnessError("not_found");
              const a = input.input.scope, b = source.input.scope;
              if (!final.has(source.status) || a.sessionId !== b.sessionId || a.visibility !== b.visibility || a.roomId !== b.roomId
                || !input.trigger.messageId || input.trigger.messageId !== source.trigger.messageId
                || (a.visibility === "private" && input.actorId !== source.actorId)) throw new HarnessError("forbidden");
              authorizeRun(authorize, "retry-source", source);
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
          const ending = batch.length === 2 && batch[0].type === "message.completed" && event?.type === "run.completed"
            && checkpoint && !entities.step && !entities.toolCall;
          const approvalRequest = batch.length === 2 && batch[0].type === "approval.requested" && event?.type === "run.suspended"
            && event.payload.suspension.reason === "approval" && entities.approval;
          const approvalDecision = batch.length === 1 && ["approval.resolved", "approval.expired"].includes(event?.type)
            && !checkpoint && entities.approval;
          const abandonment = batch.length >= 2 && batch[0].type === "attempt.interrupted"
            && ((event?.type === "run.failed" && batch[0].payload.disposition === "fail")
              || (batch.length <= 3 && event?.type === "run.suspended" && batch[0].payload.disposition === "verify-effect"
                && event.payload.suspension.reason === "external" && event.payload.suspension.toolCallId));
          const abandoned = entities.abandonedTools ?? [];
          const externalContinuation = entities.externalContinuation;
          const approvalContinuation = entities.approvalContinuation;
          const inputContinuation = entities.inputContinuation;
          const continuation = approvalContinuation ?? inputContinuation;
          const waitEnding = continuation && batch.length === 3 && ["run.failed", "run.cancelled"].includes(event?.type)
            && batch[0].type === "step.cancelled" && batch[1].type === "tool.cancelled" && entities.step && abandoned.length === 1;
          const waitResume = continuation && batch.length === 1 && event?.type === "run.resumed"
            && !entities.step && !abandoned.length;
          const entityEvent = waitEnding ? batch[0] : abandonment ? batch[1] : event;
          if (!event || (Array.isArray(rawEvent) && !ending && !abandonment && !approvalRequest && !waitEnding)
            || (continuation && !waitEnding && !waitResume) || (continuation && entities.toolCall)
            || (entities.approval && !approvalRequest && !approvalDecision)) throw new HarnessError("invalid_input");
          if (ending) requireEqual(checkpoint.messages, [batch[0].payload.message]);
          if (abandonment && event.type === "run.failed") {
            const events = batch.slice(entities.step ? 2 : 1, -1);
            if (entities.toolCall || events.length !== abandoned.length
              || (entities.step && !["step.unknown", "step.cancelled"].includes(entityEvent.type))
              || events.some(item => !["tool.unknown", "tool.cancelled"].includes(item.type))) throw new HarnessError("invalid_input");
          } else if ((!waitEnding && abandoned.length) || (abandonment && (entities.step
            || (batch.length === 3 ? entityEvent.type !== "tool.unknown" || !entities.toolCall : entities.toolCall)))) {
            throw new HarnessError("invalid_input");
          }
          inspect([proposed, batch, checkpoint, entities]);
          return transaction(db, () => {
            const previous = decode(Run, findRun.get(proposed.id));
            if (!previous) throw new HarnessError("not_found");
            authorizeRun(authorize, "commit", previous);
            const claimed = db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(previous.id);
            const held = lease?.();
            // The control plane can request cancellation. An expired worker cannot acknowledge it.
            const cancelIntent = event.type === "run.cancelling" || (event.type === "run.cancelled"
              && ["CREATED", "QUEUED", "SUSPENDED"].includes(previous.status));
            if (claimed?.attempt > 0 && !cancelIntent && !approvalDecision && !continuation && !externalContinuation && !ownsLease(db, previous.id, held)) {
              throw new HarnessError("conflict");
            }
            if (held?.settlement && !abandonment) throw new HarnessError("invalid_transition");
            if (batch[0].type === "attempt.interrupted") {
              const resumed = !abandonment && batch.length === 1 && checkpoint && batch[0].payload.disposition === "resume";
              if ((!abandonment && !resumed) || (resumed && previous.status !== "RUNNING")
                || batch[0].payload.attempt !== (claimed?.attempt ?? 0) - (resumed ? 1 : 0)) throw new HarnessError("invalid_input");
              if (resumed) {
                const prior = checkpointAt(previous.id);
                if (!recoveryAction(prior) || prior.lastEventSeq !== previous.lastEventSeq) throw new HarnessError("resume_not_ready");
                requireEqual(checkpoint, { ...prior, version: prior.version + 1, createdAt: checkpoint.createdAt });
              }
            }
            if (externalContinuation) {
              const wait = previous.suspension;
              const call = wait?.reason === "external" && decode(ToolCall, entityStatements.toolCall.get.get(previous.id, externalContinuation));
              if (!call || wait.toolCallId !== call.id || !["UNKNOWN", "COMPLETED", "FAILED"].includes(call.status)
                || entities.approval || continuation || entities.abandonedTools
                || !["tool.completed", "tool.failed", "step.failed", "step.cancelled", "run.resumed", "run.failed", "run.cancelled"].includes(event.type)
                || entities.toolCall && entities.toolCall.record.id !== call.id
                || entities.step && entities.step.record.id !== call.stepId) throw new HarnessError("resume_not_ready");
              if (event.type === "run.resumed" && (call.status !== "COMPLETED" || !checkpoint?.execution
                || checkpoint.execution.loop.requiresLiveProtocol || !checkpoint.execution.loop.tools.some(tool => tool.id === call.id
                  && tool.status === "completed" && tool.resultRef === call.resultRef))) throw new HarnessError("resume_not_ready");
              if (event.type === "run.cancelled" && !["COMPLETED", "FAILED"].includes(call.status)) throw new HarnessError("resume_not_ready");
            }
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
              if (proposed.suspension.reason === "input" && checkpoint.pendingToolCallIds.length) {
                const requestId = proposed.suspension.requestId;
                const call = inputCall(previous.id, requestId);
                if (previous.input.scope.visibility !== "private" || !previous.definition.tools.includes(inputToolId)
                  || !call || call.status !== "PENDING" || checkpoint.execution?.stepId !== call.stepId) throw new HarnessError("invalid_input");
                requireEqual(checkpoint.pendingToolCallIds, [requestId]);
              }
            }
            if (previous.status === "SUSPENDED" && !checkpointAt(previous.id, previous.suspension.checkpointVersion)) {
              throw new HarnessError("resume_not_ready");
            }
            if (approvalContinuation || (previous.suspension?.reason === "approval" && proposed.status !== previous.status
              && findApproval.get(previous.id, previous.suspension.approvalId))) {
              const wait = previous.suspension;
              const approval = wait?.reason === "approval" && decode(Approval, findApproval.get(previous.id, wait.approvalId));
              const prior = checkpointAt(previous.id);
              if (!approval || approval.id !== approvalContinuation || !checkpoint || prior?.version !== wait.checkpointVersion
                || !prior.pendingToolCallIds.includes(approval.toolCallId)) throw new HarnessError("resume_not_ready");
              const changes = { ...prior, version: prior.version + 1, createdAt: checkpoint.createdAt, lastEventSeq: previous.lastEventSeq };
              if (waitResume) {
                if (!["approved", "denied"].includes(approval.status) || Date.parse(proposed.updatedAt) >= Date.parse(approval.expiresAt)
                  || !prior.execution || prior.execution.loop.requiresLiveProtocol) throw new HarnessError("resume_not_ready");
                requireEqual(checkpoint, { ...changes, phase: "executing-tools", execution: { ...prior.execution, resumedAt: proposed.updatedAt } });
              } else {
                if (abandoned[0].record.id !== approval.toolCallId || entities.step.record.id !== batch[1].stepId
                  || (event.type === "run.cancelled" ? approval.status !== "cancelled"
                    : event.payload.error.code !== "approval_expired" || Date.parse(proposed.updatedAt) < Date.parse(approval.expiresAt))) {
                  throw new HarnessError("invalid_input");
                }
                requireEqual(checkpoint, { ...changes, pendingToolCallIds: [] });
              }
            }
            if (inputContinuation || (previous.suspension?.reason === "input" && proposed.status !== previous.status
              && inputCall(previous.id, previous.suspension.requestId))) {
              const wait = previous.suspension;
              const prior = checkpointAt(previous.id);
              const call = inputContinuation && inputCall(previous.id, inputContinuation);
              if (wait?.reason !== "input" || wait.requestId !== inputContinuation || call?.status !== "PENDING" || !checkpoint
                || prior?.version !== wait.checkpointVersion || !prior.execution || prior.execution.loop.requiresLiveProtocol
                || !prior.pendingToolCallIds.includes(call.id)) throw new HarnessError("resume_not_ready");
              const changes = { ...prior, version: prior.version + 1, createdAt: checkpoint.createdAt, lastEventSeq: previous.lastEventSeq };
              if (waitResume) {
                const input = checkpoint.execution?.elicitation;
                if (input?.toolCallId !== call.id || !matchesElicitation(call.arguments, input.answers)) throw new HarnessError("invalid_input");
                requireEqual(checkpoint, { ...changes, phase: "executing-tools", execution: { ...prior.execution, elicitation: input, resumedAt: proposed.updatedAt } });
              } else {
                if (event.type !== "run.cancelled" || event.payload.cancelledBy !== previous.actorId || abandoned[0].record.id !== call.id
                  || entities.step.record.id !== call.stepId) throw new HarnessError("invalid_input");
                requireEqual(checkpoint, { ...changes, pendingToolCallIds: [] });
              }
            }
            const run = { ...proposed, lastEventSeq: previous.lastEventSeq + batch.length };
            const updated = updateRun.get(run.status, run.version, batch.length, run.updatedAt, JSON.stringify(run), run.id, expectedVersion);
            if (!updated) throw new HarnessError("conflict");
            if (entities.step) writeEntity("step", entities.step, entityEvent);
            if (entities.toolCall) writeEntity("toolCall", entities.toolCall, entityEvent);
            if (entities.toolPayload !== undefined) {
              const call = entities.toolCall?.record;
              const completed = checkpoint?.execution?.loop.tools.find(tool => tool.id === call?.id && tool.status === "completed");
              if (batch.length !== 1 || event.type !== "tool.completed" || !call?.resultRef || completed?.resultRef !== call.resultRef) {
                throw new HarnessError("invalid_input");
              }
              db.prepare("INSERT INTO agent_tool_payloads VALUES (?,?)").run(call.id, entities.toolPayload);
            }
            if (approvalRequest) requestApproval(run, approvalRequest, batch[0], checkpoint);
            if (approvalDecision) decideApproval(run, approvalDecision, event);
            for (const [index, tool] of abandoned.entries()) {
              writeEntity("toolCall", tool, batch[index + (entities.step && !waitEnding ? 2 : 1)]);
            }
            if (!abandonment && ((entityEvent.type.startsWith("step.") && !entities.step)
              || (entityEvent.type.startsWith("tool.") && !entities.toolCall))) throw new HarnessError("invalid_input");
            for (const item of batch) {
              if (item.stepId && !entityStatements.step.get.get(run.id, item.stepId)) throw new HarnessError("invalid_input");
              if ("toolCallId" in item.payload && !entityStatements.toolCall.get.get(run.id, item.payload.toolCallId)) throw new HarnessError("invalid_input");
            }
            if (event.type === "run.suspended" && proposed.suspension.toolCallId) {
              const wait = proposed.suspension;
              const effect = decode(ToolCall, entityStatements.toolCall.get.get(run.id, wait.toolCallId));
              if (wait.reason !== "external" || effect?.status !== "UNKNOWN"
                || (effect.externalJobId ?? effect.idempotencyKey) !== wait.jobId
                || !checkpoint.pendingToolCallIds.includes(wait.toolCallId)) throw new HarnessError("resume_not_ready");
            }
            if (previous.status === "SUSPENDED" && previous.suspension.reason === "external" && previous.suspension.toolCallId
              && proposed.status === "CANCELLED") {
              const effect = decode(ToolCall, entityStatements.toolCall.get.get(run.id, previous.suspension.toolCallId));
              if (externalContinuation !== effect?.id || !["COMPLETED", "FAILED"].includes(effect?.status)) throw new HarnessError("resume_not_ready");
            }
            if (previous.status === "SUSPENDED" && previous.suspension.reason === "external" && previous.suspension.toolCallId
              && proposed.status === "QUEUED") {
              const effect = decode(ToolCall, entityStatements.toolCall.get.get(run.id, previous.suspension.toolCallId));
              if (effect?.status !== "COMPLETED") throw new HarnessError("resume_not_ready");
            }
            for (const item of batch) append(item);
            if (event.type === "run.queued") {
              db.prepare("INSERT INTO agent_run_queue(run_id,queued_at) VALUES (?,?)").run(run.id, run.updatedAt);
            }
            if (continuation || externalContinuation && ["run.resumed", "run.failed", "run.cancelled"].includes(event.type)) {
              db.prepare(`UPDATE agent_run_queue SET lease_owner=NULL, lease_until=NULL, fencing_token=fencing_token+1,
                queued_at=? WHERE run_id=?`).run(run.updatedAt, run.id);
            }
            if (checkpoint) {
              const latest = checkpointAt(run.id);
              if (checkpoint.runId !== run.id || checkpoint.lastEventSeq !== previous.lastEventSeq
                || Date.parse(checkpoint.createdAt) > Date.parse(run.updatedAt)) throw new HarnessError("invalid_input");
              if (latest && checkpoint.version <= latest.version) throw new HarnessError("conflict");
              if (checkpoint.execution) {
                const progress = checkpoint.execution;
                const step = entityStatements.step.get.get(run.id, progress.stepId);
                const start = db.prepare(`SELECT 1 FROM agent_events WHERE run_id=? AND type='message.started'
                  AND json_extract(data,'$.payload.messageId')=?`).get(run.id, progress.messageId);
                if (!step || !start) throw new HarnessError("invalid_input");
                if (latest?.execution) {
                  const previousProgress = latest.execution;
                  requireEqual([progress.messageId, progress.stepId, progress.contextVersion],
                    [previousProgress.messageId, previousProgress.stepId, previousProgress.contextVersion]);
                  if (progress.calls < previousProgress.calls || progress.reservedTokens < previousProgress.reservedTokens
                    || progress.loop.modelIndex < previousProgress.loop.modelIndex) throw new HarnessError("invalid_input");
                  for (const tool of previousProgress.loop.tools.filter(tool => tool.status === "completed")) {
                    requireEqual(progress.loop.tools.find(item => item.id === tool.id), tool);
                  }
                }
              }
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
    toolCalls: {
      async get(query) { return safe(() => {
        const { runId, toolCallId } = parse(ToolCallQuery, query);
        const run = decode(Run, findRun.get(runId));
        if (!run) return null;
        authorizeRun(authorize, "read", run);
        return decode(ToolCall, entityStatements.toolCall.get.get(runId, toolCallId));
      }); },
      async unfinished(query) { return safe(() => {
        const { runId } = parse(RunQuery, query);
        const run = decode(Run, findRun.get(runId));
        if (!run) return [];
        authorizeRun(authorize, "read", run);
        return unfinishedCalls.all(runId).map(row => decode(ToolCall, row));
      }); },
    },
    approvals: {
      async get(query) { return safe(() => {
        const { runId, approvalId } = parse(ApprovalQuery, query);
        const run = decode(Run, findRun.get(runId));
        if (!run) return null;
        authorizeRun(authorize, "read", run);
        return decode(Approval, findApproval.get(runId, approvalId));
      }); },
      async forCall(query) { return safe(() => {
        const { runId, toolCallId } = parse(ToolCallQuery, query);
        const run = decode(Run, findRun.get(runId));
        if (!run) return null;
        authorizeRun(authorize, "read", run);
        return decode(Approval, findCallApproval.get(runId, toolCallId));
      }); },
      // The caller supplies the authenticated approver and the resource binding rechecked by its domain service.
      async decide(raw) {
        const { runId, approvalId, actorId, resource, paramsHash, decision } = parse(DecideApproval, raw);
        for (let index = 0; index < 8; index++) {
          const run = await repositories.runs.get({ runId });
          if (!run) throw new HarnessError("not_found");
          authorizeRun(authorize, "commit", run);
          if (decision === "expired" ? actorId !== null : run.input.scope.visibility !== "private" || actorId !== run.actorId) {
            throw new HarnessError("forbidden");
          }
          const previous = await repositories.approvals.get({ runId, approvalId });
          if (!previous) throw new HarnessError("not_found");
          if (previous.paramsHash !== paramsHash || !equal(previous.resource, resource)) throw new HarnessError("conflict");
          if (previous.status !== "pending") {
            if (previous.status === decision && previous.decidedBy === actorId) return { approval: previous, duplicate: true };
            throw new HarnessError("conflict");
          }
          const now = new Date().toISOString();
          const expired = Date.parse(now) >= Date.parse(previous.expiresAt);
          if (decision === "expired" && !expired) throw new HarnessError("invalid_transition");
          if (decision !== "expired" && decision !== "cancelled" && expired) throw new HarnessError("approval_expired");
          const call = await repositories.toolCalls.get({ runId, toolCallId: previous.toolCallId });
          if (!call) throw new HarnessError("resume_not_ready");
          const approval = parse(Approval, { ...previous, status: decision, decidedBy: actorId, decidedAt: now });
          const next = { ...run, version: run.version + 1, updatedAt: now };
          const event = { schemaVersion: 1, id: randomUUID(), runId, stepId: call.stepId, actorId: run.actorId,
            scope: run.input.scope, traceId: run.traceId, seq: run.lastEventSeq + 1, timestamp: now,
            type: decision === "expired" ? "approval.expired" : "approval.resolved", payload: { approvalId, toolCallId: call.id } };
          try {
            await repositories.runs.commit(next, run.version, event, undefined, { approval });
            return { approval, duplicate: false };
          } catch (error) { if (error.code !== "conflict" || index === 7) throw error; }
        }
      },
      async advance(query) {
        const { runId } = parse(RunQuery, query);
        for (let index = 0; index < 8; index++) {
          const run = await repositories.runs.get({ runId });
          if (run?.suspension?.reason !== "approval") return run;
          const wait = run.suspension;
          const approval = await repositories.approvals.get({ runId, approvalId: wait.approvalId });
          if (!approval) return run;
          const now = new Date().toISOString();
          const expired = Date.parse(now) >= Date.parse(approval.expiresAt);
          try {
            if (approval.status === "pending") {
              if (!expired) return run;
              await repositories.approvals.decide({ runId, approvalId: approval.id, actorId: null, decision: "expired",
                paramsHash: approval.paramsHash, resource: approval.resource });
              continue;
            }
            const saved = await repositories.checkpoints.get({ runId, version: wait.checkpointVersion });
            if (!saved?.execution) throw new HarnessError("resume_not_ready");
            const checkpoint = { ...saved, version: saved.version + 1, lastEventSeq: run.lastEventSeq, createdAt: now };
            const cancelled = approval.status === "cancelled";
            const finished = expired || cancelled;
            if (finished) return await endPause(run, saved, await repositories.toolCalls.get({ runId, toolCallId: approval.toolCallId }),
              cancelled ? "cancelled" : "approval_expired", approval.decidedBy, { approvalContinuation: approval.id }, now);
            const next = transitionRun(run, { type: "resume", checkpointVersion: saved.version, expectedVersion: run.version }, { now, checkpoint: saved,
              evidence: { reason: "approval", approvalId: approval.id, runId, suspensionId: wait.id,
                decision: approval.status, authorizedBy: approval.decidedBy, deliverDenial: true } });
            return await repositories.runs.commit(next, run.version, pauseEvents(run, now)("run.resumed", { status: next.status }),
              { ...checkpoint, phase: "executing-tools", execution: { ...saved.execution, resumedAt: now } }, { approvalContinuation: approval.id });
          } catch (error) { if (error.code !== "conflict" || index === 7) throw error; }
        }
      },
    },
    external: {
      async resolve({ runId, toolCallId, result, cancelled = false, payload }) {
        let run = await repositories.runs.get({ runId });
        if (run?.suspension?.reason !== "external" || run.suspension.toolCallId !== toolCallId) return run;
        let call = await repositories.toolCalls.get({ runId, toolCallId });
        if (!call || !["UNKNOWN", "COMPLETED", "FAILED"].includes(call.status)) throw new HarnessError("resume_not_ready");
        const saved = await repositories.checkpoints.get({ runId, version: run.suspension.checkpointVersion });
        if (!saved?.execution || saved.execution.loop.requiresLiveProtocol) throw new HarnessError("resume_not_ready");
        const event = (current, type, data, time) => ({ schemaVersion: 1, id: randomUUID(), runId,
          actorId: current.actorId, scope: current.input.scope, traceId: current.traceId,
          timestamp: time, seq: current.lastEventSeq + 1, type, payload: data,
          ...(type.startsWith("step.") && { stepId: data.stepId }) });
        result = parse(ToolResult, result);
        const success = result.status === "completed";
        if (["COMPLETED", "FAILED"].includes(call.status) && (success !== (call.status === "COMPLETED")
          || call.resultRef !== createHash("sha256").update(JSON.stringify(toolResultForModel(result).value)).digest("hex"))) throw new HarnessError("conflict");
        if (call.status === "UNKNOWN") {
          const time = new Date().toISOString(), outcome = success ? "COMPLETED" : "FAILED";
          const record = transitionToolCall(call, { type: "resolve", expectedVersion: call.version, outcome },
            { now: time, outcome: { entityId: call.id, runId, outcome, evidenceId: randomUUID() } });
          record.result = toolResultForStorage(result);
          record.resultRef = createHash("sha256").update(JSON.stringify(toolResultForModel(result).value)).digest("hex");
          run = await repositories.runs.commit({ ...run, version: run.version + 1, updatedAt: time }, run.version,
            event(run, success ? "tool.completed" : "tool.failed", { toolCallId, status: outcome }, time),
            { ...saved, version: (await repositories.checkpoints.get({ runId })).version + 1,
              lastEventSeq: run.lastEventSeq, createdAt: time, execution: { ...saved.execution, loop: { ...saved.execution.loop,
                tools: saved.execution.loop.tools.map(tool => tool.id === call.id ? { ...tool, status: "completed", resultRef: record.resultRef,
                  ...(!success && { errorCode: result.error.code }) } : tool) } } },
            { externalContinuation: toolCallId, toolCall: { record, expectedVersion: call.version },
              ...(success && payload && { toolPayload: payload(result.modelContent) }) });
          call = record;
        }
        if (!success || cancelled) {
          const step = decode(Step, entityStatements.step.get.get(runId, call.stepId));
          if (step?.status === "RUNNING") {
            const time = new Date().toISOString();
            const record = transitionStep(step, { type: cancelled ? "cancelled" : "fail", expectedVersion: step.version },
              { now: time, ...(cancelled && { cancellation: { entityId: step.id, runId, confirmationId: randomUUID() } }) });
            run = await repositories.runs.commit({ ...run, version: run.version + 1, updatedAt: time }, run.version,
              event(run, cancelled ? "step.cancelled" : "step.failed", { stepId: step.id }, time), undefined,
              { externalContinuation: toolCallId, step: { record, expectedVersion: step.version } });
          }
        }
        const time = new Date().toISOString(), latest = await repositories.checkpoints.get({ runId });
        const checkpoint = { ...latest, version: latest.version + 1, createdAt: time, lastEventSeq: run.lastEventSeq };
        const evidence = { reason: "external", runId, suspensionId: run.suspension.id, jobId: run.suspension.jobId,
          toolCallId, outcome: success ? "completed" : "failed" };
        const next = transitionRun(run, { type: cancelled ? "cancel" : "resume", expectedVersion: run.version,
          ...(!cancelled && { checkpointVersion: saved.version }) }, { now: time, checkpoint: saved, evidence });
        if (success && !cancelled) {
          checkpoint.phase = "executing-tools";
          checkpoint.execution = { ...saved.execution, resumedAt: time, loop: { ...saved.execution.loop,
            tools: saved.execution.loop.tools.map(tool => tool.id === call.id ? { ...tool, status: "completed", resultRef: call.resultRef } : tool) } };
        }
        return repositories.runs.commit(next, run.version,
          event(run, next.status === "QUEUED" ? "run.resumed" : next.status === "CANCELLED" ? "run.cancelled" : "run.failed",
            { status: next.status, ...(next.error && { error: next.error }) }, time), checkpoint, { externalContinuation: toolCallId });
      },
    },
    inputs: {
      async get(raw) { return safe(() => {
        const { runId, requestId, actorId } = parse(InputQuery, raw);
        const run = decode(Run, findRun.get(runId));
        if (!run || run.actorId !== actorId || run.input.scope.visibility !== "private") return null;
        authorizeRun(authorize, "read", run);
        const call = inputCall(runId, requestId);
        return call && { id: call.id, request: ElicitationRequest.parse(call.arguments), pending: run.suspension?.requestId === requestId };
      }); },
      async submit(raw) {
        const { runId, requestId, actorId, answers } = parse(SubmitInput, raw);
        for (let attempt = 0; attempt < 8; attempt++) {
          const run = await repositories.runs.get({ runId });
          if (!run || run.actorId !== actorId || run.input.scope.visibility !== "private") throw new HarnessError("not_found");
          authorizeRun(authorize, "commit", run);
          const saved = await repositories.checkpoints.get({ runId });
          const call = inputCall(runId, requestId);
          if (!call) throw new HarnessError("not_found");
          if (!matchesElicitation(call.arguments, answers)) throw new HarnessError("invalid_input");
          const response = { toolCallId: requestId, answers };
          if (saved?.execution?.elicitation) {
            if (equal(saved.execution.elicitation, response)) return { run, duplicate: true };
            throw new HarnessError("conflict");
          }
          const wait = run.suspension;
          if (wait?.reason !== "input" || wait.requestId !== requestId || !saved?.execution || call.status !== "PENDING") {
            throw new HarnessError("resume_not_ready");
          }
          const now = new Date().toISOString();
          const next = transitionRun(run, { type: "resume", expectedVersion: run.version, checkpointVersion: saved.version,
            input: { text: JSON.stringify(answers) } }, { now, checkpoint: saved,
            evidence: { reason: "input", runId, suspensionId: wait.id, requestId } });
          try {
            const resumed = await repositories.runs.commit(next, run.version, pauseEvents(run, now)("run.resumed", { status: next.status }),
              { ...saved, version: saved.version + 1, lastEventSeq: run.lastEventSeq, phase: "executing-tools", createdAt: now,
                execution: { ...saved.execution, resumedAt: now, elicitation: response } }, { inputContinuation: requestId });
            return { run: resumed, duplicate: false };
          } catch (error) { if (error.code !== "conflict" || attempt === 7) throw error; }
        }
      },
      async cancel(raw) {
        const { runId, requestId, actorId } = parse(InputQuery, raw);
        const run = await repositories.runs.get({ runId });
        if (!run || run.actorId !== actorId || run.input.scope.visibility !== "private") throw new HarnessError("not_found");
        if (run.suspension?.reason !== "input" || run.suspension.requestId !== requestId) throw new HarnessError("conflict");
        const saved = await repositories.checkpoints.get({ runId, version: run.suspension.checkpointVersion });
        if (!saved?.execution) throw new HarnessError("resume_not_ready");
        return endPause(run, saved, inputCall(runId, requestId), "cancelled", actorId, { inputContinuation: requestId }, new Date().toISOString());
      },
    },
  };
  return repositories;
}

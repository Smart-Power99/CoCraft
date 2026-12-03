import { createHash } from "node:crypto";
import { isDeepStrictEqual as equal } from "node:util";
import { Run, Message } from "../schemas/contracts.mjs";
import { HarnessError } from "../core/errors.mjs";
import { assertEntityStatusTransition, assertRunStatusTransition } from "../core/state-machine.mjs";
import { HarnessEvent } from "./contracts.mjs";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const steps = { "step.created": "PENDING", "step.started": "RUNNING", "step.completed": "COMPLETED", "step.failed": "FAILED",
  "step.denied": "DENIED", "step.cancelled": "CANCELLED", "step.unknown": "UNKNOWN" };
const tools = { "tool.requested": "PENDING", "tool.started": "RUNNING", "tool.receipt": "RUNNING", "tool.completed": "COMPLETED", "tool.failed": "FAILED",
  "tool.denied": "DENIED", "tool.cancelled": "CANCELLED", "tool.unknown": "UNKNOWN" };

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (value && typeof value === "object") return Object.fromEntries(Object.keys(value).sort().map(key => [key, canonical(value[key])]));
  return value;
}
function parseEvent(value) {
  const parsed = HarnessEvent.safeParse(value);
  if (!parsed.success) throw new HarnessError("invalid_input", { cause: parsed.error });
  return parsed.data;
}
function reject(code, state) { throw new HarnessError(code, { traceId: state.traceId }); }

/** Run is a trusted binding, not a seed of current/future execution results. Replay always starts at seq=0. */
export function createProjection(value) {
  const run = Run.parse(value);
  return { schemaVersion: 1, runId: run.id, actorId: run.actorId, scope: run.input.scope, traceId: run.traceId,
    rootRunId: run.rootRunId, parentRunId: run.parentRunId, afterSeq: 0, status: null, suspension: null, error: null,
    usage: { estimated: false }, messages: [], steps: {}, tools: {}, approvals: {}, artifacts: {}, checkpoint: null, cancelledBy: null,
    contextMessageCount: null, lastTimestamp: null, seen: {}, ids: {} };
}

/** Pure one-event projection. Gaps/conflicting duplicates fail without advancing the input state. */
export function reduceEvent(state, value) {
  const event = parseEvent(value);
  if (!equal([event.runId, event.actorId, event.scope, event.traceId], [state.runId, state.actorId, state.scope, state.traceId])) reject("forbidden", state);
  const digest = createHash("sha256").update(JSON.stringify(canonical(event))).digest("hex");
  if (event.seq <= state.afterSeq) {
    if (state.seen[event.seq]?.id === event.id && state.seen[event.seq]?.digest === digest) return state;
    reject("event_conflict", state);
  }
  if (state.ids[event.id] !== undefined) reject("event_conflict", state);
  if (event.seq !== state.afterSeq + 1) reject("event_gap", state);
  if (state.lastTimestamp && Date.parse(event.timestamp) < Date.parse(state.lastTimestamp)) reject("event_conflict", state);
  if (state.status === null && event.type !== "run.created") reject("invalid_transition", state);
  const next = structuredClone(state);
  const payload = event.payload;
  const entityKind = event.type.startsWith("step.") ? "steps" : event.type.startsWith("tool.") ? "tools" : null;
  const entityId = entityKind === "steps" ? payload.stepId : entityKind === "tools" ? payload.toolCallId : null;
  const entityStatus = steps[event.type] ?? tools[event.type];
  if (terminal.has(state.status) && (!entityKind || state[entityKind][entityId] !== "UNKNOWN" || !["COMPLETED", "FAILED"].includes(entityStatus))) {
    reject("invalid_transition", state);
  }
  if (event.type.startsWith("run.")) {
    if (event.type === "run.created") {
      if (state.status !== null || event.seq !== 1) reject("invalid_transition", state);
    } else {
      assertRunStatusTransition({ status: state.status, traceId: state.traceId, suspension: state.suspension }, { status: payload.status, error: payload.error, suspension: payload.suspension });
      if (event.type === "run.resumed" && state.status !== "SUSPENDED") reject("invalid_transition", state);
      if (event.type === "run.queued" && state.status !== "CREATED") reject("invalid_transition", state);
    }
    next.status = payload.status;
    if (payload.cancelledBy) next.cancelledBy = payload.cancelledBy;
    next.suspension = event.type === "run.suspended" ? payload.suspension : null;
    next.error = event.type === "run.failed" ? payload.error : null;
    if (event.type === "run.suspended") next.checkpoint = { version: payload.suspension.checkpointVersion, lastEventSeq: event.seq };
    if (terminal.has(next.status)) {
      for (const message of next.messages) {
        if (message.status !== "streaming") continue;
        if (next.status === "COMPLETED") reject("invalid_transition", state);
        message.status = next.status === "FAILED" ? "failed" : "stopped";
      }
    }
  } else if (entityKind) {
    const previous = state[entityKind][entityId];
    if (previous === undefined) {
      if (entityStatus !== "PENDING") reject("invalid_transition", state);
    } else if (event.type === "tool.receipt") {
      if (previous !== "RUNNING") reject("invalid_transition", state);
    } else assertEntityStatusTransition({ status: previous }, { status: entityStatus });
    next[entityKind][entityId] = entityStatus;
  } else if (event.type.startsWith("message.")) {
    const index = state.messages.findIndex(message => message.id === payload.messageId);
    if (event.type === "message.started") {
      if (index !== -1) reject("invalid_transition", state);
      next.messages.push({ id: payload.messageId, body: Message.parse({ text: "" }), reasoningSummary: "", status: "streaming" });
    } else {
      if (index === -1 || state.messages[index].status !== "streaming") reject("invalid_transition", state);
      if (event.type === "message.delta") {
        if (payload.field === "text") next.messages[index].body = Message.parse({ text: state.messages[index].body.text + payload.text });
        else next.messages[index].reasoningSummary += payload.text;
      } else {
        // Final messages are authoritative snapshots, not another appended text delta.
        next.messages[index].body = payload.message;
        next.messages[index].status = "done";
        const summaries = payload.message.parts.filter(part => part.type === "reasoning-summary");
        if (summaries.length) next.messages[index].reasoningSummary = summaries.map(part => part.text).join("\n");
      }
    }
  } else if (event.type === "usage.updated") next.usage = payload.usage;
  else if (event.type.startsWith("approval.")) {
    if (!state.tools[payload.toolCallId]) reject("event_conflict", state);
    const previous = state.approvals[payload.approvalId];
    if (event.type === "approval.requested" ? previous !== undefined : previous?.status !== "pending" || previous.toolCallId !== payload.toolCallId) reject("invalid_transition", state);
    next.approvals[payload.approvalId] = { toolCallId: payload.toolCallId,
      status: event.type === "approval.requested" ? "pending" : event.type === "approval.resolved" ? "resolved" : "expired" };
  } else if (event.type.startsWith("artifact.")) next.artifacts[payload.artifactId] = payload.versionId;
  else if (event.type.startsWith("context.")) next.contextMessageCount = payload.messageCount;
  else if (event.type === "checkpoint.saved") {
    if (payload.lastEventSeq !== event.seq || (state.checkpoint && payload.version <= state.checkpoint.version)) reject("event_conflict", state);
    next.checkpoint = payload;
  }
  next.afterSeq = event.seq;
  next.lastTimestamp = event.timestamp;
  next.seen[event.seq] = { id: event.id, digest };
  next.ids[event.id] = event.seq;
  return next;
}

/** Ordered ingestion rejects gaps; complete batches can normalize arrival order before reduction. */
export function replayEvents(state, values) {
  const events = values.map(parseEvent).sort((a, b) => a.seq - b.seq);
  return events.reduce(reduceEvent, state);
}

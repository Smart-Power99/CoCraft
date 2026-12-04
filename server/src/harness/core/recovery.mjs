import { HarnessError } from "./errors.mjs";
import { HarnessEvent } from "../events/contracts.mjs";
import { Checkpoint, HarnessErrorData, Id } from "../schemas/contracts.mjs";
import { transitionRun, transitionStep, transitionToolCall } from "./state-machine.mjs";
import { failedToolResult, toolResultForStorage } from "../tools/results.mjs";

/**
 * The persisted stage determines which operation can safely follow.
 * A request already handed to the model gateway is never automatically reissued.
 * @param {import('../schemas/contracts.mjs').CheckpointValue | null | undefined} checkpoint
 */
export function recoveryAction(checkpoint) {
  if (!checkpoint?.execution) return null;
  const { phase, execution } = checkpoint;
  if (phase === "after-model" && execution.completion) return "finalize";
  if (execution.loop.requiresLiveProtocol) return null;
  if (phase === "after-model" || phase === "executing-tools") return "tools";
  if (phase === "before-model" || phase === "after-tools") return "model";
  return null;
}

/** @param {import('../schemas/contracts.mjs').CheckpointValue} checkpoint */
export function requireRecovery(checkpoint) {
  const action = recoveryAction(checkpoint);
  if (!action) throw new HarnessError("resume_not_ready");
  return action;
}

const recoveryPhases = new Set(["before-model", "after-model", "executing-tools", "after-tools", "streaming"]);

function eventFor(run, seq, type, payload, stepId) {
  return HarnessEvent.parse({ schemaVersion: 1, id: crypto.randomUUID(), runId: run.id,
    actorId: run.actorId, scope: run.input.scope, traceId: run.traceId, seq,
    timestamp: run.updatedAt, type, payload, ...(stepId && { stepId }) });
}
function interruptedAttempt(run, checkpoint, attempt, disposition) {
  const phase = recoveryPhases.has(checkpoint?.phase) ? checkpoint.phase : "unknown";
  return eventFor(run, run.lastEventSeq + 1, "attempt.interrupted", { attempt, phase, disposition,
    ...(checkpoint?.execution && { modelIndex: checkpoint.execution.loop.modelIndex }) });
}

/** Record the previous attempt as interrupted without reissuing the current model step. */
export async function recordRecoveredAttempt(runs, run, checkpoint, attempt) {
  const next = { ...run, version: run.version + 1, updatedAt: new Date().toISOString() };
  const saved = { ...checkpoint, version: checkpoint.version + 1, createdAt: next.updatedAt };
  const committed = await runs.commit(next, run.version, interruptedAttempt(next, checkpoint, attempt, "resume"), saved);
  return { ...saved, lastEventSeq: committed.lastEventSeq };
}

/** The caller owns a settlement lease, or has verified this is a legacy Run with no queue row.
 * These transitions never invoke a tool or make a model request. */
export async function settleInterrupted(runs, { run, checkpoint, step, effect, activeTools = [], attempt, error = "interrupted" }) {
  const now = new Date().toISOString();
  let next, snapshot, outcome;
  /** @type {import('zod').infer<typeof import('../persistence/contracts.mjs').CommitEntities> | undefined} */
  let mutation;
  let seq = run.lastEventSeq + 1;
  if (effect) {
    const jobId = effect.externalJobId ?? effect.idempotencyKey;
    if (!jobId || !["RUNNING", "UNKNOWN"].includes(effect.status) || effect.runId !== run.id) throw new HarnessError("invalid_input");
    snapshot = Checkpoint.parse({ schemaVersion: 1, runId: run.id, version: (checkpoint?.version ?? 0) + 1,
      lastEventSeq: run.lastEventSeq, phase: "suspended", messages: checkpoint?.messages ?? [],
      pendingToolCallIds: [...new Set([effect.id, ...(checkpoint?.pendingToolCallIds ?? [])])],
      ...(checkpoint?.execution && !checkpoint.execution.completion && { execution: checkpoint.execution }), createdAt: now });
    const suspension = { id: crypto.randomUUID(), reason: /** @type {const} */ ("external"), checkpointVersion: snapshot.version,
      jobId, toolCallId: effect.id };
    next = transitionRun(run, { type: "suspend", expectedVersion: run.version, suspension }, { now, checkpoint: snapshot });
    outcome = { type: "run.suspended", payload: { status: next.status, suspension } };
    if (effect.status === "RUNNING") {
      const record = transitionToolCall(effect, { type: "unknown", expectedVersion: effect.version }, { now });
      record.result = toolResultForStorage(failedToolResult("unknown", new HarnessError("tool_result_unknown")));
      mutation = { toolCall: { record, expectedVersion: effect.version } };
    }
  } else {
    const code = run.status === "CANCELLING" ? "cancellation_failed" : HarnessErrorData.shape.code.exclude(["cancelled"]).parse(error);
    next = transitionRun(run, { type: "fail", expectedVersion: run.version, code }, { now });
    outcome = { type: "run.failed", payload: { status: next.status, error: next.error } };
    if (checkpoint) snapshot = { ...checkpoint, version: checkpoint.version + 1, lastEventSeq: run.lastEventSeq, createdAt: now };
    if (["PENDING", "RUNNING"].includes(step?.status)) {
      const record = transitionStep(step, { type: step.status === "RUNNING" ? "unknown" : "cancel", expectedVersion: step.version }, { now });
      mutation = { step: { record, expectedVersion: step.version } };
    }
    if (activeTools.length) mutation = { ...mutation, abandonedTools: activeTools.map(tool => {
      const record = transitionToolCall(tool, { type: tool.status === "RUNNING" ? "unknown" : "cancel", expectedVersion: tool.version }, { now });
      const status = record.status === "UNKNOWN" ? "unknown" : "cancelled";
      record.result = toolResultForStorage(failedToolResult(status, new HarnessError(code)));
      return { record, expectedVersion: tool.version };
    }) };
  }
  const events = [interruptedAttempt(next, checkpoint, attempt, effect ? "verify-effect" : "fail")];
  if (mutation?.toolCall) events.push(eventFor(next, ++seq, "tool.unknown", { toolCallId: effect.id, status: "UNKNOWN" }, effect.stepId));
  if (mutation?.step) events.push(eventFor(next, ++seq, step.status === "RUNNING" ? "step.unknown" : "step.cancelled", { stepId: step.id }, step.id));
  for (const { record } of mutation?.abandonedTools ?? []) {
    events.push(eventFor(next, ++seq, record.status === "UNKNOWN" ? "tool.unknown" : "tool.cancelled",
      { toolCallId: record.id, status: record.status }, record.stepId));
  }
  events.push(eventFor(next, ++seq, outcome.type, outcome.payload));
  return runs.commit(next, run.version, events, snapshot, mutation);
}

/** Stable reservation for a trusted side-effect adapter before its first invocation. */
export function externalEffectKey(runId, toolCallId) {
  return `effect:${Id.parse(runId)}:${Id.parse(toolCallId)}`;
}

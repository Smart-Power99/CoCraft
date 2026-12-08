import { HarnessErrorData, Run, Step, ToolCall } from "../schemas/contracts.mjs";
import { EntityCommand, EntityTransitionContext, RunCommand, RunTransitionContext } from "../schemas/transitions.mjs";
import { HarnessError } from "./errors.mjs";

const runTransitions = {
  CREATED: { queue: "QUEUED", fail: "FAILED", cancel: "CANCELLED" },
  QUEUED: { start: "RUNNING", fail: "FAILED", cancel: "CANCELLED" },
  RUNNING: { suspend: "SUSPENDED", cancel: "CANCELLING", complete: "COMPLETED", fail: "FAILED" },
  SUSPENDED: { resume: "QUEUED", fail: "FAILED", cancel: "CANCELLED" },
  CANCELLING: { cancelled: "CANCELLED", fail: "FAILED", suspend: "SUSPENDED" },
  COMPLETED: {}, FAILED: {}, CANCELLED: {},
};

// Step and ToolCall have separate schemas and records; neither finishes its parent implicitly.
const entityTransitions = {
  PENDING: { start: "RUNNING", deny: "DENIED", cancel: "CANCELLED" },
  RUNNING: { complete: "COMPLETED", fail: "FAILED", cancelled: "CANCELLED", unknown: "UNKNOWN" },
  UNKNOWN: { resolve: null },
  COMPLETED: {}, FAILED: {}, DENIED: {}, CANCELLED: {},
};

// Storage reuses the same graph; evidence/authorization still belongs to command handling.
export function assertRunStatusTransition(current, next) {
  if (!Object.values(runTransitions[current.status]).includes(next.status)
    || (current.status === "CANCELLING" && next.status === "FAILED" && next.error?.code !== "cancellation_failed")
    || (current.status === "CANCELLING" && next.status === "SUSPENDED" && next.suspension?.reason !== "external")
    || (current.status === "SUSPENDED" && current.suspension?.toolCallId && current.suspension.reason !== "external" && next.status === "CANCELLED")) {
    throw new HarnessError("invalid_transition", { traceId: current.traceId });
  }
}

export function assertEntityStatusTransition(current, next) {
  const allowed = current.status === "UNKNOWN" ? ["COMPLETED", "FAILED"] : Object.values(entityTransitions[current.status]);
  if (!allowed.includes(next.status)) throw new HarnessError("invalid_transition");
}

function parse(schema, value, traceId) {
  const result = schema.safeParse(value);
  if (!result.success) throw new HarnessError("invalid_input", { traceId, cause: result.error });
  return result.data;
}

function checkVersion(record, command, now, traceId) {
  if (record.version !== command.expectedVersion) throw new HarnessError("conflict", { traceId });
  if (Date.parse(now) < Date.parse(record.updatedAt)) throw new HarnessError("invalid_input", { traceId });
}

function checkpointFor(run, suspension, context) {
  const checkpoint = context.checkpoint;
  if (!checkpoint || checkpoint.runId !== run.id || checkpoint.version !== suspension.checkpointVersion
    || checkpoint.phase !== "suspended" || checkpoint.lastEventSeq > run.lastEventSeq
    || Date.parse(checkpoint.createdAt) > Date.parse(context.now)) {
    throw new HarnessError("resume_not_ready", { traceId: run.traceId });
  }
}

function resumeFailure(run, command, context) {
  const wait = run.suspension;
  if (command.checkpointVersion !== wait.checkpointVersion) throw new HarnessError("conflict", { traceId: run.traceId });
  checkpointFor(run, wait, context);
  if (wait.reason === "approval" && Date.parse(wait.expiresAt) <= Date.parse(context.now)) return "approval_expired";
  if (wait.reason === "retry") {
    if (Date.parse(context.now) < Date.parse(wait.retryAt)) throw new HarnessError("resume_not_ready", { traceId: run.traceId });
    return null;
  }
  const proof = context.evidence;
  if (!proof && wait.reason === "budget") return "budget_exceeded";
  if (!proof || proof.runId !== run.id || proof.suspensionId !== wait.id || proof.reason !== wait.reason) {
    throw new HarnessError("resume_not_ready", { traceId: run.traceId });
  }
  switch (proof.reason) {
    case "approval":
      if (proof.approvalId !== wait.approvalId) throw new HarnessError("resume_not_ready", { traceId: run.traceId });
      return proof.decision === "denied" && !proof.deliverDenial ? "approval_denied" : null;
    case "input":
      if (proof.requestId !== wait.requestId || !command.input) throw new HarnessError("resume_not_ready", { traceId: run.traceId });
      return null;
    case "external":
      if (proof.jobId !== wait.jobId || (wait.toolCallId && proof.toolCallId !== wait.toolCallId)) throw new HarnessError("resume_not_ready", { traceId: run.traceId });
      return proof.outcome === "failed" ? "external_failed" : null;
    case "budget":
      if (proof.budgetId !== wait.budgetId) throw new HarnessError("resume_not_ready", { traceId: run.traceId });
      return proof.budgetRevision > wait.budgetRevision && proof.availableUnits >= wait.requiredUnits ? null : "budget_exceeded";
  }
}

/**
 * Pure candidate transition against the LATEST snapshot, with an explicit clock.
 * The repository MUST still CAS expectedVersion atomically when committing this candidate.
 * Context contains trusted, already-authorized records, never client approval/budget assertions.
 * @param {import('../schemas/contracts.mjs').RunValue} current
 * @param {import('../schemas/transitions.mjs').RunCommandValue} command
 * @param {import('../schemas/transitions.mjs').RunTransitionContextValue} context
 * @returns {import('../schemas/contracts.mjs').RunValue}
 */
export function transitionRun(current, command, context) {
  const run = parse(Run, current);
  command = parse(RunCommand, command, run.traceId);
  context = parse(RunTransitionContext, context, run.traceId);
  checkVersion(run, command, context.now, run.traceId);
  if (command.type === "cancel" && run.suspension?.reason === "external" && run.suspension.toolCallId) {
    const proof = context.evidence;
    if (proof?.reason !== "external" || proof.runId !== run.id
      || proof.suspensionId !== run.suspension.id || proof.jobId !== run.suspension.jobId
      || proof.toolCallId !== run.suspension.toolCallId) throw new HarnessError("resume_not_ready");
  }
  let status = runTransitions[run.status][command.type];
  if (!status) throw new HarnessError("invalid_transition", { traceId: run.traceId });
  let failure = command.type === "fail" ? command.code : null;
  if (run.status === "CANCELLING" && failure !== null && failure !== "cancellation_failed") {
    throw new HarnessError("invalid_transition", { traceId: run.traceId });
  }
  let suspension = null;
  if (command.type === "suspend") {
    suspension = command.suspension;
    if (run.status === "CANCELLING" && suspension.reason !== "external") throw new HarnessError("invalid_transition");
    checkpointFor(run, suspension, context);
    if (suspension.reason === "approval" && Date.parse(suspension.expiresAt) <= Date.parse(context.now)) {
      throw new HarnessError("invalid_input", { traceId: run.traceId });
    }
  }
  if (command.type === "resume") {
    failure = resumeFailure(run, command, context);
    if (failure) status = "FAILED";
  }
  const error = failure ? HarnessErrorData.parse({ ...new HarnessError(failure, { traceId: run.traceId }).toJSON(), traceId: run.traceId }) : null;
  return parse(Run, { ...run, status, suspension, error, version: run.version + 1, updatedAt: context.now }, run.traceId);
}

function transitionEntity(schema, current, rawCommand, rawContext) {
  const record = parse(schema, current);
  const command = parse(EntityCommand, rawCommand);
  const context = parse(EntityTransitionContext, rawContext);
  checkVersion(record, command, context.now);
  const transitions = entityTransitions[record.status];
  if (!Object.hasOwn(transitions, command.type)) throw new HarnessError("invalid_transition");
  const status = command.type === "resolve" ? command.outcome : transitions[command.type];
  if (command.type === "cancelled") {
    const proof = context.cancellation;
    if (!proof || proof.entityId !== record.id || proof.runId !== record.runId) throw new HarnessError("resume_not_ready");
  }
  if (command.type === "resolve") {
    const proof = context.outcome;
    if (!proof || proof.entityId !== record.id || proof.runId !== record.runId || proof.outcome !== status) {
      throw new HarnessError("resume_not_ready");
    }
  }
  const next = { ...record, status, version: record.version + 1, updatedAt: context.now };
  if (command.type === "resolve") delete next.result;
  return parse(schema, next);
}

/** @param {import('../schemas/contracts.mjs').StepValue} current
 * @param {import('../schemas/transitions.mjs').EntityCommandValue} command
 * @param {import('../schemas/transitions.mjs').EntityTransitionContextValue} context
 * @returns {import('../schemas/contracts.mjs').StepValue} */
export const transitionStep = (current, command, context) => transitionEntity(Step, current, command, context);

/** @param {import('../schemas/contracts.mjs').ToolCallValue} current
 * @param {import('../schemas/transitions.mjs').EntityCommandValue} command
 * @param {import('../schemas/transitions.mjs').EntityTransitionContextValue} context
 * @returns {import('../schemas/contracts.mjs').ToolCallValue} */
export const transitionToolCall = (current, command, context) => transitionEntity(ToolCall, current, command, context);

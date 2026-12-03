import { z } from "zod";
import { Counter, HarnessErrorData, Id, Message, RunStatus, Scope, Suspension, Timestamp, ToolCallStatus, Usage } from "../schemas/contracts.mjs";

const envelope = z.strictObject({
  schemaVersion: z.literal(1), id: Id, runId: Id, actorId: Id,
  scope: Scope, seq: z.int().min(1), timestamp: Timestamp, traceId: Id,
  stepId: Id.optional(),
});

const runStatuses = {
  "run.created": "CREATED", "run.queued": "QUEUED", "run.started": "RUNNING",
  "run.suspended": "SUSPENDED", "run.resumed": "QUEUED", "run.cancelling": "CANCELLING",
  "run.completed": "COMPLETED", "run.failed": "FAILED", "run.cancelled": "CANCELLED",
};
const toolStatuses = {
  "tool.requested": "PENDING", "tool.started": "RUNNING", "tool.receipt": "RUNNING", "tool.completed": "COMPLETED",
  "tool.failed": "FAILED", "tool.denied": "DENIED", "tool.cancelled": "CANCELLED", "tool.unknown": "UNKNOWN",
};

export const HarnessEvent = z.discriminatedUnion("type", [
  envelope.extend({
    type: z.enum(["run.created", "run.queued", "run.started", "run.resumed", "run.cancelling", "run.completed", "run.cancelled"]),
    payload: z.strictObject({ status: RunStatus, cancelledBy: Id.optional() }),
  }),
  envelope.extend({ type: z.literal("run.suspended"), payload: z.strictObject({ status: z.literal("SUSPENDED"), suspension: Suspension }) }),
  envelope.extend({ type: z.literal("run.failed"), payload: z.strictObject({ status: z.literal("FAILED"), error: HarnessErrorData }) }),
  envelope.extend({
    type: z.enum(["step.created", "step.started", "step.completed", "step.failed", "step.denied", "step.cancelled", "step.unknown"]),
    payload: z.strictObject({ stepId: Id }),
  }),
  envelope.extend({ type: z.literal("message.started"), payload: z.strictObject({ messageId: Id }) }),
  envelope.extend({
    type: z.literal("message.delta"),
    payload: z.strictObject({ messageId: Id, field: z.enum(["text", "reasoning-summary"]), text: z.string().min(1).max(100_000) }),
  }),
  envelope.extend({ type: z.literal("message.completed"), payload: z.strictObject({ messageId: Id, message: Message }) }),
  envelope.extend({
    type: z.enum(["tool.requested", "tool.started", "tool.receipt", "tool.completed", "tool.failed", "tool.denied", "tool.cancelled", "tool.unknown"]),
    payload: z.strictObject({ toolCallId: Id, status: ToolCallStatus }),
  }),
  envelope.extend({
    type: z.enum(["approval.requested", "approval.resolved", "approval.expired"]),
    payload: z.strictObject({ approvalId: Id, toolCallId: Id }),
  }),
  envelope.extend({ type: z.enum(["context.built", "context.compacted"]), payload: z.strictObject({ messageCount: Counter }) }),
  envelope.extend({ type: z.enum(["artifact.created", "artifact.updated"]), payload: z.strictObject({ artifactId: Id, versionId: Id }) }),
  envelope.extend({ type: z.literal("attempt.interrupted"), payload: z.strictObject({
    attempt: Counter, phase: z.enum(["before-model", "after-model", "executing-tools", "after-tools", "streaming", "unknown"]),
    modelIndex: Counter.optional(), disposition: z.enum(["resume", "fail", "verify-effect"]),
  }) }),
  envelope.extend({ type: z.literal("checkpoint.saved"), payload: z.strictObject({ version: Counter, lastEventSeq: Counter }) }),
  envelope.extend({ type: z.literal("usage.updated"), payload: z.strictObject({ usage: Usage }) }),
]).superRefine((event, ctx) => {
  if ("cancelledBy" in event.payload && !["run.cancelling", "run.cancelled"].includes(event.type)) {
    ctx.addIssue({ code: "custom", path: ["payload", "cancelledBy"], message: "取消主体仅用于取消事件" });
  }
  const expected = runStatuses[event.type] ?? toolStatuses[event.type];
  if (expected && "status" in event.payload && event.payload.status !== expected) {
    ctx.addIssue({ code: "custom", path: ["payload", "status"], message: "事件名称与状态不一致" });
  }
  if (event.type.startsWith("step.") && "stepId" in event.payload && event.stepId !== event.payload.stepId) {
    ctx.addIssue({ code: "custom", path: ["stepId"], message: "步骤归属不一致" });
  }
  if (event.type === "run.failed" && event.payload.error.traceId !== event.traceId) {
    ctx.addIssue({ code: "custom", path: ["traceId"], message: "错误归属不一致" });
  }
});

/** @typedef {z.infer<typeof HarnessEvent>} HarnessEventValue */

import { z } from "zod";
import { Checkpoint, Counter, HarnessErrorData, Id, Suspension, Timestamp, UserMessage } from "./contracts.mjs";

const command = z.strictObject({ expectedVersion: Counter });
export const RunCommand = z.discriminatedUnion("type", [
  command.extend({ type: z.literal("queue") }),
  command.extend({ type: z.literal("start") }),
  command.extend({ type: z.literal("complete") }),
  command.extend({ type: z.literal("cancel") }),
  command.extend({ type: z.literal("cancelled") }),
  command.extend({ type: z.literal("fail"), code: HarnessErrorData.shape.code.exclude(["cancelled"]) }),
  command.extend({ type: z.literal("suspend"), suspension: Suspension }),
  command.extend({ type: z.literal("resume"), checkpointVersion: Counter, input: UserMessage.optional() }),
]);

const evidence = z.strictObject({ runId: Id, suspensionId: Id });
export const ResumeEvidence = z.discriminatedUnion("reason", [
  evidence.extend({ reason: z.literal("approval"), approvalId: Id, decision: z.enum(["approved", "denied"]), authorizedBy: Id,
    deliverDenial: z.literal(true).optional() }),
  evidence.extend({ reason: z.literal("input"), requestId: Id }),
  evidence.extend({ reason: z.literal("external"), jobId: z.string().min(1).max(180), toolCallId: Id.optional(), outcome: z.enum(["completed", "failed"]) }),
  evidence.extend({ reason: z.literal("budget"), budgetId: Id, budgetRevision: Counter, availableUnits: z.number().nonnegative(), authorizedBy: Id }),
]);

export const RunTransitionContext = z.strictObject({
  now: Timestamp, checkpoint: Checkpoint.optional(), evidence: ResumeEvidence.optional(),
});

export const EntityCommand = z.discriminatedUnion("type", [
  command.extend({ type: z.literal("start") }),
  command.extend({ type: z.literal("complete") }),
  command.extend({ type: z.literal("fail") }),
  command.extend({ type: z.literal("deny") }),
  command.extend({ type: z.literal("cancel") }),
  command.extend({ type: z.literal("cancelled") }),
  command.extend({ type: z.literal("unknown") }),
  command.extend({ type: z.literal("resolve"), outcome: z.enum(["COMPLETED", "FAILED"]) }),
]);

export const EntityTransitionContext = z.strictObject({
  now: Timestamp,
  cancellation: z.strictObject({ entityId: Id, runId: Id, confirmationId: Id }).optional(),
  outcome: z.strictObject({ entityId: Id, runId: Id, outcome: z.enum(["COMPLETED", "FAILED"]), evidenceId: Id }).optional(),
});

/** @typedef {z.infer<typeof RunCommand>} RunCommandValue */
/** @typedef {z.infer<typeof RunTransitionContext>} RunTransitionContextValue */
/** @typedef {z.infer<typeof EntityCommand>} EntityCommandValue */
/** @typedef {z.infer<typeof EntityTransitionContext>} EntityTransitionContextValue */

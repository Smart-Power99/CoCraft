import { z } from "zod";
import { Id, ModelConfiguration, Usage } from "../schemas/contracts.mjs";

// The model boundary accepts model input, not UI approvals or persisted credentials.
const modelPart = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(100_000) }),
  z.strictObject({ type: z.literal("image"), fileId: Id }),
]);
export const ModelRequest = z.strictObject({
  runId: Id, stepId: Id, model: ModelConfiguration,
  messages: z.array(z.strictObject({ role: z.enum(["system", "user", "assistant"]), parts: z.array(modelPart).min(1).max(256) })).min(1).max(256),
});
export const ModelChunk = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text-delta"), text: z.string().min(1) }),
  z.strictObject({ type: z.literal("reasoning-summary"), text: z.string().min(1), visibility: z.literal("public") }),
  z.strictObject({ type: z.literal("usage"), usage: Usage }),
  z.strictObject({ type: z.literal("finish"), reason: z.enum(["stop", "length", "content-filter"]) }),
]);

/**
 * Ephemeral connection supplied by a trusted resolver AFTER authorization.
 * Never persist this object in AgentDefinition, Run, events, or checkpoints.
 * @typedef {{baseURL: string, apiKey: string, fetch?: typeof globalThis.fetch}} ModelConnection
 */
/**
 * One model invocation, no internal retries or tool loop. Abort is mandatory to honor.
 * Failure rejects/throws HarnessError; a failed request must not emit a successful finish.
 * Current port covers text/vision only. Tool/image executors are explicitly deferred.
 * @typedef {object} ModelExecutor
 * @property {(request: z.infer<typeof ModelRequest>, options: {connection: ModelConnection, signal: AbortSignal}) => AsyncIterable<z.infer<typeof ModelChunk>>} execute
 */

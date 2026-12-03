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
  tools: z.array(z.strictObject({
    name: z.string().regex(/^[a-zA-Z0-9_-]{1,64}$/),
    description: z.string().max(4000),
    inputSchema: z.record(z.string(), z.json()),
  })).max(256).optional(),
}).superRefine((request, ctx) => {
  if (new Set(request.tools?.map(tool => tool.name)).size !== (request.tools?.length ?? 0)) {
    ctx.addIssue({ code: "custom", path: ["tools"], message: "工具名称不能重复" });
  }
  for (const [index, message] of request.messages.entries()) {
    if (message.role !== "user" && message.parts.some(part => part.type === "image")) {
      ctx.addIssue({ code: "custom", path: ["messages", index], message: "图片仅可作为用户输入" });
    }
  }
});
export const ModelChunk = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text-delta"), text: z.string().min(1) }),
  z.strictObject({ type: z.literal("reasoning-summary"), text: z.string().min(1), visibility: z.literal("public") }),
  z.strictObject({ type: z.literal("tool-call"), toolCallId: z.string().min(1).max(256),
    toolName: z.string().min(1).max(64), input: z.json(), visibility: z.literal("private") }),
  z.strictObject({ type: z.literal("usage"), usage: Usage }),
  z.strictObject({ type: z.literal("finish"), reason: z.enum(["stop", "length", "content-filter", "tool-calls"]) }),
]);

/**
 * Ephemeral connection supplied by a trusted resolver AFTER authorization.
 * Never persist this object in AgentDefinition, Run, events, or checkpoints.
 * @typedef {{baseURL: string, apiKey: string, fetch?: typeof globalThis.fetch, api?: "openai-chat" | "openai-compatible"}} ModelConnection
 */
/**
 * One model invocation, no internal retries or tool loop. Abort is mandatory to honor.
 * Failure rejects/throws HarnessError; a failed request must not emit a successful finish.
 * Tool requests are untrusted private input, never approval or execution authority.
 * JSON schemas describe tools to the model; the future ToolRegistry must validate arguments before execution.
 * Protocol messages/callbacks are trusted server-only capabilities, never HTTP DTOs, events or checkpoints.
 * Their raw reasoning/provider options must retain original order for a subsequent model request.
 * readImage must authorize the file against this run and return bounded bytes; no model-supplied URL fetch.
 * summarizeReasoning must explicitly produce an approved public summary; absent means no public reasoning.
 * @typedef {object} ModelExecutionOptions
 * @property {ModelConnection} connection
 * @property {AbortSignal} signal
 * @property {number} [timeoutMs]
 * @property {number} [modelTimeoutMs]
 * @property {number} [maxSteps]
 * @property {number} [maxOutputChars]
 * @property {(stepNumber: number) => Promise<{maxOutputTokens: number}>} [beforeModel]
 * @property {() => void} [onOutput] Trusted quota activity notification; receives no raw content.
 * @property {(fileId: string, context: {runId: string, stepId: string, signal: AbortSignal}) => Promise<{bytes: Uint8Array, mediaType: string}>} [readImage]
 * @property {import('ai').ModelMessage[]} [protocolMessages]
 * @property {(messages: import('ai').ModelMessage[]) => void | Promise<void>} [onProtocol]
 * @property {(reasoning: string, context: {runId: string, stepId: string, signal: AbortSignal}) => string | undefined | Promise<string | undefined>} [summarizeReasoning]
 */
/**
 * One invocation; the caller owns any tool execution and later steps.
 * @typedef {object} ModelExecutor
 * @property {(request: z.infer<typeof ModelRequest>, options: ModelExecutionOptions) => AsyncIterable<z.infer<typeof ModelChunk>>} execute
 */

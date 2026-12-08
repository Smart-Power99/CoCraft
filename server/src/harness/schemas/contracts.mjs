import { z } from "zod";
import { reasoningEffort } from "../../shared/model-options.mjs";
import { ElicitationResponse } from "./elicitation.mjs";
import { ModelProfile } from "../models/profile.mjs";

export const Id = z.uuid();
export const Counter = z.int().min(0);
export const Timestamp = z.iso.datetime();
const name = z.string().trim().min(1).max(180);
export const ModelToolName = z.string().regex(/^[A-Za-z0-9_-]{1,64}$/);

export const RunStatus = z.enum([
  "CREATED", "QUEUED", "RUNNING", "SUSPENDED", "CANCELLING", "COMPLETED", "FAILED", "CANCELLED",
]);

const wait = z.strictObject({ id: Id, checkpointVersion: Counter });
export const Suspension = z.discriminatedUnion("reason", [
  wait.extend({ reason: z.literal("approval"), approvalId: Id, expiresAt: Timestamp }),
  wait.extend({ reason: z.literal("input"), requestId: Id }),
  wait.extend({ reason: z.literal("external"), jobId: z.string().min(1).max(180), toolCallId: Id.optional() }),
  wait.extend({ reason: z.literal("retry"), retryAt: Timestamp }),
  wait.extend({ reason: z.literal("budget"), budgetId: Id, budgetRevision: Counter, requiredUnits: z.number().positive() }),
]);

export const StepStatus = z.enum(["PENDING", "RUNNING", "COMPLETED", "FAILED", "DENIED", "CANCELLED", "UNKNOWN"]);
export const ToolCallStatus = z.enum(["PENDING", "RUNNING", "COMPLETED", "FAILED", "DENIED", "CANCELLED", "UNKNOWN"]);

export const ModelConfiguration = z.strictObject({
  connectionId: name,
  modelId: name,
  temperature: z.number().min(0).max(2).optional(),
  maxOutputTokens: z.int().min(1).optional(),
  reasoningEffort: reasoningEffort.optional(),
  profile: ModelProfile.optional(),
});

export const AgentDefinition = z.strictObject({
  id: name,
  version: z.int().min(1),
  kind: z.enum(["chat", "room", "workspace", "image", "creation"]),
  systemPrompt: z.string().max(100_000),
  model: ModelConfiguration,
  tools: z.array(name).max(256),
  skills: z.array(name).max(256),
  skillRevisions: z.record(name, z.string().regex(/^[0-9a-f]{64}$/)).optional(),
  configRevision: Id.optional(),
});

export const MessagePart = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string().min(1).max(100_000) }),
  z.strictObject({ type: z.literal("reasoning-summary"), text: z.string().min(1).max(32_000), visibility: z.literal("public") }),
  z.strictObject({ type: z.literal("tool-call"), toolCallId: Id }),
  z.strictObject({ type: z.literal("file"), fileId: Id, mediaType: name, filename: name.optional() }),
  z.strictObject({ type: z.literal("image"), fileId: Id, mediaType: z.enum(["image/png", "image/jpeg", "image/webp", "image/gif"]) }),
  z.strictObject({ type: z.literal("citation"), sourceId: name, title: name, quote: z.string().max(4000).optional() }),
  z.strictObject({ type: z.literal("approval"), approvalId: Id, status: z.enum(["pending", "approved", "denied", "expired"]) }),
  z.strictObject({ type: z.literal("data"), schemaId: name, value: z.json() }),
]);

export const textOfParts = parts => parts.filter(part => part.type === "text").map(part => part.text).join("\n");

export const Message = z.strictObject({
  text: z.string().max(100_000),
  parts: z.array(MessagePart).max(256).optional(),
}).superRefine(({ text, parts }, ctx) => {
  if (parts && text !== textOfParts(parts)) {
    ctx.addIssue({ code: "custom", path: ["text"], message: "text 必须与文本 parts 一致" });
  }
}).transform(({ text, parts }) => ({ text, parts: parts ?? (text ? [MessagePart.parse({ type: "text", text })] : []) }));

export const UserMessage = Message.superRefine((message, ctx) => {
  if (!message.parts.some(part => part.type !== "text" || part.text.trim())) {
    ctx.addIssue({ code: "custom", message: "运行输入不能为空" });
  }
  if (message.parts.some(part => ["approval", "tool-call", "reasoning-summary"].includes(part.type))) {
    ctx.addIssue({ code: "custom", message: "用户输入不能声明审批、工具执行或推理结果" });
  }
});

export const Scope = z.strictObject({
  sessionId: Id,
  visibility: z.enum(["private", "room"]),
  roomId: Id.optional(),
  roomContextRevision: Counter.optional(),
}).superRefine((scope, ctx) => {
  if ((scope.roomId === undefined) !== (scope.roomContextRevision === undefined)) {
    ctx.addIssue({ code: "custom", message: "房间引用与上下文水位必须同时提供" });
  }
  if (scope.visibility === "room" && (scope.roomId === undefined || scope.roomContextRevision === undefined)) {
    ctx.addIssue({ code: "custom", message: "公共运行需要 roomId 和 roomContextRevision" });
  }
});

export const RunInput = z.strictObject({
  clientRequestId: z.string().regex(/^[A-Za-z0-9_-]{8,64}$/),
  scope: Scope,
  message: UserMessage,
  taskId: Id.optional(),
  artifactId: Id.optional(),
  baseVersionId: Id.optional(),
  contextAnchor: z.strictObject({
    historyThrough: Counter, roomRevision: Counter.optional(), branchHead: Id.optional(), artifactRoomId: Id.optional(),
    works: z.array(z.strictObject({ id: Id, adopted: z.boolean() })).max(24).optional(),
    vision: z.boolean(), connectionRevision: z.string().regex(/^[0-9a-f]{64}$/),
    memoryRevision: Id.optional(), previousNoteId: Id.optional(), fullBase: z.literal(true).optional(),
    roomFacts: z.strictObject({ revision: Counter, goalIds: z.array(Id).max(8), taskIds: z.array(Id).max(8),
      heads: z.array(z.strictObject({ rootId: Id, versionId: Id })).max(12) }).optional(),
  }).optional(),
}).superRefine((input, ctx) => {
  if (input.baseVersionId && !input.artifactId) {
    ctx.addIssue({ code: "custom", path: ["baseVersionId"], message: "版本基线需要作品引用" });
  }
});

export const Usage = z.strictObject({
  inputTokens: Counter.optional(),
  outputTokens: Counter.optional(),
  reasoningTokens: Counter.optional(),
  cost: z.number().nonnegative().optional(),
  currency: z.string().regex(/^[A-Z]{3}$/).optional(),
  estimated: z.boolean(),
}).superRefine((usage, ctx) => {
  if ((usage.cost === undefined) !== (usage.currency === undefined)) {
    ctx.addIssue({ code: "custom", message: "费用与币种必须同时提供" });
  }
});

export const HarnessErrorData = z.strictObject({
  code: z.enum(["invalid_input", "forbidden", "not_found", "conflict", "cancelled", "interrupted", "model_error", "model_timeout", "model_authentication", "model_rate_limited", "model_incompatible", "internal_error",
    "model_network", "model_context_limit", "model_provider", "model_content_filtered", "model_output_limit", "model_step_limit", "run_timeout",
    "invalid_transition", "resume_not_ready", "approval_expired", "approval_denied", "budget_exceeded", "external_failed", "cancellation_failed", "storage_busy",
    "event_gap", "event_conflict", "sensitive_data", "tool_error", "tool_timeout", "tool_invalid_output", "tool_result_unknown", "tool_output_limit"]),
  retryable: z.boolean(),
  userMessage: z.string().min(1).max(500),
  traceId: Id,
});

export const Trigger = z.strictObject({
  kind: z.enum(["chat", "room-mention", "room-auto", "workspace", "image", "schedule", "subagent", "room-operation"]),
  messageId: Id.optional(),
});

export const Run = z.strictObject({
  schemaVersion: z.literal(1),
  id: Id,
  actorId: Id,
  input: RunInput,
  agentId: name,
  agentVersion: z.int().min(1),
  definition: AgentDefinition,
  trigger: Trigger,
  rootRunId: Id,
  parentRunId: Id.nullable(),
  retryOfRunId: Id.optional(),
  traceId: Id,
  status: RunStatus,
  suspension: Suspension.nullable(),
  version: Counter,
  lastEventSeq: Counter,
  createdAt: Timestamp,
  updatedAt: Timestamp,
  usage: Usage,
  error: HarnessErrorData.nullable(),
}).superRefine((run, ctx) => {
  if (run.agentId !== run.definition.id || run.agentVersion !== run.definition.version) {
    ctx.addIssue({ code: "custom", path: ["definition"], message: "Agent 定义版本与快照不一致" });
  }
  if (run.retryOfRunId === run.id || run.parentRunId === run.id || (run.parentRunId === null && run.rootRunId !== run.id)
    || (run.parentRunId !== null && run.rootRunId === run.id)) {
    ctx.addIssue({ code: "custom", path: ["rootRunId"], message: "运行归属关系无效" });
  }
  if (Date.parse(run.updatedAt) < Date.parse(run.createdAt) || (run.error && run.error.traceId !== run.traceId)) {
    ctx.addIssue({ code: "custom", message: "运行时间或错误 trace 不一致" });
  }
  if ((run.status === "SUSPENDED") !== (run.suspension !== null)) {
    ctx.addIssue({ code: "custom", path: ["suspension"], message: "挂起状态与原因不一致" });
  }
  if ((run.status === "FAILED") !== (run.error !== null)) {
    ctx.addIssue({ code: "custom", path: ["error"], message: "失败状态与错误不一致" });
  }
});

export const Step = z.strictObject({
  schemaVersion: z.literal(1), id: Id, runId: Id, index: Counter, version: Counter,
  phase: z.enum(["context", "model", "tool"]), attempt: z.int().min(1),
  status: StepStatus,
  createdAt: Timestamp, updatedAt: Timestamp,
}).refine(step => Date.parse(step.updatedAt) >= Date.parse(step.createdAt), { message: "步骤时间无效" });

const toolPresentation = z.strictObject({
  artifactRefs: z.array(z.strictObject({ artifactId: Id, versionId: Id })).max(64),
  displayData: z.strictObject({ title: z.string().min(1).max(160), summary: z.string().max(500).optional() }).nullable(),
  usage: Usage.nullable(),
});
const toolError = HarnessErrorData.omit({ traceId: true });
export const ToolResult = z.discriminatedUnion("status", [
  toolPresentation.extend({ status: z.literal("completed"), modelContent: z.json(), error: z.null() }),
  toolPresentation.extend({ status: z.enum(["failed", "denied", "cancelled", "unknown"]), modelContent: z.null(), error: toolError }),
]);
export const ToolResultRecord = z.strictObject({
  view: toolPresentation.extend({ status: z.enum(["completed", "failed", "denied", "cancelled", "unknown"]), error: toolError.nullable() }),
  audit: z.strictObject({ status: z.enum(["completed", "failed", "denied", "cancelled", "unknown"]),
    artifactCount: Counter, code: toolError.shape.code.nullable(), usage: Usage.nullable() }),
});

export const ToolCall = z.strictObject({
  schemaVersion: z.literal(1), id: Id, runId: Id, stepId: Id, version: Counter,
  callId: name, toolName: name, arguments: z.record(z.string(), z.json()),
  definition: z.strictObject({ id: name, version: z.int().min(1) }).optional(),
  status: ToolCallStatus,
  result: ToolResultRecord.optional(), resultRef: name.optional(), idempotencyKey: name.optional(), externalJobId: name.optional(),
  createdAt: Timestamp, updatedAt: Timestamp,
}).superRefine((call, ctx) => {
  if (Date.parse(call.updatedAt) < Date.parse(call.createdAt)) ctx.addIssue({ code: "custom", message: "工具调用时间无效" });
  if (call.result && (call.result.view.status.toUpperCase() !== call.status || call.result.audit.status !== call.result.view.status)) {
    ctx.addIssue({ code: "custom", message: "工具结果与调用状态不一致" });
  }
});

const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const maxToolCalls = 64;
export const ContextSnapshot = z.strictObject({
  window: Counter, inputTokens: Counter, outputTokens: Counter, toolTokens: Counter, protocolTokens: Counter,
  attachmentTokens: Counter, warning: z.boolean(),
  history: z.array(z.strictObject({ id: Id, seq: Counter })).max(160), files: z.array(Id).max(12),
  compaction: z.strictObject({ version: z.literal(1), method: z.literal("extractive"), omitted: Counter, sources: z.array(Id).max(24) }).optional(),
});
const loopTool = z.strictObject({ id: Id, batch: z.literal(1).optional(),
  status: z.enum(["pending", "executing", "completed"]), resultRef: digest.optional(),
  errorCode: HarnessErrorData.shape.code.optional() });
export const LoopProgress = z.strictObject({
  modelIndex: z.int().min(0).max(2),
  responseRef: Id.optional(),
  requiresLiveProtocol: z.literal(true).optional(),
  usage: z.array(Usage).max(3),
  context: z.array(ContextSnapshot).max(3).optional(),
  outputChars: z.int().min(0).max(100_000),
  tools: z.array(z.union([
    loopTool.extend({ slug: z.string().regex(/^[a-zA-Z0-9_-]{1,128}$/) }),
    loopTool.extend({ name: ModelToolName, version: z.int().min(1), args: z.record(z.string(), z.json()) }),
  ]).refine(tool => (tool.status === "completed") === Boolean(tool.resultRef)
    && (!tool.errorCode || tool.status === "completed"))).max(maxToolCalls),
}).refine(loop => new Set(loop.tools.map(tool => tool.id)).size === loop.tools.length
  && loop.tools.every(tool => (tool.batch ?? 0) <= loop.modelIndex
    && ((tool.batch ?? 0) === loop.modelIndex || tool.status === "completed")));

const completion = z.strictObject({
  usage: Usage.nullable(),
  refused: z.literal(true).optional(),
  proposal: z.discriminatedUnion("kind", [
    z.strictObject({ kind: z.literal("notes"), text: z.string().min(1).max(1500) }),
    z.strictObject({ kind: z.literal("generate"), text: z.string().min(1).max(1500) }),
    z.strictObject({ kind: z.literal("revise"), text: z.string().min(1).max(1500), baseId: Id, baseTitle: z.string().max(100) }),
  ]).optional(),
});
export const CheckpointExecution = z.strictObject({
  messageId: Id, stepId: Id, contextVersion: digest,
  calls: z.int().min(0).max(3), reservedTokens: z.int().min(0).max(200_000),
  loop: LoopProgress, completion: completion.optional(), resumedAt: Timestamp.optional(), elicitation: ElicitationResponse.optional(),
});

export const Checkpoint = z.strictObject({
  schemaVersion: z.literal(1), runId: Id, version: Counter, lastEventSeq: Counter,
  phase: z.enum(["before-model", "after-model", "before-tool", "after-tool", "executing-tools", "after-tools", "suspended", "streaming"]),
  messages: z.array(Message).max(256),
  pendingToolCallIds: z.array(Id).max(256),
  execution: CheckpointExecution.optional(),
  createdAt: Timestamp,
}).refine(({ execution, phase }) => {
  if (!execution) return true; // Older output and suspension checkpoints remain readable.
  const { loop, completion, calls } = execution;
  if (["before-model", "after-tools"].includes(phase) && calls !== loop.modelIndex) return false;
  if (["after-model", "executing-tools"].includes(phase) && calls !== loop.modelIndex + 1) return false;
  if (completion) return phase === "after-model" && Boolean(loop.responseRef) && loop.usage.length === calls
    && loop.tools.every(tool => tool.status === "completed");
  if (["after-model", "executing-tools", "after-tools"].includes(phase)) {
    if (!loop.responseRef || !loop.tools.length) return false;
    if (phase === "after-model") {
      const batch = loop.tools.filter(tool => (tool.batch ?? 0) === loop.modelIndex);
      return batch.length > 0 && batch.every(tool => tool.status === "pending");
    }
    if (phase === "after-tools") return loop.tools.every(tool => tool.status === "completed");
  }
  return true;
}, { message: "执行检查点与阶段不一致" });

/** @typedef {z.infer<typeof AgentDefinition>} AgentDefinitionValue */
/** @typedef {z.infer<typeof RunInput>} RunInputValue */
/** @typedef {z.infer<typeof Run>} RunValue */
/** @typedef {z.infer<typeof Step>} StepValue */
/** @typedef {z.infer<typeof ToolCall>} ToolCallValue */
/** @typedef {z.infer<typeof MessagePart>} MessagePartValue */
/** @typedef {z.infer<typeof Checkpoint>} CheckpointValue */
/** @typedef {z.infer<typeof Usage>} UsageValue */

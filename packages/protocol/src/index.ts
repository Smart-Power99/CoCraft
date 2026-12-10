import Type, { type Static } from "typebox";

export const RunStatus = Type.Union([
  Type.Literal("running"),
  Type.Literal("succeeded"),
  Type.Literal("failed"),
  Type.Literal("cancelled"),
]);
export type RunStatus = Static<typeof RunStatus>;

export const TERMINAL_RUN_STATUSES: readonly RunStatus[] = ["succeeded", "failed", "cancelled"];

export const RunErrorCode = Type.Union([
  Type.Literal("model_error"),
  Type.Literal("tool_error"),
  Type.Literal("interrupted"),
  Type.Literal("internal_error"),
]);
export type RunErrorCode = Static<typeof RunErrorCode>;

export const RunError = Type.Object({
  code: RunErrorCode,
  message: Type.String(),
});
export type RunError = Static<typeof RunError>;

export const Session = Type.Object({
  id: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
});
export type Session = Static<typeof Session>;

export const ThinkingLevel = Type.Union([
  Type.Literal("off"),
  Type.Literal("minimal"),
  Type.Literal("low"),
  Type.Literal("medium"),
  Type.Literal("high"),
  Type.Literal("xhigh"),
  Type.Literal("max"),
]);
export type ThinkingLevel = Static<typeof ThinkingLevel>;

export const ModelRunOptions = Type.Object(
  {
    thinkingLevel: Type.Optional(ThinkingLevel),
    maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
  },
  { additionalProperties: false },
);
export type ModelRunOptions = Static<typeof ModelRunOptions>;

export const ModelApi = Type.Union([
  Type.Literal("openai-completions"),
  Type.Literal("openai-responses"),
  Type.Literal("anthropic-messages"),
]);
export type ModelApi = Static<typeof ModelApi>;

export const DiscoveredModel = Type.Object({
  id: Type.String(),
  name: Type.Optional(Type.String()),
  contextWindow: Type.Optional(Type.Integer({ minimum: 1 })),
  maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type DiscoveredModel = Static<typeof DiscoveredModel>;

export const Run = Type.Object({
  id: Type.String(),
  sessionId: Type.String(),
  status: RunStatus,
  model: Type.String(),
  error: Type.Union([RunError, Type.Null()]),
  createdAt: Type.String(),
  finishedAt: Type.Union([Type.String(), Type.Null()]),
});
export type Run = Static<typeof Run>;

export const ToolCallSummary = Type.Object({
  id: Type.String(),
  name: Type.String(),
  arguments: Type.Record(Type.String(), Type.Unknown()),
});
export type ToolCallSummary = Static<typeof ToolCallSummary>;

export const Usage = Type.Object({
  input: Type.Number(),
  output: Type.Number(),
  cacheRead: Type.Number(),
  cacheWrite: Type.Number(),
});
export type Usage = Static<typeof Usage>;

/** Public projection of a stored conversation message. Reasoning content is not exposed. */
export const SessionMessage = Type.Union([
  Type.Object({
    id: Type.String(),
    runId: Type.String(),
    role: Type.Literal("user"),
    text: Type.String(),
    createdAt: Type.String(),
  }),
  Type.Object({
    id: Type.String(),
    runId: Type.String(),
    role: Type.Literal("assistant"),
    text: Type.String(),
    toolCalls: Type.Array(ToolCallSummary),
    stopReason: Type.String(),
    createdAt: Type.String(),
  }),
  Type.Object({
    id: Type.String(),
    runId: Type.String(),
    role: Type.Literal("toolResult"),
    toolCallId: Type.String(),
    toolName: Type.String(),
    text: Type.String(),
    isError: Type.Boolean(),
    createdAt: Type.String(),
  }),
]);
export type SessionMessage = Static<typeof SessionMessage>;

const event = <T extends string, D extends Type.TSchema>(type: T, data: D) =>
  Type.Object({
    runId: Type.String(),
    seq: Type.Integer({ minimum: 1 }),
    type: Type.Literal(type),
    data,
    createdAt: Type.String(),
  });

/**
 * Run events are the durable, ordered record of one run. `seq` starts at 1 and has no gaps,
 * so clients resume a stream from the last `seq` they saw. `run.completed` is always last.
 */
export const RunEvent = Type.Union([
  event(
    "run.started",
    Type.Object({ model: Type.String(), options: Type.Optional(ModelRunOptions) }),
  ),
  event("message.delta", Type.Object({ text: Type.String() })),
  event(
    "message.completed",
    Type.Object({
      text: Type.String(),
      toolCalls: Type.Array(ToolCallSummary),
      stopReason: Type.String(),
      usage: Usage,
    }),
  ),
  event(
    "tool.started",
    Type.Object({
      toolCallId: Type.String(),
      toolName: Type.String(),
      arguments: Type.Unknown(),
    }),
  ),
  event(
    "tool.completed",
    Type.Object({
      toolCallId: Type.String(),
      toolName: Type.String(),
      text: Type.String(),
      isError: Type.Boolean(),
    }),
  ),
  event(
    "run.completed",
    Type.Object({
      status: RunStatus,
      error: Type.Union([RunError, Type.Null()]),
    }),
  ),
]);
export type RunEvent = Static<typeof RunEvent>;
export type RunEventType = RunEvent["type"];
export type RunEventData<T extends RunEventType> = Extract<RunEvent, { type: T }>["data"];

export const CreateSessionBody = Type.Object({
  title: Type.Optional(Type.String({ minLength: 1, maxLength: 200 })),
});
export type CreateSessionBody = Static<typeof CreateSessionBody>;

export const CreateRunBody = Type.Object({
  input: Type.String({ minLength: 1 }),
  model: Type.Optional(Type.String({ minLength: 1 })),
  options: Type.Optional(ModelRunOptions),
});
export type CreateRunBody = Static<typeof CreateRunBody>;

export const ApiError = Type.Object({
  error: Type.Object({
    code: Type.String(),
    message: Type.String(),
  }),
});
export type ApiError = Static<typeof ApiError>;

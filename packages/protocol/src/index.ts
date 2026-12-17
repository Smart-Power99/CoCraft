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
  Type.Literal("goal_paused"),
  Type.Literal("interrupted"),
  Type.Literal("internal_error"),
]);
export type RunErrorCode = Static<typeof RunErrorCode>;

export const RunError = Type.Object({
  code: RunErrorCode,
  message: Type.String(),
});
export type RunError = Static<typeof RunError>;

export type Project = {
  id: string;
  name: string;
  notes: string;
  autoNotes: string[];
  autoEnabled: boolean;
  revision: number;
};
export type ActionOutcome = {
  tool: string;
  task?: string;
  state: "unknown" | "failed" | "returned" | "saved";
  fileId?: string;
};
export type Workspace = Project & {
  sessions: { id: string; title: string | null }[];
  files: { sessionId: string; id: string; name: string }[];
  checkpoints: {
    runId: string;
    sessionId: string;
    goal: string;
    remaining: string[];
    files?: string[];
    recoveryStatus?: string;
    uncertain?: string[];
  }[];
};
export const Session = Type.Object({
  projectName: Type.Optional(Type.String()),
  projectId: Type.Optional(Type.String()),
  id: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  /** Time of the latest run, or creation time when the session has none. */
  updatedAt: Type.String(),
});
export type Session = Static<typeof Session>;

export const AccountMemory = Type.Object(
  {
    enabled: Type.Boolean(),
    memory: Type.String({ maxLength: 3000 }),
    revision: Type.Integer({ minimum: 0, maximum: 2147483646 }),
  },
  { additionalProperties: false },
);
export type AccountMemory = Static<typeof AccountMemory>;

export const SessionContext = Type.Object(
  {
    rules: Type.String({ maxLength: 3000 }),
    memory: Type.String({ maxLength: 3000 }),
    policy: Type.Union([Type.Literal("standard"), Type.Literal("local"), Type.Literal("readonly")]),
    revision: Type.Integer({ minimum: 0 }),
  },
  { additionalProperties: false },
);
export type SessionContext = Static<typeof SessionContext>;

export const sessionFileMaxMiB = 50;
export const sessionFileMaxBytes = sessionFileMaxMiB * 1024 * 1024;
export const sessionFileLimits = {
  maxFiles: 64,
  maxBytes: 250 * 1024 * 1024,
  maxFileBytes: sessionFileMaxBytes,
};
export const sessionFilesPerMessage = 10;
export const sessionFileMime = {
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  pdf: "application/pdf",
  html: "text/html",
  text: "text/plain",
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
  gif: "image/gif",
} as const;
export const SessionFileKind = Type.Enum(Object.keys(sessionFileMime) as SessionFileKind[]);
export type SessionFileKind = keyof typeof sessionFileMime;
export const SessionFile = Type.Object({
  authored: Type.Optional(Type.Boolean()),
  id: Type.String(),
  name: Type.String(),
  kind: SessionFileKind,
  size: Type.Integer({ minimum: 1 }),
  runId: Type.Union([Type.String(), Type.Null()]),
});
export type SessionFile = Static<typeof SessionFile>;

const previewPages = { page: Type.Integer({ minimum: 1 }), pages: Type.Integer({ minimum: 1 }) };
export const SessionFilePreview = Type.Union([
  Type.Object({
    kind: Type.Literal("text"),
    ...previewPages,
    text: Type.String(),
    truncated: Type.Boolean(),
  }),
  Type.Object({ kind: Type.Literal("page"), ...previewPages, src: Type.String() }),
  Type.Object({
    kind: Type.Literal("sheet"),
    ...previewPages,
    title: Type.String(),
    rows: Type.Array(Type.Array(Type.String())),
    truncated: Type.Boolean(),
  }),
]);
export type SessionFilePreview = Static<typeof SessionFilePreview>;

const textFileExtension =
  /\.(md|markdown|txt|csv|tsv|json|jsonl|ya?ml|toml|ini|log|xml|css|scss|js|jsx|ts|tsx|mjs|py|go|rs|java|kt|swift|c|h|cpp|sh|zsh|sql|vue|svelte)$/i;

export function sessionFileKind(name: string, mime = ""): SessionFileKind | undefined {
  const ext = name.toLowerCase().split(".").pop() ?? "";
  if (ext === "htm") return "html";
  if (ext === "jpeg") return "jpg";
  if (Object.hasOwn(sessionFileMime, ext)) return ext as SessionFileKind;
  if (
    textFileExtension.test(name) ||
    /^(text\/|application\/(json|xml|javascript|x-yaml|yaml|x-sh|sql|toml))/i.test(mime)
  )
    return "text";
}

export function isSessionImage(kind: SessionFileKind) {
  return sessionFileMime[kind].startsWith("image/");
}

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
  inputModalities: Type.Optional(Type.Array(Type.String())),
  outputModalities: Type.Optional(Type.Array(Type.String())),
  contextWindow: Type.Optional(Type.Integer({ minimum: 1 })),
  maxTokens: Type.Optional(Type.Integer({ minimum: 1 })),
});
export type DiscoveredModel = Static<typeof DiscoveredModel>;

const ConnectionId = Type.String({ pattern: "^[a-z][a-z0-9-]{0,47}$" });

const connectionFields = {
  api: ModelApi,
  baseUrl: Type.String({ minLength: 1, maxLength: 2048 }),
};

export const ModelConnectionDraft = Type.Object(
  {
    id: Type.Optional(ConnectionId),
    ...connectionFields,
    apiKey: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
    ),
  },
  { additionalProperties: false },
);
export type ModelConnectionDraft = Static<typeof ModelConnectionDraft>;

const managedModelFields = {
  id: Type.String({ minLength: 1, maxLength: 255 }),
  name: Type.Optional(Type.String({ minLength: 1, maxLength: 120 })),
  enabled: Type.Optional(Type.Boolean()),
};

const ManagedChatModel = Type.Object(
  {
    ...managedModelFields,
    kind: Type.Optional(Type.Literal("chat")),
    contextWindow: Type.Integer({ minimum: 1 }),
    maxTokens: Type.Integer({ minimum: 1 }),
    reasoning: Type.Boolean(),
    input: Type.Optional(
      Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")]), {
        minItems: 1,
        maxItems: 2,
      }),
    ),
    defaults: ModelRunOptions,
  },
  { additionalProperties: false },
);
export type ManagedChatModel = Static<typeof ManagedChatModel>;

const ManagedImageModel = Type.Object(
  {
    ...managedModelFields,
    kind: Type.Literal("image"),
  },
  { additionalProperties: false },
);

export const ManagedModel = Type.Union([ManagedChatModel, ManagedImageModel]);
export type ManagedModel = Static<typeof ManagedModel>;

export const ModelConnectionInput = Type.Object(
  {
    ...connectionFields,
    apiKey: Type.Optional(
      Type.Union([Type.String({ minLength: 1, maxLength: 4096 }), Type.Null()]),
    ),
    model: ManagedModel,
    previousModelId: Type.Optional(managedModelFields.id),
  },
  { additionalProperties: false },
);
export type ModelConnectionInput = Static<typeof ModelConnectionInput>;

export const ModelConnection = Type.Object({
  id: ConnectionId,
  ...connectionFields,
  models: Type.Array(ManagedModel),
  hasKey: Type.Boolean(),
});
export type ModelConnection = Static<typeof ModelConnection>;

export const ImageModelProfile = Type.Object({
  key: Type.String(),
  name: Type.String(),
});
export type ImageModelProfile = Static<typeof ImageModelProfile>;

export const GenerateImageInput = Type.Object(
  {
    model: Type.String({ minLength: 1, maxLength: 400 }),
    prompt: Type.String({ minLength: 1, maxLength: 8000 }),
  },
  { additionalProperties: false },
);
export type GenerateImageInput = Static<typeof GenerateImageInput>;

export const GeneratedImage = Type.Object({ src: Type.String() });
export type GeneratedImage = Static<typeof GeneratedImage>;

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
export function tokenCount(usage: Usage) {
  return usage.input + usage.output + usage.cacheRead + usage.cacheWrite;
}

export const SkillId = Type.String({ pattern: "^[a-z][a-z0-9-]{0,70}$" });
export type SkillId = Static<typeof SkillId>;
const SkillIds = Type.Array(SkillId, { minItems: 1, maxItems: 32, uniqueItems: true });

export const SkillSummary = Type.Object({
  id: SkillId,
  installed: Type.Optional(Type.Boolean()),
  name: Type.String(),
  description: Type.String(),
});
export type SkillSummary = Static<typeof SkillSummary>;

/** Public projection of a stored conversation message. `thinking` is the model's visible reasoning text. */
export const SessionMessage = Type.Union([
  Type.Object({
    id: Type.String(),
    runId: Type.String(),
    role: Type.Literal("user"),
    text: Type.String(),
    goal: Type.Optional(Type.String()),
    planMode: Type.Optional(Type.Boolean()),
    checkpointRunId: Type.Optional(Type.String({ format: "uuid" })),
    executePlanId: Type.Optional(Type.String()),
    skillId: Type.Optional(SkillId),
    skillIds: Type.Optional(SkillIds),
    createdAt: Type.String(),
  }),
  Type.Object({
    id: Type.String(),
    runId: Type.String(),
    role: Type.Literal("assistant"),
    tokens: Type.Optional(Type.Number()),
    text: Type.String(),
    thinking: Type.String(),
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
export const ContextUsage = Type.Object({
  estimatedTokens: Type.Integer(),
  window: Type.Integer(),
  threshold: Type.Integer(),
  compressedTurns: Type.Integer(),
  sourceMessageIds: Type.Optional(Type.Array(Type.String())),
  omittedTurns: Type.Integer(),
});
export type ContextUsage = Static<typeof ContextUsage>;
export const ToolApproval = Type.Object({
  reason: Type.Optional(Type.String()),
  approvalId: Type.String({ format: "uuid" }),
  toolCallId: Type.String(),
  toolName: Type.String(),
  arguments: Type.Unknown(),
});
export type ToolApproval = Static<typeof ToolApproval>;
export const ApprovalReply = Type.Object(
  {
    approvalId: Type.String({ format: "uuid" }),
    decision: Type.Union([
      Type.Literal("allow"),
      Type.Literal("allow_web_run"),
      Type.Literal("deny"),
    ]),
  },
  { additionalProperties: false },
);
export type ApprovalReply = Static<typeof ApprovalReply>;
export const ApprovalMode = Type.Union([
  Type.Literal("ask"),
  Type.Literal("auto"),
  Type.Literal("full"),
]);
export type ApprovalMode = Static<typeof ApprovalMode>;

const RunScope = Type.Object({
  approvalMode: Type.Optional(ApprovalMode),
  contextRevision: Type.Integer(),
  historyTurns: Type.Optional(Type.Integer()),
  autoCompact: Type.Optional(Type.Boolean()),
  thresholdPercent: Type.Optional(Type.Integer()),
  interactive: Type.Boolean(),
  actorId: Type.String(),
  sessionId: Type.String(),
  tools: Type.Array(Type.String()),
  fileLimits: Type.Object({
    maxFiles: Type.Integer(),
    maxBytes: Type.Integer(),
    maxFileBytes: Type.Integer(),
  }),
});
export const RunEvent = Type.Union([
  event("context.updated", ContextUsage),
  event("approval.requested", ToolApproval),
  event("approval.resolved", ApprovalReply),
  event(
    "run.started",
    Type.Object({
      model: Type.String(),
      options: Type.Optional(ModelRunOptions),
      scope: Type.Optional(RunScope),
    }),
  ),
  event("step.started", Type.Object({})),
  event("step.completed", Type.Object({})),
  event("goal.advanced", Type.Object({ attempt: Type.Integer(), next: Type.String() })),
  event("thinking.delta", Type.Object({ text: Type.String() })),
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
  event("tool.updated", Type.Object({ toolCallId: Type.String(), text: Type.String() })),
  event(
    "tool.completed",
    Type.Object({
      toolCallId: Type.String(),
      toolName: Type.String(),
      text: Type.String(),
      isError: Type.Boolean(),
      durationMs: Type.Optional(Type.Number({ minimum: 0 })),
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

export const UpdateSessionBody = Type.Object(
  { title: Type.String({ minLength: 1, maxLength: 200 }) },
  { additionalProperties: false },
);
export type UpdateSessionBody = Static<typeof UpdateSessionBody>;

export const ContextPreferences = Type.Object(
  {
    memory: Type.Optional(Type.String({ maxLength: 2000 })),
    historyTurns: Type.Optional(Type.Integer({ minimum: 0, maximum: 100 })),
    autoCompact: Type.Optional(Type.Boolean()),
    thresholdPercent: Type.Optional(Type.Integer({ minimum: 50, maximum: 90 })),
  },
  { additionalProperties: false },
);
export type ContextPreferences = Static<typeof ContextPreferences>;
export function proposedPlan(text: string) {
  const match = /^([\s\S]*?)<proposed_plan>([\s\S]+?)<\/proposed_plan>([\s\S]*)$/.exec(text);
  if (!match || !match[2]!.trim()) return null;
  return { intro: match[1]!.trim(), body: match[2]!.trim(), after: match[3]!.trim() };
}

const questionText = Type.String({
  minLength: 3,
  maxLength: 500,
  description: "向用户提出一个完整、独立的问题。",
});
export const UserQuestions = Type.Object({
  questions: Type.Array(
    Type.Object({
      question: questionText,
      options: Type.Optional(
        Type.Array(Type.String({ minLength: 1, maxLength: 120 }), {
          maxItems: 4,
          uniqueItems: true,
        }),
      ),
    }),
    { minItems: 1, maxItems: 3 },
  ),
});
export type UserQuestions = Static<typeof UserQuestions>;
export const QuestionReply = Type.Object({
  toolCallId: Type.String({ minLength: 1, maxLength: 512 }),
  answers: Type.Array(Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" }), {
    minItems: 1,
    maxItems: 3,
  }),
});
export type QuestionReply = Static<typeof QuestionReply>;

export const Checkpoint = Type.Object(
  {
    agreements: Type.Optional(
      Type.String({ maxLength: 600, description: "本任务关键约定，勿包含凭据或私密对话" }),
    ),
    goal: Type.String({ minLength: 1, maxLength: 180, pattern: "\\S" }),
    tasks: Type.Array(
      Type.Object(
        {
          title: Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" }),
          status: Type.Union([
            Type.Literal("pending"),
            Type.Literal("active"),
            Type.Literal("done"),
            Type.Literal("blocked"),
          ]),
          note: Type.Optional(Type.String({ maxLength: 240 })),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: 12 },
    ),
  },
  { additionalProperties: false },
);
export type Checkpoint = Static<typeof Checkpoint>;

export const CreateRunBody = Type.Object({
  approvalMode: Type.Optional(ApprovalMode),
  interactive: Type.Optional(Type.Boolean()),
  checkpointRunId: Type.Optional(Type.String({ format: "uuid" })),
  executePlanId: Type.Optional(Type.String({ format: "uuid" })),
  planMode: Type.Optional(Type.Boolean()),
  goal: Type.Optional(Type.String({ minLength: 1, maxLength: 600 })),
  advanceGoal: Type.Optional(Type.Boolean()),
  goalTokenBudget: Type.Optional(Type.Integer({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })),
  context: Type.Optional(ContextPreferences),
  input: Type.String({ minLength: 1 }),
  model: Type.Optional(Type.String({ minLength: 1 })),
  options: Type.Optional(ModelRunOptions),
  skillId: Type.Optional(SkillId),
  skillIds: Type.Optional(SkillIds),
});
export type CreateRunBody = Static<typeof CreateRunBody>;

export const ApiError = Type.Object({
  error: Type.Object({
    code: Type.String(),
    message: Type.String(),
  }),
});
export type ApiError = Static<typeof ApiError>;

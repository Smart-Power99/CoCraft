import { roleCatalog } from "./team-roles.ts";
export { roleCatalog };
import Type, { type Static } from "typebox";

// A later successful local retry can settle the same operation. Never infer
// recovery of remote actions or erase an unrelated failed edit.
export function repairedOperation(name: string, args: unknown, retry: string, next: unknown) {
  const normalize = (s: string) =>
    s === "edit"
      ? "text_replace"
      : s === "write"
        ? "text_create"
        : s === "read"
          ? "read_attachment"
          : s;
  const type = normalize(name);
  if (
    type !== normalize(retry) ||
    !args ||
    !next ||
    typeof args !== "object" ||
    typeof next !== "object"
  )
    return false;
  const a = args as Record<string, unknown>,
    b = next as Record<string, unknown>;
  const same = (key: string) => typeof a[key] === "string" && !!a[key] && a[key] === b[key];
  if (["text_create", "word_create", "excel_create"].includes(type)) return same("filename");
  if (!same("fileId")) return false;
  if (type === "word_replace_text" || type === "text_replace") {
    return (
      same("find") ||
      same("replace") ||
      (typeof a.find === "string" &&
        typeof b.find === "string" &&
        !!a.find &&
        !!b.find &&
        (a.find.includes(b.find) || b.find.includes(a.find)))
    );
  }
  if (type === "excel_update_cells") {
    const addresses = (x: unknown) => (Array.isArray(x) ? x.map((v) => v?.address) : []);
    const cells = addresses(a.updates),
      written = addresses(b.updates);
    return (
      same("sheet") &&
      cells.length > 0 &&
      cells.every((c) => typeof c === "string" && written.includes(c))
    );
  }
  if (type === "pdf_write") return same("action") && a.page === b.page;
  return false;
}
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
  files: { sessionId: string; id: string; name: string; parentId?: string | null }[];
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
  /** Present only while this session has an active run. */
  running: Type.Optional(Type.Boolean()),
  projectName: Type.Optional(Type.String()),
  projectId: Type.Optional(Type.String()),
  id: Type.String(),
  title: Type.Union([Type.String(), Type.Null()]),
  createdAt: Type.String(),
  /** Time of the latest run, or creation time when the session has none. */
  updatedAt: Type.String(),
});
export type Session = Static<typeof Session>;

export const autoTeamLabel = "✦ 自动团队";
export const teamPresets = [
  { label: autoTeamLabel, about: "根据目标安排合适的成员", members: [] },
  {
    label: "✦ 产品设计",
    about: "从需求到可体验的原型",
    members: ["需求分析", "交互设计", "体验审核"],
  },
  {
    label: "✦ 研究决策",
    about: "对照证据，给出决策建议",
    members: ["资料研究", "方案分析", "独立复核"],
  },
  {
    label: "✦ 内容创作",
    about: "策划、撰写和打磨成稿",
    members: ["内容策划", "创意撰稿", "文字编辑"],
  },
];
export function presetFor(label?: string) {
  return teamPresets.find((p) => p.label === label);
}
export const teamLimit = 8;
export const rosterLimit = 31;
export const delegatedFileIds = Type.Optional(
  Type.Array(Type.String({ pattern: "^[a-f0-9]{32}$" }), {
    maxItems: 3,
    uniqueItems: true,
    description: "只列本成员需要的当前会话附件 ID，最多三份，每份正文不超过 6000 字符。",
  }),
);
export const ModulePath = Type.String({
  pattern: "^(?:[a-zA-Z0-9_-]+/)*[a-zA-Z0-9_-]+(?:[.][a-zA-Z0-9_-]+)*[.](?:css|js|ts|json)$",
  maxLength: 140,
});
const projectPath = Type.Union([Type.Literal("index.html"), ModulePath]);
export const ProjectEdits = Type.Array(
  Type.Object(
    {
      oldText: Type.String({ minLength: 1, maxLength: 6000 }),
      newText: Type.String({ maxLength: 12000 }),
    },
    { additionalProperties: false },
  ),
  { minItems: 1, maxItems: 12 },
);
export const ProjectPatch = Type.Object(
  { path: projectPath, edits: ProjectEdits },
  { additionalProperties: false },
);
export function checkProjectEdits(source: string, edits: Type.Static<typeof ProjectEdits>) {
  const ranges = edits
    .map(({ oldText, newText }) => {
      const start = source.indexOf(oldText);
      if (!oldText || start < 0 || start !== source.lastIndexOf(oldText) || oldText === newText)
        throw Error("请提供唯一且确实需要修改的原文。");
      return { start, end: start + oldText.length };
    })
    .sort((a, b) => a.start - b.start);
  if (ranges.some((r, i) => i > 0 && ranges[i - 1]!.end > r.start)) throw Error("修改区域重叠。");
}
export const TeamPlan = Type.Object(
  {
    jobs: Type.Array(
      Type.Object(
        {
          member: Type.String({ minLength: 1, maxLength: 48, pattern: "^[^\\r\\n]+$" }),
          title: Type.String({ minLength: 1, maxLength: 36 }),
          task: Type.String({ minLength: 1, maxLength: 600 }),
          material: Type.String({ maxLength: 6000 }),
          codePath: Type.Optional(projectPath),
          fileIds: delegatedFileIds,
          skillIds: Type.Optional(
            Type.Array(Type.String({ maxLength: 72 }), {
              uniqueItems: true,
              maxItems: 8,
              description: "从队长本轮选中的技能 ID 中按职责分配，不授予工具权限。",
            }),
          ),
          needs: Type.Array(Type.String({ minLength: 1, maxLength: 48 }), {
            uniqueItems: true,
            maxItems: teamLimit - 1,
          }),
        },
        { additionalProperties: false },
      ),
      { minItems: 1, maxItems: teamLimit },
    ),
  },
  { additionalProperties: false },
);
export type TeamPlan = Static<typeof TeamPlan>;
// Some providers serialize the array itself. Only decode JSON, never infer a dependency.
export function teamJobs(value: unknown) {
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return value;
    }
  }
  if (!Array.isArray(value)) return value;
  return value.map((j) => {
    if (!j || typeof j !== "object" || typeof j.task !== "string") return j;
    return { title: j.task.trim().slice(0, 36), material: "", needs: [], ...j };
  });
}
export function planTargets({ jobs }: TeamPlan, team: AgentProfile[], automatic: boolean) {
  const graph = new Map(jobs.map((j) => [j.member, j.needs]));
  if (graph.size !== jobs.length) throw new Error("成员名不能重复。");
  const done = new Set<string>(),
    path = new Set<string>();
  function visit(name: string) {
    if (done.has(name)) return;
    const deps = graph.get(name);
    if (!deps) throw new Error("依赖成员不存在。");
    if (path.has(name)) throw new Error("成员之间存在循环依赖。");
    path.add(name);
    deps.forEach(visit);
    path.delete(name);
    done.add(name);
  }
  graph.forEach((_, key) => visit(key));
  return jobs.map(({ member }) => {
    if (!member.trim() || member.trim() !== member) throw new Error("成员名不能为空或重复。");

    if (automatic) {
      if (!/^[\p{L}\p{N} _-]{1,20}$/u.test(member)) throw new Error("请使用简短的职责名称。");
      const specialist = resolveMember(team, "✦" + member);
      if (specialist) return specialist;
      return {
        name: member,
        face: "🦊",
        instructions: "你负责" + member + "的工作。交付可以直接使用的内容，注明重要假设。",
        memberTools: ["search_material", "save_draft"],
      } satisfies AgentProfile;
    }
    const target = team.find((a) => agentLabel(a) === member);
    if (!target) throw new Error("只能委派给已选成员。");
    return target;
  });
}
export const agentFaces = ["🦊", "🐼", "🦉", "🐱", "🐳", "🐻", "🐯", "🐧"] as const;
export const agentSkills = ["text", "word", "excel", "pdf", "html", "extract", "imagegen"] as const;
export const memberToolLabels = {
  search_material: "检索材料",
  save_draft: "生成可下载草稿",
} as const;
export function memberTools(agent: AgentProfile) {
  return (agent.memberTools ?? []).filter(
    (name) => name !== "save_draft" || agent.policy !== "readonly",
  );
}
export const AgentProfile = Type.Object(
  {
    name: Type.String({
      minLength: 1,
      maxLength: 20,
      pattern: "^([a-zA-Z0-9_一-龥-]+|✦(" + roleCatalog.map((r) => r[1]).join("|") + "))$",
    }),
    face: Type.String({ pattern: "^(" + agentFaces.join("|") + ")$" }),
    model: Type.Optional(Type.String({ minLength: 1, maxLength: 256, pattern: "^\\S+$" })),
    skillIds: Type.Optional(
      Type.Array(Type.String({ pattern: "^(" + agentSkills.join("|") + ")$" }), {
        uniqueItems: true,
        maxItems: agentSkills.length,
      }),
    ),
    policy: Type.Optional(
      Type.Union([Type.Literal("standard"), Type.Literal("local"), Type.Literal("readonly")]),
    ),
    memberTools: Type.Optional(
      Type.Array(Type.Union([Type.Literal("search_material"), Type.Literal("save_draft")]), {
        uniqueItems: true,
        maxItems: 2,
      }),
    ),
    members: Type.Optional(
      Type.Array(Type.String({ minLength: 1, maxLength: 20 }), {
        maxItems: rosterLimit,
        uniqueItems: true,
      }),
    ),
    instructions: Type.String({ minLength: 1, maxLength: 2000, pattern: "\\S" }),
  },
  { additionalProperties: false },
);
export type AgentProfile = Static<typeof AgentProfile>;
export const AgentRoster = Type.Object(
  {
    agents: Type.Array(AgentProfile, { maxItems: 32 + roleCatalog.length }),
    revision: Type.Integer({ minimum: 0, maximum: 2147483646 }),
  },
  { additionalProperties: false },
);
export type AgentRoster = Static<typeof AgentRoster>;
export function agentMention(text: string) {
  const m = /^@【([^】\n]+)】/.exec(text);
  return m && (presetFor(m[1]) || agentFaces.some((face) => m[1]!.startsWith(face + " ")))
    ? m[1]
    : undefined;
}
export function agentBody(text: string) {
  const lead = agentMention(text);
  return lead ? text.slice(lead.length + 3).replace(/^ /, "") : text;
}
export const teamRoles: AgentProfile[] = roleCatalog.map(([, name, , instructions]) => ({
  name: "✦" + name,
  face: "🦊",
  instructions,
  memberTools: ["search_material", "save_draft"],
}));
export function resolveMember(agents: AgentProfile[], name: string) {
  return agents.find((r) => r.name === name) ?? teamRoles.find((r) => r.name === name);
}
export function roleBrief(name: string) {
  return roleCatalog.find((r) => "✦" + r[1] === name)?.[2];
}
export function plannedTeam(team: AgentProfile[]) {
  return team.length > 0;
}
export function agentLabel(agent: AgentProfile) {
  if (agent.name.startsWith("✦")) return agent.name.slice(1);
  return agent.face + " " + agent.name;
}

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
export const FileSource = Type.Object({
  sessionId: Type.String(),
  fileId: Type.String(),
  version: Type.Integer(),
  digest: Type.String(),
  images: Type.Array(Type.Object({ ref: Type.String(), id: Type.String() })),
});
export type FileSource = Static<typeof FileSource>;
export const SessionFile = Type.Object({
  source: Type.Optional(Type.Union([FileSource, Type.Null()])),
  parentId: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  restoredFrom: Type.Optional(Type.Union([Type.String(), Type.Null()])),
  authored: Type.Optional(Type.Boolean()),
  id: Type.String(),
  name: Type.String(),
  kind: SessionFileKind,
  size: Type.Integer({ minimum: 1 }),
  runId: Type.Union([Type.String(), Type.Null()]),
});
export type SessionFile = Static<typeof SessionFile>;

// File names can change or collide. Only explicit edit links establish a version.
export function fileHistory(files: SessionFile[], id: string) {
  const selected = files.find((f) => f.id === id);
  if (!selected) return [];
  const chain = [selected];
  const seen = new Set([id]);
  for (;;) {
    const parent = files.find((f) => f.id === chain[0]!.parentId);
    if (!parent || seen.has(parent.id)) break;
    seen.add(parent.id);
    chain.unshift(parent);
  }
  for (;;) {
    const next = files.find((f) => f.parentId === chain.at(-1)!.id);
    if (!next || seen.has(next.id)) break;
    seen.add(next.id);
    chain.push(next);
  }
  return chain;
}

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

const ConnectionDisplayName = Type.Optional(
  Type.String({ minLength: 1, maxLength: 80, pattern: "^(?=.*\\S)[^\\u0000-\\u001f\\u007f]+$" }),
);
export const ModelConnectionInput = Type.Object(
  {
    ...connectionFields,
    displayName: ConnectionDisplayName,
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
  displayName: ConnectionDisplayName,
  ...connectionFields,
  models: Type.Array(ManagedModel),
  hasKey: Type.Boolean(),
});
export type ModelConnection = Static<typeof ModelConnection>;

export const ImageModelProfile = Type.Object({
  provider: Type.Optional(Type.String()),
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
  toolNames: Type.Optional(Type.Array(Type.String())),
  id: SkillId,
  installed: Type.Optional(Type.Boolean()),
  name: Type.String(),
  description: Type.String(),
});
export type SkillSummary = Static<typeof SkillSummary>;

/** Public projection of a stored conversation message. `thinking` is the model's visible reasoning text. */
export const SessionMessage = Type.Union([
  Type.Object({
    supplementId: Type.Optional(Type.String()),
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
  compactedReads: Type.Optional(Type.Integer({ minimum: 0 })),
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
  skillPins: Type.Optional(Type.Record(Type.String(), Type.String())),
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
export const RunSupplement = Type.Object(
  {
    id: Type.String({ pattern: "^[a-f0-9]{32}$" }),
    text: Type.String({ minLength: 1, maxLength: 16000, pattern: "\\S" }),
  },
  { additionalProperties: false },
);
export type RunSupplement = Static<typeof RunSupplement>;
export const RunEvent = Type.Union([
  event("input.queued", RunSupplement),
  event("input.applied", Type.Object({ id: Type.String() })),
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
    "tool.preparing",
    Type.Object({ toolName: Type.String(), characters: Type.Integer({ minimum: 0 }) }),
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
    excludeAccountMemory: Type.Optional(Type.Boolean()),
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

export const FileReviewRequest = Type.Object(
  {
    filename: Type.String({ minLength: 1, maxLength: 180 }),
    fileId: Type.String({ pattern: "^[0-9a-f]{32}$" }),
    focus: Type.String({ minLength: 1, maxLength: 300, pattern: "\\S" }),
  },
  { additionalProperties: false },
);
export type FileReviewRequest = Static<typeof FileReviewRequest>;
export const FileOpinion = Type.Object(
  { passed: Type.Boolean(), reason: Type.String({ minLength: 1, maxLength: 500, pattern: "\\S" }) },
  { additionalProperties: false },
);
export type FileOpinion = Static<typeof FileOpinion>;
const terms = Type.Array(Type.String({ minLength: 1, maxLength: 100, pattern: "\\S" }), {
  minItems: 1,
  maxItems: 8,
  uniqueItems: true,
});
export const TaskPlan = Type.Object(
  {
    criteria: Type.Optional(
      Type.Array(
        Type.Object(
          {
            filename: Type.String({ minLength: 1, maxLength: 180, pattern: "\\S" }),
            reviewFocus: Type.Optional(
              Type.String({
                minLength: 1,
                maxLength: 300,
                pattern: "\\S",
                description: "仅在需要独立复核时声明正文质量要求，复核需用户确认。",
              }),
            ),
            contains: Type.Optional(terms),
            excludes: Type.Optional(terms),
          },
          { additionalProperties: false },
        ),
        {
          minItems: 1,
          maxItems: 12,
          description:
            "交付文件名与正文必须包含、不得包含的原文。仅依据用户要求制定，图片只填文件名。",
        },
      ),
    ),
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
export type TaskPlan = Static<typeof TaskPlan>;
const Review = Type.Array(
  Type.Object({
    filename: Type.String(),
    fileId: Type.Optional(Type.String()),
    passed: Type.Boolean(),
    detail: Type.String(),
  }),
);
export const Checkpoint = Type.Object(
  { ...TaskPlan.properties, review: Type.Optional(Review) },
  { additionalProperties: false },
);
export type Checkpoint = Static<typeof Checkpoint>;

export const CreateRunBody = Type.Object({
  noTools: Type.Optional(Type.Boolean()),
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

// Shared by directory preview, archive extraction and persisted skill validation.
export const skillResourceLimits = {
  count: 4096,
  bytes: 160 * 1024 * 1024,
  perFile: 1600000,
} as const;
export const binarySkillFile = /\.(png|jpe?g|webp|woff2|mp4)$/i;

export { recall } from "./recall.ts";
export { consolidate } from "./consolidate.ts";

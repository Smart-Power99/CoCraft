
export type Role = "owner" | "editor" | "viewer";

export type UserRef = {
  id: string;
  name: string;
};

export const reasoningEffortLabels = {
  none: "关闭",
  minimal: "极低",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最高",
} as const;

export type ReasoningEffort = keyof typeof reasoningEffortLabels;export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

export type FileRef = {
  id: string;
  mediaType: ImageMediaType;
  size: number;
  width: number;
  height: number;
  url: string;
};

export type PendingAttachment = FileRef & {
  previewUrl?: string;
};
export type Me = {
  id: string;
  name: string;
  isAdmin: boolean;
  skillPreferences: SkillPreferences;
  model: {
    source: "default" | "own";
    defaultAvailable: boolean;
    vision: boolean;
    userGatewayAllowed: boolean;
    reasoningEfforts?: ReasoningEffort[];
    own: {
      baseURL: string;
      chatModel: string;
      models: string[];
      hasApiKey: boolean;
      reasoningEffortsByModel?: Record<string, ReasoningEffort[]>;      vision: boolean;    } | null;
    quota: {
      used: number;
      limit: number;
      resetsAt: string;
    };
  };
};

export type Skill = {
  slug: string;
  name: string;
  description: string;
  version?: string | null;
  enabled?: boolean;
};

export type SkillPreferences = {
  disabled: string[];
  defaultSkill: string | null;
};
export type SkillPackage = Skill & { id: string; revision: string; enabled: boolean; source: "personal" | "room" | "approved" };
export type McpServer = { id: string; endpoint: string; roomId: string | null; revision: number; enabled: boolean;
  hasCredential: boolean; status: "ready" | "unchecked" | "disabled" | "unavailable"; checkedAt: string | null;
  tools: { name: string; description: string; risk: "read" | "write" }[] };

type RoomAgentBehavior = {
  instructions: string;
  replyMode: "automatic" | "mention";
  cooldownSeconds: number;
  temperature: number | null;
  maxOutputTokens: number | null;
  disabledSkills: string[];
  vision?: boolean;
  tools?: boolean;
  contextWindow?: number | null;
};

export type RoomAgentConfig = RoomAgentBehavior & {
  source: "default" | "custom";
  baseURL?: string;
  chatModel?: string;
  available: boolean;
  hasApiKey: boolean;
  platformModel: string | null;
};

export type UpdateRoomAgent = RoomAgentBehavior & (
  | { source: "default" }
  | { source: "custom"; baseURL: string; chatModel: string; apiKey?: string }
);

export type RoomSummary = {
  id: string;
  name: string;
  role: Role;
  memberCount: number;
  lastMessage: {
    kind: "user" | "ai" | "system";
    authorName: string | null;
    preview: string;
    createdAt: string;
  } | null;
  updatedAt: string;
  unread: boolean;
};

export type RoomDetail = {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
  privateChat?: boolean;
  aiConcurrency?: number;
  aiConcurrencyMax?: number;
};

export type ChatSummary = { id: string; name: string };
export type RoomOperation = {
  id: string;
  kind: "generate" | "revise" | "submit" | "adopt" | "unadopt" | "export" | "auto" | "undo" | "feedback" | "rename";
  status: AiStatus;
  text: string;
  author: string;
  error: string | null;
  sourceId: string | null;
  baseId: string | null;
  resultId: string | null;
  aiAssisted?: boolean;
};

export type VersionFeedback = { id: string; author: string; text: string; createdAt: string };
export type VersionChange = { baseTitle: string; added: number; removed: number };
export type RoomContribution = {
  id: string; versionId: string; title: string; author: string; createdAt: string;
  aiAssisted: boolean; kind: RoomOperation["kind"]; change: VersionChange | null; text?: string;
};

export type AutoPhase = "waiting" | "reading" | "thinking" | "writing";
export type RoomAutoStatus = "idle" | "pending" | "working" | "limit" | "unavailable";

export type RoomAuto = {
  enabled: boolean;
  status: RoomAutoStatus;
  phase: AutoPhase | null;
  messageIds: string[];
  likely: boolean;
  startedAt: string | null;
  workId: string | null;
};

export const DEFAULT_ROOM_AUTO: RoomAuto = {
  enabled: true,
  status: "idle",
  phase: null,
  messageIds: [],
  likely: false,
  startedAt: null,
  workId: null,
};

export type AutoPreviewBlockState = "same" | "new" | "changed" | "removed";

export type AutoPreviewBlock = {
  id: string;
  text: string;
  state: AutoPreviewBlockState;
};

export type AutoPreview = {
  workId: string | null;
  title: string;
  blocks: AutoPreviewBlock[];
  typingId: string | null;
};

export type AutoDoneOutcome = "changed" | "no_change" | "failed" | "cancelled";

export type AutoDoneEvent = {
  messageIds: string[];
  outcome: AutoDoneOutcome;
  versionId: string | null;
  title: string | null;
  summary: string | null;
};

export type RoomWorkVersion = {
  id: string;
  createdAt: string;
  author: string;
  origin: "auto" | "manual";
  adopted: boolean;
};

export const candidateLabels = { pending: "待采用", adopted: "已采用", declined: "未采用", withdrawn: "已撤回" } as const;
export type CandidateStatus = keyof typeof candidateLabels;
export type CandidatePage = { candidates: { id: string; title: string; author: string; createdAt: string;
  status: CandidateStatus; canWithdraw: boolean; canDecline: boolean }[]; nextBefore: number | null };
export type RoomWorkArtifact = {
  id: string;
  ownerId: string;
  scope: { visibility: "room"; roomId: string };
  runId: string | null;
  mimeType: string;
  checksum: string;
  size: number;
  createdAt: string;
  source: "room_run" | "workspace_draft" | "approved_tool" | "member" | "live_edit";
  publiclyShared: boolean;
  downloadUrl: string;
};

export type RoomWork = {
  candidateStatus?: CandidateStatus;
  attachments?: FileRef[];
  id: string;
  title: string;
  text: string;
  baseId: string | null;
  adopted: boolean;
  origin?: "auto" | "manual";
  author?: string;
  createdAt?: string;
  versions?: RoomWorkVersion[];
  autoUndo?: boolean;
  rootId?: string;
  headId: string | null;
  staleBase?: boolean;
  aiAssisted?: boolean;
  change?: VersionChange | null;
  feedback?: VersionFeedback[];
  artifact?: RoomWorkArtifact;
  quality?: { status: "passed" | "warning"; checks: Record<string, "passed" | "warning">; warnings: string[] };
  parentVersionId?: string | null;
  baseVersionId?: string | null;
  changeSummary?: { added: number; removed: number } | null;
  referenceVersions?: { id: string; title: string; author: string; createdAt: string }[];
  mergeSources?: { candidateVersionId: string; headVersionId: string; baseVersionId: string };
};

export type WorkMergeProposal = { candidateVersionId: string; headVersionId: string; baseVersionId: string } & (
  { supported: false; reason: string } | { supported: true; proposedText: string; conflictCount: number }
);

export type StageWork = {
  mimeType?: string;
  id: string;
  rootId: string;
  title: string;
  author: string;
  origin?: "auto" | "manual";
  adopted: boolean;
  preview: string;
  text?: string;
  createdAt?: string;
  adoptedAt?: string | null;
  adoptedBy?: string | null;
  versionCount?: number;
};

export type StageSnapshot = {
  creationEnabled?: boolean;
  works: StageWork[];
  pending: { id: string; title: string; author: string }[];
  goal?: RoomGoal;
  tasks?: BuildTask[];
};
export type BuildTaskStatus = "open" | "in_progress" | "needs_feedback" | "done" | "cancelled";
export type MyBuildTask = { id: string; title: string; status: BuildTaskStatus; roomId: string; roomName: string };
export type BuildTaskAction = "claim" | "release" | "join" | "leave" | "feedback" | "resume" | "complete" | "cancel" | "reopen";
export type BuildTaskLink =
  | { kind: "version"; id: string; title: string; author: string; origin: "auto" | "manual"; adopted: boolean;
      createdAt: string; linkedAt: string; linkedBy: string }
  | { kind: "run"; id: string; status: RunSnapshot["status"] | null; author: string; linkedAt: string; linkedBy: string };
export type BuildTask = {
  id: string;
  title: string;
  status: BuildTaskStatus;
  revision: number;
  createdBy: { id: string; name: string };
  assignee: { id: string; name: string } | null;
  participants: { id: string; name: string }[];
  base: { versionId: string; rootId: string; title: string } | null;
  links: BuildTaskLink[];
  createdAt: string;
  updatedAt: string;
};
export type RoomGoal = {
  revision: number;
  text: string;
  id?: string;
  editedBy?: { id: string; name: string };
  editedAt?: string;
};
export type RoomGoalSnapshot = { goal: RoomGoal; history: RoomGoal[]; nextBefore: number | null };
export type LiveWorkEdit = {
  rootId: string;
  baseId: string;
  author: string;
  line: number;
  section: string;
  preview: string;
};
export type LiveWorkSession = { id: string; title: string; text: string; baseId: string; revision: number };
export type RoomNotes = {
  latest: { status: AiStatus; error: string | null } | null;
  note: { text: string; sources: { id: string; author: string; text: string }[] } | null;
  confirmed: { id: string; text: string; work: boolean; confirmedBy?: string; confirmedAt?: string }[];
};

export type Member = {
  id: string;
  name: string;
  role: Role;
  joinedAt: string;
};

export type SystemEvent =
  | "room.created"
  | "room.renamed"
  | "room.goal_changed"
  | "task.created"
  | "task.changed"
  | "task.linked"
  | "room.updated"
  | "room.ai_concurrency_changed"
  | "member.joined"
  | "member.left"
  | "member.removed"
  | "member.role_changed"
  | "work.adopted"
  | "work.unadopted"
  | "work.submitted"
  | "artifact.created"
  | "artifact.updated"
  | "work.renamed"
  | "work.feedback"
  | "work.exported"
  | "work.auto"
  | "work.auto.undone"
  | "notes.confirmed"
  | "notes.unconfirmed";
export type AiStatus = "streaming" | "done" | "stopped" | "failed";
export type RunStatus = "CREATED" | "QUEUED" | "RUNNING" | "CANCELLING" | "SUSPENDED" | "COMPLETED" | "FAILED" | "CANCELLED";
export type FeedbackVote = "up" | "down";

export type ReplyBranches = { index: number; count: number; previousId: string | null; nextId: string | null };

export type AiProposal =
  | { kind: "notes" | "generate"; text: string }
  | { kind: "revise"; text: string; baseId: string; baseTitle: string };

export type MessageAutoMeta = {
  sourceMessages: string[];
  previousAdoptedId: string | null;
  workId: string;
  undone?: boolean;
};

export type VersionReference = { id: string; title: string };

export type Message = {
  id: string;
  roomId: string;
  seq: number;
  rev: number;
  kind: "user" | "ai" | "system";
  text: string;
  attachments: FileRef[];
  reasoning: string;
  reasoningMs: number | null;
  createdAt: string;
  updatedAt: string;
  author: UserRef | null;
  clientId: string | null;
  askAi: boolean;
  skill: string | null;
  replyTo: string | null;
  status: AiStatus | null;
  error: { code: string; message: string } | null;
  stoppedBy: UserRef | null;
  event: SystemEvent | null;
  branches?: ReplyBranches;
  auto?: MessageAutoMeta;
  data: (Record<string, unknown> & {
    execution?: "harness";
    runStatus?: RunStatus;
    runId?: string;
    workVersionId?: string;
    executionMetrics?: { path: "harness" | "legacy"; durationMs: number; firstTokenMs?: number; firstTextMs?: number; outputTokens?: number };
    reasoningStarted?: boolean;
    reasoningEffort?: ReasoningEffort;
    reasoningTokens?: number;
    guardrail?: "filtered" | "refused";
    feedback?: FeedbackVote;
    automatic?: boolean;
    proposal?: AiProposal;
    quotedVersion?: VersionReference;
    approval?: { by: UserRef; triggerId: string };
    sourceMessages?: string[];
    previousAdoptedId?: string | null;
    title?: string;
    summary?: string;
  }) | null;
  purpose?: "operation" | "notes";
};

export type Invite = {
  id: string;
  role: "editor" | "viewer";
  path: string;
  createdBy: UserRef;
  createdAt: string;
  expiresAt: string;
  uses: number;
};

export type InvitePreview = {
  status: "valid" | "expired" | "revoked" | "full";
  room: {
    name: string;
    memberCount: number;
  };
  inviter: string;
  role: "editor" | "viewer";
  expiresAt: string;
  alreadyMember: boolean;
  roomId: string | null;
};

export type GeneratedImage = { id: string; baseVersionId: string | null; url: string; mediaType: ImageMediaType; width: number; height: number };
export type ImageRequest = { prompt: string; referenceIds: string[]; size?: string; count: number };
export type ImageQuota = { used: number; limit: number; resetsAt: string };
export type ImageConfiguration = { modelId: string; maxCount: number; edit: boolean; sizes: string[]; quota: ImageQuota };
export type RunSnapshot = {
  toolProgress?: { id: string; status: "PENDING" | "RUNNING" | "COMPLETED" | "FAILED" | "DENIED" | "CANCELLED" | "UNKNOWN" }[];
  purpose?: "operation" | "notes";
  question?: string;
  imageQuota?: ImageQuota;
  imageUsage?: { requested: number; generated: number; costStatus: "unknown" };
  imageGeneration?: boolean;
  imageResults?: GeneratedImage[];
  imageStatus?: string;
  billingNotice?: string;
  error?: { code: string; message: string };
  runId: string;
  aiMessageId: string;
  messageId: string;
  sessionId: string;
  status: RunStatus;
  lastEventSeq: number;
  text: string;
  approvalId?: string;
  inputRequestId?: string;
  waitReason?: "approval" | "input" | "external" | "retry" | "budget";
  contextNotice?: { goalChanged?: boolean; versionChanged?: boolean; accessChanged?: boolean };
};

export type AgentPermission = "skills" | "resources" | "input" | "integrations";
export type AgentSettings = {
  instructions: string;
  modelId: string | null;
  maxOutputTokens: number | null;
  permissions?: AgentPermission[];
  revision: string | null;
};
export type TaskMemory = { text: string; enabled: boolean; revision: string | null };
export type RoomProgress = {
  roomId: string;
  revision: number;
  sharedGoal?: Pick<RoomGoal, "revision" | "text">;
  goals: { id: string; text: string }[];
  tasks: { id: string; sourceId: string; text: string; status: "pending" }[];
  adopted: { rootId: string; versionId: string; title: string }[];
  pendingCandidates: { id: string; rootId: string; title: string }[];
  contributions?: RoomContribution[];
  buildTasks?: BuildTask[];
};

export type RunApproval = {
  toolCallId: string;
  status: "pending" | "approved" | "denied" | "cancelled" | "expired";
  expiresAt: string;
  description?: string;
  resourceKind?: string;
  risk?: "read" | "write" | "external";
  effect?: string;
  action?: "publish" | "adopt";
  preview?: string;
};

type RunInputField = { key: string; label: string } & (
  { type: "text" | "boolean" } | { type: "choice"; options: string[] }
);

export type RunInput = {
  pending: boolean;
  request: { question: string; fields: RunInputField[] };
};

export type RunTask = Pick<RunSnapshot, "runId" | "aiMessageId" | "messageId" | "status" | "purpose" | "question" | "toolProgress" | "waitReason"> & { messageRevision?: number };

export type RoomSnapshotResponse = {
  room: RoomDetail;
  role: Role;
  members: Member[];
  messages: Message[];
  hasMore: boolean;
  rev: number;
  branchRevision?: number;
  runApi?: true;
  activeRuns?: RunSnapshot[];
  roomEventSeq?: number;
  adoptedVersions?: { rootId: string; versionId: string }[];
  auto?: RoomAuto;
  aiConcurrency?: number;
  aiConcurrencyMax?: number;
};

export type ChatBranch = Pick<RoomSnapshotResponse, "messages" | "hasMore" | "rev"> & {
  branchRevision: number;
  anchorId: string | null;};

export type UpdateModelPayload =
  | { source: "default" }
  | { source: "own" }
  | {
      source: "own";
      baseURL: string;
      chatModel: string;
      models: string[];
      reasoningEfforts?: ReasoningEffort[];
      activate: boolean;
      apiKey?: string;
      vision?: boolean;
    };

export type PendingMessage = {
  clientId: string;
  text: string;
  attachments: PendingAttachment[];
  askAi: boolean;
  skill: string | null;
  reasoningEffort?: ReasoningEffort;
  parentId?: string | null;
  baseVersionId?: string;
  quotedVersionId?: string;
  createdAt: string;
  state: "sending" | "failed";
};

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;

  constructor(status: number, code: string, message: string) {
    super(message);
    this.name = "ApiError";
    this.status = status;
    this.code = code;
  }
}

export function isApiError(error: unknown): error is ApiError {
  return error instanceof ApiError;
}

const VALID_AUTO_STATUSES = new Set<RoomAutoStatus>(["idle", "pending", "working", "limit", "unavailable"]);
const VALID_AUTO_PHASES = new Set<AutoPhase>(["waiting", "reading", "thinking", "writing"]);
const VALID_PREVIEW_STATES = new Set<AutoPreviewBlockState>(["same", "new", "changed", "removed"]);
const VALID_AUTO_OUTCOMES = new Set<AutoDoneOutcome>(["changed", "no_change", "failed", "cancelled"]);

function stringArray(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function normalizeRoomAuto(raw: unknown, fallback: RoomAuto = DEFAULT_ROOM_AUTO): RoomAuto {
  if (!raw || typeof raw !== "object") return fallback;
  const obj = raw as Record<string, unknown>;
  const source = obj.auto && typeof obj.auto === "object" ? (obj.auto as Record<string, unknown>) : obj;
  const enabled = typeof source.enabled === "boolean" ? source.enabled : fallback.enabled;
  const status: RoomAutoStatus =
    typeof source.status === "string" && VALID_AUTO_STATUSES.has(source.status as RoomAutoStatus)
      ? (source.status as RoomAutoStatus)
      : fallback.status;
  const active = status === "pending" || status === "working";
  const phase: AutoPhase | null =
    active && typeof source.phase === "string" && VALID_AUTO_PHASES.has(source.phase as AutoPhase)
      ? (source.phase as AutoPhase)
      : active
        ? status === "pending"
          ? "waiting"
          : "reading"
        : null;
  const messageIds = active ? stringArray(source.messageIds) : [];
  const likely = active && typeof source.likely === "boolean" ? source.likely : false;
  const startedAt = active && typeof source.startedAt === "string" && source.startedAt ? source.startedAt : null;
  const workId = typeof source.workId === "string" && source.workId ? source.workId : null;
  return { enabled, status, phase, messageIds, likely, startedAt, workId };
}

export function normalizeAutoPreview(raw: unknown): AutoPreview | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  const rawBlocks = Array.isArray(obj.blocks) ? obj.blocks : [];
  const blocks: AutoPreviewBlock[] = [];
  for (let i = 0; i < rawBlocks.length; i++) {
    const item = rawBlocks[i];
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    const id = typeof b.id === "string" && b.id ? b.id : `P${String(i + 1).padStart(7, "0")}`;
    const text = typeof b.text === "string" ? b.text : "";
    const state: AutoPreviewBlockState =
      typeof b.state === "string" && VALID_PREVIEW_STATES.has(b.state as AutoPreviewBlockState)
        ? (b.state as AutoPreviewBlockState)
        : "same";
    blocks.push({ id, text, state });
  }
  const workId = typeof obj.workId === "string" && obj.workId ? obj.workId : null;
  const title = typeof obj.title === "string" ? obj.title : "";
  const typingId = typeof obj.typingId === "string" && obj.typingId ? obj.typingId : null;
  return { workId, title, blocks, typingId };
}

export function normalizeAutoDone(raw: unknown): AutoDoneEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const obj = raw as Record<string, unknown>;
  if (typeof obj.outcome !== "string" || !VALID_AUTO_OUTCOMES.has(obj.outcome as AutoDoneOutcome)) {
    return null;
  }
  return {
    messageIds: stringArray(obj.messageIds),
    outcome: obj.outcome as AutoDoneOutcome,
    versionId: typeof obj.versionId === "string" && obj.versionId ? obj.versionId : null,
    title: typeof obj.title === "string" && obj.title ? obj.title : null,
    summary: typeof obj.summary === "string" && obj.summary ? obj.summary : null,
  };
}

export type PrivateDraft = { revision: number; baseId: string | null; text: string };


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
};

export type SkillPreferences = {
  disabled: string[];
  defaultSkill: string | null;
};

type RoomAgentBehavior = {
  instructions: string;
  replyMode: "automatic" | "mention";
  cooldownSeconds: number;
  temperature: number | null;
  maxOutputTokens: number | null;
  disabledSkills: string[];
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
  kind: "generate" | "revise" | "submit" | "adopt" | "unadopt" | "auto" | "undo" | "export";
  status: AiStatus;
  text: string;
  author: string;
  error: string | null;
  sourceId: string | null;
  baseId: string | null;
  resultId: string | null;
};
export type RoomWork = { id: string; title: string; text: string; baseId: string | null; adopted: boolean };
export type StageWork = Pick<RoomWork, "id" | "title" | "adopted"> & { rootId: string; author: string; preview: string };
export type StageSnapshot = {
  works: StageWork[];
  pending: { id: string; title: string; author: string }[];
};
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
  | "room.updated"
  | "room.ai_concurrency_changed"
  | "member.joined"
  | "member.left"
  | "member.removed"
  | "member.role_changed"
  | "work.adopted"
  | "work.unadopted"
  | "work.submitted"
  | "work.exported"
  | "work.auto"
  | "work.auto.undone"
  | "notes.confirmed"
  | "notes.unconfirmed";
export type AiStatus = "streaming" | "done" | "stopped" | "failed";
export type FeedbackVote = "up" | "down";

export type ReplyBranches = { index: number; count: number; previousId: string | null; nextId: string | null };

export type AiProposal =
  | { kind: "notes" | "generate"; text: string }
  | { kind: "revise"; text: string; baseId: string; baseTitle: string };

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
  data: (Record<string, unknown> & {
    reasoningStarted?: boolean;
    reasoningEffort?: ReasoningEffort;
    reasoningTokens?: number;
    guardrail?: "filtered" | "refused";
    feedback?: FeedbackVote;
    automatic?: boolean;
    proposal?: AiProposal;
    approval?: { by: UserRef; triggerId: string };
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

export type RoomSnapshotResponse = {
  room: RoomDetail;
  role: Role;
  members: Member[];
  messages: Message[];
  hasMore: boolean;
  rev: number;
  branchRevision?: number;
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

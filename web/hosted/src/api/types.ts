import type { Block } from "./artifacts";

export type Role = "owner" | "editor" | "viewer";

export type UserRef = {
  id: string;
  name: string;
};

export type ImageMediaType = "image/jpeg" | "image/png" | "image/webp" | "image/gif";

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
  model: {
    source: "default" | "own";
    defaultAvailable: boolean;
    vision: boolean;
    userGatewayAllowed: boolean;
    own: {
      baseURL: string;
      chatModel: string;
      hasApiKey: boolean;
      vision: boolean;
    } | null;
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

export type AutoStatus = "idle" | "pending" | "working" | "unavailable" | "limit";

export type AutoPhase = "waiting" | "reading" | "thinking" | "writing";

export type RoomAutoState = {
  enabled: boolean;
  status: AutoStatus;
  artifactId: string | null;
  phase: AutoPhase | null;
  messageIds: string[];
  likely: boolean;
  startedAt: string | null;
};

export type AutoDoneOutcome = "changed" | "no_change" | "failed" | "cancelled";

export type AutoDoneEvent = {
  messageIds: string[];
  outcome: AutoDoneOutcome;
  artifactId: string | null;
  versionId: string | null;
};

export type AutoPreviewEvent = {
  artifactId: string | null;
  baseVersionId: string | null;
  title: string;
  blocks: Block[];
  newIds: string[];
  changedIds: string[];
  removedIds: string[];
  typingId: string | null;
};

export const DEFAULT_ROOM_AUTO: RoomAutoState = {
  enabled: true,
  status: "idle",
  artifactId: null,
  phase: null,
  messageIds: [],
  likely: false,
  startedAt: null,
};

const AUTO_STATUSES = new Set<AutoStatus>(["idle", "pending", "working", "unavailable", "limit"]);
const AUTO_PHASES = new Set<AutoPhase>(["waiting", "reading", "thinking", "writing"]);
const AUTO_DONE_OUTCOMES = new Set<AutoDoneOutcome>(["changed", "no_change", "failed", "cancelled"]);
const BLOCK_TYPES = new Set<Block["type"]>([
  "heading",
  "paragraph",
  "list",
  "quote",
  "table",
  "code",
]);

function normalizeStringArray(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  return raw.filter((item): item is string => typeof item === "string" && item.length > 0);
}

export function normalizeRoomAuto(
  raw: unknown,
  fallback: RoomAutoState = DEFAULT_ROOM_AUTO,
): RoomAutoState {
  if (!raw || typeof raw !== "object") {
    return fallback;
  }
  const record = raw as Record<string, unknown>;
  const enabled = typeof record.enabled === "boolean" ? record.enabled : fallback.enabled;
  const status =
    typeof record.status === "string" && AUTO_STATUSES.has(record.status as AutoStatus)
      ? (record.status as AutoStatus)
      : fallback.status;
  const active = status === "pending" || status === "working";
  const artifactId =
    typeof record.artifactId === "string"
      ? record.artifactId
      : record.artifactId === null
        ? null
        : active
          ? fallback.artifactId
          : null;
  if (!active) {
    return {
      enabled,
      status,
      artifactId: null,
      phase: null,
      messageIds: [],
      likely: false,
      startedAt: null,
    };
  }
  const phase =
    typeof record.phase === "string" && AUTO_PHASES.has(record.phase as AutoPhase)
      ? (record.phase as AutoPhase)
      : record.phase === null
        ? null
        : status === "pending"
          ? "waiting"
          : null;
  const messageIds = "messageIds" in record ? normalizeStringArray(record.messageIds) : [];
  const likely = typeof record.likely === "boolean" ? record.likely : false;
  const startedAt =
    typeof record.startedAt === "string" && record.startedAt.length > 0 ? record.startedAt : null;
  return {
    enabled,
    status,
    artifactId,
    phase,
    messageIds,
    likely,
    startedAt,
  };
}

export function normalizeAutoDone(raw: unknown): AutoDoneEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (
    typeof record.outcome !== "string" ||
    !AUTO_DONE_OUTCOMES.has(record.outcome as AutoDoneOutcome)
  ) {
    return null;
  }
  return {
    messageIds: normalizeStringArray(record.messageIds),
    outcome: record.outcome as AutoDoneOutcome,
    artifactId: typeof record.artifactId === "string" ? record.artifactId : null,
    versionId: typeof record.versionId === "string" ? record.versionId : null,
  };
}

export function normalizeAutoPreview(raw: unknown): AutoPreviewEvent | null {
  if (!raw || typeof raw !== "object") return null;
  const record = raw as Record<string, unknown>;
  if (!Array.isArray(record.blocks)) return null;
  const blocks: Block[] = [];
  for (const item of record.blocks) {
    if (!item || typeof item !== "object") continue;
    const b = item as Record<string, unknown>;
    if (typeof b.id !== "string" || !b.id || typeof b.text !== "string") continue;
    const type: Block["type"] =
      typeof b.type === "string" && BLOCK_TYPES.has(b.type as Block["type"])
        ? (b.type as Block["type"])
        : "paragraph";
    blocks.push({ id: b.id, type, text: b.text });
  }
  return {
    artifactId: typeof record.artifactId === "string" ? record.artifactId : null,
    baseVersionId: typeof record.baseVersionId === "string" ? record.baseVersionId : null,
    title: typeof record.title === "string" ? record.title : "",
    blocks,
    newIds: normalizeStringArray(record.newIds),
    changedIds: normalizeStringArray(record.changedIds),
    removedIds: normalizeStringArray(record.removedIds),
    typingId: typeof record.typingId === "string" && record.typingId.length > 0 ? record.typingId : null,
  };
}

export type RoomDetail = {
  id: string;
  name: string;
  ownerId: string;
  createdAt: string;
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
  | "room.auto_organize"
  | "room.auto_organize_changed"
  | "member.joined"
  | "member.left"
  | "member.removed"
  | "member.role_changed"
  | "artifact.created"
  | "artifact.version"
  | "artifact.reverted"
  | "artifact.auto";

export type AiStatus = "streaming" | "done" | "stopped" | "failed";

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
  data: Record<string, unknown> | null;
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
  auto?: Partial<RoomAutoState>;
};

export type UpdateModelPayload =
  | { source: "default" }
  | {
      source: "own";
      baseURL: string;
      chatModel: string;
      apiKey?: string;
      vision?: boolean;
    };

export type PendingMessage = {
  clientId: string;
  text: string;
  attachments: PendingAttachment[];
  askAi: boolean;
  skill: string | null;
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

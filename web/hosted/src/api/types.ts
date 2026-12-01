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
  | "member.joined"
  | "member.left"
  | "member.removed"
  | "member.role_changed"
  | "artifact.created"
  | "artifact.version"
  | "artifact.reverted";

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

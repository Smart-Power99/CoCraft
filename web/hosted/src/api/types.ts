export type Role = "owner" | "editor" | "viewer";

export type UserRef = {
  id: string;
  name: string;
};

export type Me = {
  id: string;
  name: string;
  isAdmin: boolean;
  skillPreferences: SkillPreferences;
  model: {
    source: "default" | "own";
    defaultAvailable: boolean;
    userGatewayAllowed: boolean;
    own: {
      baseURL: string;
      chatModel: string;
      models: string[];
      hasApiKey: boolean;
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
};

export type ChatSummary = { id: string; name: string };
export type RoomOperation = {
  id: string;
  kind: "generate" | "revise" | "submit" | "adopt" | "export";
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
  confirmed: { id: string; text: string; work: boolean }[];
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
  | "work.adopted"
  | "work.submitted"
  | "work.exported"
  | "notes.confirmed";

export type AiStatus = "streaming" | "done" | "stopped" | "failed";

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
  data: (Record<string, unknown> & {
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
};

export type UpdateModelPayload =
  | { source: "default" }
  | { source: "own" }
  | {
      source: "own";
      baseURL: string;
      chatModel: string;
      models: string[];
      activate: boolean;
      apiKey?: string;
    };

export type PendingMessage = {
  clientId: string;
  text: string;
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

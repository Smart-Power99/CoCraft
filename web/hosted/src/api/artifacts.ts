import { ApiError, type Role, type UserRef } from "./types";

export type BlockType = "heading" | "paragraph" | "list" | "quote" | "table" | "code";
export type Block = { id: string; type: BlockType; text: string };
export type ChangeStats = { added: number; removed: number; changed: number };

export type ArtifactSummary = {
  id: string;
  roomId: string;
  kind: "doc";
  title: string;
  head: Pick<VersionSummary, "id" | "n" | "createdAt" | "author" | "authorKind">;
  createdBy: UserRef;
  updatedAt: string;
};

export type VersionOrigin = "push" | "merge" | "revert" | "undo" | "auto" | "create" | "rename";

export type VersionSummary = {
  id: string;
  n: number;
  parentId: string | null;
  title: string;
  authorKind: "user" | "ai";
  author: UserRef | null;
  message: string;
  stats: ChangeStats;
  merged: boolean;
  revertedFrom: number | null;
  origin?: VersionOrigin;
  sourceMessages?: string[];
  createdAt: string;
};

export type ArtifactAutoEventData = {
  artifactId: string;
  versionId: string;
  n: number;
  summary: string;
  stats: ChangeStats;
  messageIds: string[];
  created: boolean;
};

export type Version = VersionSummary & { blocks: Block[] };

export type DraftSummary = {
  userId: string;
  name: string;
  baseN: number;
  rev: number;
  changed: number;
  updatedAt: string;
};

export type Draft = DraftSummary & { baseVersionId: string; title: string; blocks: Block[] };
export type DraftInput = Pick<Draft, "baseVersionId" | "title" | "blocks">;

export type StageView = "head" | "draft" | `draft:${string}` | `version:${number}`;
export type PresenceInput = {
  artifactId: string | null;
  view: StageView;
  blockId: string | null;
  activity: "viewing" | "editing" | "ai";
};
export type Presence = PresenceInput & { userId: string; name: string; at: string };
export type PresenceEvent = Presence | { userId: string; activity: "gone" };
export type DraftEvent = Pick<DraftSummary, "userId" | "rev" | "baseN" | "changed"> & {
  artifactId: string;
};

export type Conflict = {
  blockId: string;
  kind: "both_changed" | "changed_deleted" | "deleted_changed";
  base: Block | null;
  mine: Block | null;
  theirs: Block | null;
};

export type MergeText = Pick<Block, "type" | "text">;
export type Resolution = "mine" | "theirs" | MergeText;
export type Resolutions = Record<string, Resolution>;

export type DiffEntry = {
  id: string;
  status: "added" | "removed" | "changed" | "moved" | "same";
  from: Block | null;
  to: Block | null;
};
export type DiffRef = `v${number}` | "head" | "draft" | `draft:${string}`;
export type ArtifactDiff = { from: VersionSummary | null; entries: DiffEntry[]; stats: ChangeStats };

export type BlockAuthor = {
  id: string;
  author: UserRef | null;
  authorKind: VersionSummary["authorKind"];
  n: number;
  at: string;
};

export type ArtifactSnapshot = {
  artifact: ArtifactSummary;
  head: Version;
  myDraft: Draft | null;
  drafts: DraftSummary[];
  proposals: unknown[];
  presence: Presence[];
  role: Role;
};

export class ArtifactConflictError extends ApiError {
  constructor(
    message: string,
    readonly conflicts: Conflict[],
    readonly head: VersionSummary,
  ) {
    super(409, "conflict", message);
    this.name = "ArtifactConflictError";
  }
}

type RequestOptions = {
  method?: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
  body?: unknown;
  signal?: AbortSignal;
};

async function request<T>(
  path: string,
  { method = "GET", body, signal }: RequestOptions = {},
): Promise<T> {
  const write = method !== "GET";
  let response: Response;
  try {
    response = await fetch(path, {
      method,
      credentials: "same-origin",
      signal,
      headers: write ? { "Content-Type": "application/json" } : undefined,
      body: write ? JSON.stringify(body ?? {}) : undefined,
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new ApiError(0, "network_error", "网络连接失败，请检查网络后重试。");
  }

  if (response.status === 204) return undefined as T;
  const payload = response.headers.get("content-type")?.includes("application/json")
    ? await response.json().catch(() => null)
    : null;
  if (response.ok) return payload as T;

  const code = typeof payload?.error?.code === "string" ? payload.error.code : `http_${response.status}`;
  const message =
    typeof payload?.error?.message === "string" && payload.error.message.trim()
      ? payload.error.message
      : `请求失败（HTTP ${response.status}）。`;
  if (
    response.status === 409 &&
    code === "conflict" &&
    Array.isArray(payload?.conflicts) &&
    payload?.head
  ) {
    throw new ArtifactConflictError(message, payload.conflicts, payload.head);
  }
  throw new ApiError(response.status, code, message);
}

const roomPath = (id: string) => `/api/rooms/${encodeURIComponent(id)}`;
const artifactPath = (id: string) => `/api/artifacts/${encodeURIComponent(id)}`;

function queryString(query: Record<string, string | number | undefined>): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) {
    if (value !== undefined) params.set(key, String(value));
  }
  const text = params.toString();
  return text ? `?${text}` : "";
}

type PushResponse = { version: VersionSummary; merged: boolean };

export const artifactsApi = {
  list(roomId: string, signal?: AbortSignal) {
    return request<{ artifacts: ArtifactSummary[] }>(`${roomPath(roomId)}/artifacts`, { signal });
  },
  create(roomId: string, body: { title: string; source: "empty" }) {
    return request<{ artifact: ArtifactSummary; proposal: null }>(
      `${roomPath(roomId)}/artifacts`,
      { method: "POST", body },
    );
  },
  get(id: string, signal?: AbortSignal) {
    return request<ArtifactSnapshot>(artifactPath(id), { signal });
  },
  rename(id: string, title: string) {
    return request<{ artifact: ArtifactSummary }>(artifactPath(id), {
      method: "PATCH",
      body: { title },
    });
  },
  listVersions(id: string, options: { before?: number; limit?: number } = {}, signal?: AbortSignal) {
    return request<{ versions: VersionSummary[]; hasMore: boolean }>(
      `${artifactPath(id)}/versions${queryString(options)}`,
      { signal },
    );
  },
  getVersion(id: string, n: number, signal?: AbortSignal) {
    return request<{ version: Version }>(`${artifactPath(id)}/versions/${n}`, { signal });
  },
  getDiff(id: string, to: DiffRef, from?: DiffRef, signal?: AbortSignal) {
    return request<ArtifactDiff>(
      `${artifactPath(id)}/diff${queryString({ from, to })}`,
      { signal },
    );
  },
  getBlame(id: string, signal?: AbortSignal) {
    return request<{ n: number; blocks: BlockAuthor[] }>(`${artifactPath(id)}/blame`, { signal });
  },
  revert(id: string, n: number) {
    return request<{ version: VersionSummary }>(`${artifactPath(id)}/revert`, {
      method: "POST",
      body: { n },
    });
  },
  undo(id: string, n: number, resolutions?: Resolutions) {
    return request<{ version: VersionSummary }>(`${artifactPath(id)}/versions/${n}/undo`, {
      method: "POST",
      body: resolutions ? { resolutions } : {},
    });
  },
  saveDraft(id: string, body: DraftInput) {
    return request<{ draft: DraftSummary }>(`${artifactPath(id)}/draft`, {
      method: "PUT",
      body,
    });
  },
  discardDraft(id: string) {
    return request<void>(`${artifactPath(id)}/draft`, { method: "DELETE" });
  },
  getDraft(id: string, userId: string, signal?: AbortSignal) {
    return request<{ draft: Draft }>(
      `${artifactPath(id)}/drafts/${encodeURIComponent(userId)}`,
      { signal },
    );
  },
  push(id: string, body: { expectedHead: string; message?: string; resolutions?: Resolutions }) {
    return request<PushResponse>(`${artifactPath(id)}/push`, { method: "POST", body });
  },
  rebase(id: string, resolutions?: Resolutions) {
    return request<{ draft: Draft }>(`${artifactPath(id)}/rebase`, {
      method: "POST",
      body: { resolutions },
    });
  },
  postPresence(roomId: string, body: PresenceInput) {
    return request<void>(`${roomPath(roomId)}/presence`, { method: "POST", body });
  },
};

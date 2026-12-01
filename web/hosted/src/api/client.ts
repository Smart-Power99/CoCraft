import {
  ApiError,
  type FileRef,
  type ImageMediaType,
  type Invite,
  type InvitePreview,
  type Me,
  type Member,
  type Message,
  type RoomAutoState,
  type RoomDetail,
  type RoomSnapshotResponse,
  type RoomSummary,
  type Skill,
  type UpdateModelPayload,
} from "./types";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type RequestOptions = {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
};

async function request<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const method = options.method ?? "GET";
  const isWrite = method !== "GET";
  const headers: Record<string, string> = {};
  if (isWrite) {
    headers["Content-Type"] = "application/json";
  }

  let response: Response;
  try {
    response = await fetch(path, {
      method,
      headers,
      credentials: "same-origin",
      signal: options.signal,
      body: isWrite ? JSON.stringify(options.body ?? {}) : undefined,
    });
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    throw new ApiError(0, "network_error", "网络连接失败，请检查网络后重试。");
  }

  if (response.status === 204) {
    return undefined as T;
  }

  const contentType = response.headers.get("content-type") ?? "";
  let parsed: unknown = null;
  if (contentType.includes("application/json")) {
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
  }

  if (!response.ok) {
    throw parseErrorPayload(response.status, parsed);
  }

  return parsed as T;
}

function defaultMessageForStatus(status: number): string {
  if (status === 401) return "登录已过期，请重新登录。";
  if (status === 403) return "当前没有权限执行这个操作。";
  if (status === 404) return "找不到对应的内容。";
  if (status === 413) return "图片体积超过上传上限。";
  if (status === 415) return "仅支持 JPEG、PNG、WebP 和 GIF 图片。";
  if (status === 429) return "操作太频繁，请稍后再试。";
  if (status >= 500) return "服务器暂时出错，请稍后再试。";
  return `请求失败（HTTP ${status}）。`;
}

function parseErrorPayload(status: number, parsed: unknown): ApiError {
  const errObj =
    parsed &&
    typeof parsed === "object" &&
    "error" in parsed &&
    parsed.error &&
    typeof parsed.error === "object"
      ? (parsed.error as { code?: unknown; message?: unknown })
      : null;
  const code = typeof errObj?.code === "string" ? errObj.code : `http_${status}`;
  const message =
    typeof errObj?.message === "string" && errObj.message.trim()
      ? errObj.message
      : defaultMessageForStatus(status);
  return new ApiError(status, code, message);
}

type UploadOptions = {
  signal?: AbortSignal;
  onProgress?: (percent: number) => void;
};

function uploadRawImage(
  path: string,
  blob: Blob,
  mediaType: ImageMediaType,
  options: UploadOptions = {},
): Promise<{ file: FileRef }> {
  const { signal, onProgress } = options;
  if (signal?.aborted) {
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }

  return new Promise<{ file: FileRef }>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    let settled = false;

    const cleanup = () => {
      signal?.removeEventListener("abort", handleAbort);
    };

    const failWith = (error: unknown) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };

    const handleAbort = () => {
      xhr.abort();
      failWith(new DOMException("Aborted", "AbortError"));
    };

    signal?.addEventListener("abort", handleAbort, { once: true });

    xhr.open("POST", path, true);
    xhr.setRequestHeader("Content-Type", mediaType);

    xhr.upload.onprogress = (event) => {
      if (settled || !event.lengthComputable || event.total <= 0) return;
      const pct = Math.min(99, Math.max(0, Math.round((event.loaded / event.total) * 100)));
      onProgress?.(pct);
    };

    xhr.onload = () => {
      if (settled) return;
      settled = true;
      cleanup();

      let parsed: unknown = null;
      if (xhr.responseText) {
        try {
          parsed = JSON.parse(xhr.responseText);
        } catch {
          parsed = null;
        }
      }

      if (xhr.status >= 200 && xhr.status < 300) {
        if (parsed && typeof parsed === "object" && "file" in parsed) {
          onProgress?.(100);
          resolve(parsed as { file: FileRef });
          return;
        }
        reject(new ApiError(xhr.status, "invalid_response", "上传响应格式异常，请重试。"));
        return;
      }

      reject(parseErrorPayload(xhr.status, parsed));
    };

    xhr.onerror = () => {
      failWith(new ApiError(0, "network_error", "网络连接失败，请检查网络后重试。"));
    };

    xhr.onabort = () => {
      failWith(new DOMException("Aborted", "AbortError"));
    };

    xhr.send(blob);
  });
}

export const api = {
  getHealth(): Promise<{ ok: boolean }> {
    return request("/api/health");
  },

  getSetup(): Promise<{ needsSetup: boolean }> {
    return request("/api/setup");
  },

  postSetup(payload: { code: string; nickname: string; password: string }): Promise<{ me: Me }> {
    return request("/api/setup", { method: "POST", body: payload });
  },

  login(payload: { nickname: string; password: string }): Promise<{ me: Me }> {
    return request("/api/session", { method: "POST", body: payload });
  },

  logout(): Promise<void> {
    return request("/api/session", { method: "DELETE", body: {} });
  },

  getMe(): Promise<{ me: Me }> {
    return request("/api/me");
  },

  updateNickname(nickname: string): Promise<{ me: Me }> {
    return request("/api/me", { method: "PATCH", body: { nickname } });
  },

  updatePassword(payload: { currentPassword: string; newPassword: string }): Promise<void> {
    return request("/api/me/password", { method: "PUT", body: payload });
  },

  updateModel(payload: UpdateModelPayload): Promise<{ me: Me }> {
    return request("/api/me/model", { method: "PUT", body: payload });
  },

  checkModel(payload: { baseURL: string; apiKey?: string }): Promise<{ models: string[] }> {
    return request("/api/me/model/check", { method: "POST", body: payload });
  },

  getSkills(): Promise<{ skills: Skill[] }> {
    return request("/api/skills");
  },

  getRooms(): Promise<{ rooms: RoomSummary[] }> {
    return request("/api/rooms");
  },

  createRoom(name: string): Promise<{ room: RoomSummary }> {
    return request("/api/rooms", { method: "POST", body: { name } });
  },

  getRoom(id: string, signal?: AbortSignal): Promise<RoomSnapshotResponse> {
    return request(`/api/rooms/${encodeURIComponent(id)}`, { signal });
  },

  renameRoom(id: string, name: string): Promise<{ room: RoomDetail }> {
    return request(`/api/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { name },
    });
  },

  updateRoomAutoOrganize(
    id: string,
    autoOrganize: boolean,
  ): Promise<{ room?: RoomDetail; auto?: RoomAutoState }> {
    return request(`/api/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: { autoOrganize },
    });
  },

  getRoomMessages(
    id: string,
    before: number,
    limit = 50,
  ): Promise<{ messages: Message[]; hasMore: boolean }> {
    const query = new URLSearchParams({
      before: String(before),
      limit: String(limit),
    });
    return request(`/api/rooms/${encodeURIComponent(id)}/messages?${query.toString()}`);
  },

  postRoomMessage(
    id: string,
    payload: {
      clientId: string;
      text?: string;
      attachments?: string[];
      askAi?: boolean;
      skill?: string;
    },
  ): Promise<{ message: Message; aiMessage: Message | null }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: payload,
    });
  },

  uploadRoomImage(
    roomId: string,
    blob: Blob,
    mediaType: ImageMediaType,
    options?: UploadOptions,
  ): Promise<{ file: FileRef }> {
    return uploadRawImage(
      `/api/rooms/${encodeURIComponent(roomId)}/uploads`,
      blob,
      mediaType,
      options,
    );
  },

  markRoomRead(id: string, seq: number): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/read`, {
      method: "POST",
      body: { seq },
    });
  },

  stopAi(roomId: string, messageId: string): Promise<Record<string, never>> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/ai/${encodeURIComponent(messageId)}/stop`,
      { method: "POST", body: {} },
    );
  },

  retryAi(roomId: string, messageId: string): Promise<{ aiMessage: Message }> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/ai/${encodeURIComponent(messageId)}/retry`,
      { method: "POST", body: {} },
    );
  },

  updateMemberRole(
    roomId: string,
    userId: string,
    role: "editor" | "viewer",
  ): Promise<{ member: Member }> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
      { method: "PATCH", body: { role } },
    );
  },

  removeMember(roomId: string, userId: string): Promise<void> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/members/${encodeURIComponent(userId)}`,
      { method: "DELETE", body: {} },
    );
  },

  getRoomInvites(roomId: string): Promise<{ invites: Invite[] }> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/invites`);
  },

  createRoomInvite(
    roomId: string,
    payload: { role: "editor" | "viewer"; expiresIn: "1d" | "7d" | "30d" },
  ): Promise<{ invite: Invite }> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/invites`, {
      method: "POST",
      body: payload,
    });
  },

  revokeRoomInvite(roomId: string, inviteId: string): Promise<void> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/invites/${encodeURIComponent(inviteId)}`,
      { method: "DELETE", body: {} },
    );
  },

  getInvitePreview(token: string): Promise<{ invite: InvitePreview }> {
    return request(`/api/invites/${encodeURIComponent(token)}`);
  },

  acceptInvite(token: string): Promise<{ roomId: string }> {
    return request(`/api/invites/${encodeURIComponent(token)}/accept`, {
      method: "POST",
      body: {},
    });
  },

  registerViaInvite(
    token: string,
    payload: { nickname: string; password: string },
  ): Promise<{ roomId: string; me: Me }> {
    return request(`/api/invites/${encodeURIComponent(token)}/register`, {
      method: "POST",
      body: payload,
    });
  },
};

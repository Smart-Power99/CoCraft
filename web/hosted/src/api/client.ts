import {
  ApiError,
  type ImageRequest, type ImageConfiguration,
  type AgentSettings,
  type TaskMemory,
  type ChatBranch,
  type ChatSummary,
  type FileRef,
  type ImageMediaType,  type Invite,
  type InvitePreview,
  type FeedbackVote,
  type Me,
  type Member,
  type Message,
  type MyBuildTask,
  type ReasoningEffort,
  type RoomDetail,
  type RoomGoal,
  type BuildTask,
  type BuildTaskAction,
  type RoomGoalSnapshot,
  type RoomAuto,
  type RoomAgentConfig,
  type RoomSnapshotResponse,
  type RunApproval,
  type RunInput,
  type RunSnapshot,
  type RoomSummary,
  type RoomNotes,
  type RoomProgress,
  type CandidatePage,
  type RoomOperation,
  type RoomWork,
  type WorkMergeProposal,
  type PrivateDraft,
  type LiveWorkSession,
  type StageSnapshot,
  type Skill,
  type SkillPackage,
  type McpServer,
  type SkillPreferences,
  type UpdateModelPayload,
  type UpdateRoomAgent,
} from "./types";

type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

type RequestOptions = {
  method?: HttpMethod;
  body?: unknown;
  signal?: AbortSignal;
};

type MessageInput = {
  clientId: string;
  text?: string;
  attachments?: string[];
  askAi?: boolean;
  skill?: string;
  reasoningEffort?: ReasoningEffort;
  parentId?: string | null;
  baseVersionId?: string;
  quotedVersionId?: string;
  image?: ImageRequest;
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

function skillPackagePath(scope: SkillPackage["source"], roomId?: string, id?: string) {
  return `/api/skill-packages/${scope}${id ? `/${encodeURIComponent(id)}` : ""}${roomId ? `?roomId=${encodeURIComponent(roomId)}` : ""}`;
}

function mcpPath(roomId?: string, id?: string, refresh = false) {
  return `/api/mcp/servers${id ? `/${encodeURIComponent(id)}` : ""}${refresh ? "/refresh" : ""}${roomId ? `?roomId=${encodeURIComponent(roomId)}` : ""}`;
}

export const api = {
  imageConfiguration(signal?: AbortSignal): Promise<{ image: ImageConfiguration | null }> {
    return request("/api/image-config", { signal });
  },
  imageRuns(sessionId: string, signal?: AbortSignal): Promise<{ runs: RunSnapshot[] }> {
    return request(`/api/agent/runs?sessionId=${encodeURIComponent(sessionId)}`, { signal });
  },
  publishImage(id: string, input: { roomId: string; clientId: string; baseId: string | null }): Promise<{ id: string }> {
    return request(`/api/image-assets/${encodeURIComponent(id)}/publish`, { method: "POST", body: input });
  },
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

  getAgentSettings(kind: "chat" | "workspace", signal: AbortSignal): Promise<AgentSettings> {
    return request(`/api/me/agents/${kind}`, { signal });
  },

  saveAgentSettings(kind: "chat" | "workspace", { revision, ...settings }: AgentSettings): Promise<AgentSettings> {
    return request(`/api/me/agents/${kind}`, { method: "PUT", body: { ...settings, expectedRevision: revision } });
  },

  getTaskMemory(sessionId: string, signal: AbortSignal): Promise<TaskMemory> {
    return request(`/api/rooms/${encodeURIComponent(sessionId)}/context/memory`, { signal });
  },

  saveTaskMemory(sessionId: string, { revision, ...memory }: TaskMemory): Promise<TaskMemory> {
    return request(`/api/rooms/${encodeURIComponent(sessionId)}/context/memory`,
      { method: "PUT", body: { ...memory, expectedRevision: revision } });
  },

  clearTaskMemory(sessionId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(sessionId)}/context/memory`, { method: "DELETE" });
  },

  getRoomAgent(signal: AbortSignal): Promise<RoomAgentConfig> {
    return request("/api/admin/room-agent", { signal });
  },

  updateRoomAgent(payload: UpdateRoomAgent): Promise<RoomAgentConfig> {
    return request("/api/admin/room-agent", { method: "PUT", body: payload });
  },

  getSkills(roomId?: string, signal?: AbortSignal): Promise<{ skills: Skill[]; managed?: true }> {
    return request(`/api/skills${roomId ? `?roomId=${encodeURIComponent(roomId)}` : ""}`, { signal });
  },

  skillPackages(scope: SkillPackage["source"], roomId?: string, signal?: AbortSignal): Promise<{ packages: SkillPackage[] }> {
    return request(skillPackagePath(scope, roomId), { signal });
  },

  saveSkillPackage(scope: SkillPackage["source"], roomId: string | undefined, id: string | undefined,
    input: { document: string; references: Record<string, string>; expectedRevision: string | null }): Promise<{ package: SkillPackage }> {
    return request(skillPackagePath(scope, roomId, id), { method: id ? "PUT" : "POST", body: input });
  },

  setSkillPackage(scope: SkillPackage["source"], roomId: string | undefined, item: SkillPackage, enabled: boolean): Promise<{ package: SkillPackage }> {
    return request(skillPackagePath(scope, roomId, item.id), { method: "PATCH", body: { enabled, expectedRevision: item.revision } });
  },

  removeSkillPackage(scope: SkillPackage["source"], roomId: string | undefined, item: SkillPackage): Promise<void> {
    return request(skillPackagePath(scope, roomId, item.id), { method: "DELETE", body: { expectedRevision: item.revision } });
  },

  mcpServers(roomId?: string, signal?: AbortSignal): Promise<{ servers: McpServer[] }> {
    return request(mcpPath(roomId), { signal });
  },

  saveMcpServer(roomId: string | undefined, id: string | undefined, input: { endpoint: string; enabled: boolean;
    expectedRevision: number | null; credential?: string | null }): Promise<{ server: McpServer }> {
    return request(mcpPath(roomId, id), { method: id ? "PUT" : "POST", body: input });
  },

  refreshMcpServer(roomId: string | undefined, item: McpServer): Promise<{ server: McpServer }> {
    return request(mcpPath(roomId, item.id, true), { method: "POST", body: { expectedRevision: item.revision } });
  },

  updateSkillPreferences(payload: SkillPreferences): Promise<{ me: Me }> {
    return request("/api/me/skills", { method: "PUT", body: payload });
  },

  getRooms(): Promise<{ rooms: RoomSummary[] }> {
    return request("/api/rooms");
  },

  createRoom(name: string, goal?: string): Promise<{ room: RoomSummary }> {
    return request("/api/rooms", { method: "POST", body: { name, goal } });
  },

  getRoom(id: string, signal?: AbortSignal): Promise<RoomSnapshotResponse> {
    return request(`/api/rooms/${encodeURIComponent(id)}`, { signal });
  },

  getChats(signal?: AbortSignal): Promise<{ chats: ChatSummary[] }> {
    return request("/api/me/chats", { signal });
  },

  createChat(): Promise<{ chat: ChatSummary }> {
    return request("/api/me/chats", { method: "POST" });
  },

  getOperations(id: string, signal: AbortSignal): Promise<{ operations: RoomOperation[] }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/operations`, { signal });
  },

  getStage(id: string, signal: AbortSignal): Promise<StageSnapshot> {
    return request(`/api/rooms/${encodeURIComponent(id)}/stage`, { signal });
  },

  getRoomGoal(id: string, signal?: AbortSignal, before?: number): Promise<RoomGoalSnapshot> {
    const query = before === undefined ? "" : `?before=${before}`;
    return request(`/api/rooms/${encodeURIComponent(id)}/goal${query}`, { signal });
  },

  saveRoomGoal(id: string, text: string, expectedRevision: number): Promise<{ goal: RoomGoal }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/goal`, { method: "PATCH", body: { text, expectedRevision } });
  },

  createTask(id: string, input: { clientId: string; title: string; baseVersionId?: string; claim?: boolean }): Promise<{ task: BuildTask }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/tasks`, { method: "POST", body: input });
  },

  getMyTasks(signal: AbortSignal): Promise<{ tasks: MyBuildTask[] }> {
    return request("/api/me/tasks", { signal });
  },

  getTask(id: string, taskId: string, signal: AbortSignal): Promise<{ task: BuildTask }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(taskId)}`, { signal });
  },

  taskCommand(id: string, task: Pick<BuildTask, "id" | "revision">, action: BuildTaskAction): Promise<{ task: BuildTask }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(task.id)}/commands`,
      { method: "POST", body: { action, expectedRevision: task.revision } });
  },

  linkTask(id: string, task: Pick<BuildTask, "id" | "revision">, kind: "version" | "run", targetId: string): Promise<{ task: BuildTask }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/tasks/${encodeURIComponent(task.id)}/links`,
      { method: "POST", body: { kind, id: targetId, expectedRevision: task.revision } });
  },

  setAuto(id: string, enabled: boolean): Promise<RoomAuto> {
    return request(`/api/rooms/${encodeURIComponent(id)}/auto`, {
      method: "PUT",
      body: { enabled },
    });
  },

  undoAuto(id: string, versionId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/auto/undo`, {
      method: "POST",
      body: { versionId },
    });
  },

  getCandidates(roomId: string, before: number | undefined, signal: AbortSignal): Promise<CandidatePage> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/candidates${before ? `?before=${before}` : ""}`, { signal });
  },

  decideCandidate(roomId: string, id: string, status: "withdrawn" | "declined"): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/candidates/${encodeURIComponent(id)}`, { method: "PATCH", body: { status } });
  },

  getWorkbench(id: string, signal: AbortSignal): Promise<{ chat: { id: string } | null; draft?: PrivateDraft }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/workbench`, { signal });
  },

  openWorkbench(id: string, signal?: AbortSignal): Promise<{ chat: { id: string }; draft?: PrivateDraft }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/workbench`, { method: "POST", signal });
  },

  savePrivateDraft(id: string, body: PrivateDraft): Promise<PrivateDraft> {
    return request(`/api/rooms/${encodeURIComponent(id)}/workbench/draft`, { method: "PUT", body });
  },

  submitWorkbenchDraft(id: string, body: { clientId: string; draftId?: string; text?: string; baseId?: string; imageIds?: string[] }): Promise<{ id: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works`, { method: "POST", body });
  },

  contributeVersion(id: string, body: { clientId: string; text: string; baseId?: string; referenceVersionIds?: string[] }): Promise<{ id: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works`, { method: "POST", body: { ...body, direct: true } });
  },

  leaveVersionFeedback(id: string, versionId: string, body: { clientId: string; text: string }): Promise<{ id: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/feedback`,
      { method: "POST", body });
  },

  startLiveEdit(id: string, body: { id: string; baseId: string }): Promise<LiveWorkSession> {
    return request(`/api/rooms/${encodeURIComponent(id)}/live-edits`, { method: "POST", body });
  },

  updateLiveEdit(id: string, editId: string, body: { text: string; cursor: number; revision: number }): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/live-edits/${encodeURIComponent(editId)}`, { method: "PATCH", body });
  },

  closeLiveEdit(id: string, editId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/live-edits/${encodeURIComponent(editId)}`, { method: "DELETE" });
  },

  publishLiveEdit(id: string, editId: string, body: { text: string; clientId: string }): Promise<{ id: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/live-edits/${encodeURIComponent(editId)}/publish`, { method: "POST", body });
  },

  startOperation(id: string, body: { clientId: string; text: string; sourceId?: string; baseId?: string;
    discussionThroughId?: string; format?: "html" | "markdown"; referenceVersionIds?: string[] }) {
    return request(`/api/rooms/${encodeURIComponent(id)}/operations`, { method: "POST", body });
  },

  approveAiProposal(id: string, messageId: string): Promise<{ message: Message }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/ai-proposals/approve`, {
      method: "POST", body: { messageId },
    });
  },

  getNotes(id: string, signal: AbortSignal): Promise<RoomNotes> {
    return request(`/api/rooms/${encodeURIComponent(id)}/notes`, { signal });
  },

  getRoomProgress(id: string, signal: AbortSignal): Promise<RoomProgress> {
    return request(`/api/rooms/${encodeURIComponent(id)}/progress`, { signal });
  },

  updateNotes(id: string, clientId: string) {
    return request(`/api/rooms/${encodeURIComponent(id)}/notes`, { method: "POST", body: { clientId } });
  },

  getSource(id: string, messageId: string, signal: AbortSignal): Promise<Message> {
    return request(`/api/rooms/${encodeURIComponent(id)}/source/${encodeURIComponent(messageId)}`, { signal });
  },

  getWork(id: string, messageId: string, signal: AbortSignal): Promise<RoomWork> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(messageId)}`, { signal });
  },

  getWorkMerge(id: string, versionId: string): Promise<WorkMergeProposal> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/merge`);
  },

  saveWorkMerge(id: string, versionId: string, body: { clientId: string; text: string; expectedHeadVersionId: string; confirmed: true }): Promise<{ id: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/merge`, { method: "POST", body });
  },

  renameWork(id: string, versionId: string, input: { clientId: string; title: string }): Promise<{ title: string; duplicate: boolean }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}`, { method: "PATCH", body: input });
  },

  shareWork(id: string, versionId: string): Promise<{ url: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/share`, { method: "POST" });
  },

  revokeWorkShare(id: string, versionId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/share`, { method: "DELETE" });
  },

  async downloadWork(id: string, versionId: string): Promise<Blob> {
    const response = await fetch(`/api/rooms/${encodeURIComponent(id)}/works/${encodeURIComponent(versionId)}/download`, {
      credentials: "same-origin",
    });
    if (!response.ok) {
      let payload: unknown;
      try { payload = await response.json(); } catch { payload = null; }
      throw parseErrorPayload(response.status, payload);
    }
    return response.blob();
  },

  confirm(id: string, messageId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/confirmations`, { method: "POST", body: { messageId } });
  },

  adoptWork(id: string, messageId: string, expectedHeadVersionId: string | null, clientId: string, replaceStale: boolean): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/confirmations`, {
      method: "POST", body: { messageId, expectedHeadVersionId, clientId, replaceStale },
    });
  },

  unconfirm(id: string, messageId: string): Promise<void> {
    return request(`/api/rooms/${encodeURIComponent(id)}/confirmations/${encodeURIComponent(messageId)}`, {
      method: "DELETE",
    });
  },

  exportConfirmed(id: string): Promise<{ content: string }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/export`, { method: "POST" });
  },

  updateRoom(
    id: string,
    payload: { name?: string; aiConcurrency?: number },
  ): Promise<{ room: RoomDetail; aiConcurrency?: number; aiConcurrencyMax?: number }> {
    return request(`/api/rooms/${encodeURIComponent(id)}`, {
      method: "PATCH",
      body: payload,
    });
  },

  renameRoom(id: string, name: string): Promise<{ room: RoomDetail }> {
    return this.updateRoom(id, { name });
  },

  getRoomMessages(
    id: string,
    before: number,
    limit = 50,
  ): Promise<{ messages: Message[]; hasMore: boolean; branchRevision?: number }> {
    const query = new URLSearchParams({
      before: String(before),
      limit: String(limit),
    });
    return request(`/api/rooms/${encodeURIComponent(id)}/messages?${query.toString()}`);
  },

  postRoomMessage(
    id: string,
    payload: MessageInput,
  ): Promise<{ message: Message; aiMessage: Message | null }> {
    return request(`/api/rooms/${encodeURIComponent(id)}/messages`, {
      method: "POST",
      body: payload,
    });
  },

  submitRun(sessionId: string, input: MessageInput & { editMessageId?: string }): Promise<{
    runId: string; aiMessageId: string; message: Message; aiMessage: Message; branch?: ChatBranch;
  }> {
    return request("/api/agent/runs", { method: "POST", body: { sessionId, ...input } });
  },

  getRun(runId: string, signal?: AbortSignal): Promise<{ run: RunSnapshot }> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}`, { signal });
  },

  getRunApproval(runId: string, id: string, signal: AbortSignal): Promise<{ approval: RunApproval }> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(id)}`, { signal });
  },

  decideRunApproval(runId: string, id: string, decision: "approved" | "denied"): Promise<unknown> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}/approvals/${encodeURIComponent(id)}`,
      { method: "POST", body: { decision } });
  },

  getRunInput(runId: string, id: string, signal: AbortSignal): Promise<{ input: RunInput }> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}/inputs/${encodeURIComponent(id)}`, { signal });
  },

  submitRunInput(runId: string, id: string, answers: Record<string, string | boolean>): Promise<unknown> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}/inputs/${encodeURIComponent(id)}`,
      { method: "POST", body: { answers } });
  },

  cancelRun(runId: string): Promise<{ run: RunSnapshot }> {
    return request(`/api/agent/runs/${encodeURIComponent(runId)}/cancel`, { method: "POST" });
  },

  getRoomMessage(roomId: string, id: string, signal?: AbortSignal): Promise<{ message: Message }> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(id)}`, { signal });
  },

  selectQuestion(roomId: string, id: string): Promise<ChatBranch> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/messages/${encodeURIComponent(id)}/select`, { method: "POST" });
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

  retryAi(roomId: string, messageId: string, operation: "retry" | "regenerate" = "retry"):
    Promise<{ aiMessage: Message; branch?: ChatBranch }> {
    return request(
      `/api/rooms/${encodeURIComponent(roomId)}/ai/${encodeURIComponent(messageId)}/${operation}`,
      { method: "POST", body: {} },
    );
  },

  selectReply(roomId: string, messageId: string): Promise<ChatBranch> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/ai/${encodeURIComponent(messageId)}/select`,
      { method: "POST", body: {} });
  },

  rateReply(roomId: string, messageId: string, vote: FeedbackVote | null): Promise<{ message: Message }> {
    return request(`/api/rooms/${encodeURIComponent(roomId)}/ai/${encodeURIComponent(messageId)}/feedback`,
      { method: "PUT", body: { vote } });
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

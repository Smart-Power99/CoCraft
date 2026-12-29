import type {
  CreateRunBody,
  ApprovalReply,
  QuestionReply,
  GenerateImageInput,
  GeneratedImage,
  ImageModelProfile,
  ModelRunOptions,
  SessionFile,
  SessionFilePreview,
  Run,
  RunEvent,
  RunEventType,
  RunSupplement,
  Session,
  SessionMessage,
  SessionContext,
  AgentRoster,
  AccountMemory,
  SkillSummary,
  ThinkingLevel,
} from "@cocraft/protocol";

export interface ModelProfile {
  provider?: string;
  key: string;
  name: string;
  api: string;
  acceptsImages: boolean;
  contextWindow: number;
  maxTokens: number;
  thinkingLevels: ThinkingLevel[];
  defaults: ModelRunOptions;
}

export interface ModelCatalog {
  default: string;
  profiles: ModelProfile[];
  images?: ImageModelProfile[];
}

export const thinkingLabels: Record<ThinkingLevel, string> = {
  off: "关闭",
  minimal: "轻度",
  low: "低",
  medium: "中",
  high: "高",
  xhigh: "极高",
  max: "最大",
};

export class ApiRequestError extends Error {
  readonly status: number;
  readonly code: string | undefined;

  constructor(status: number, message: string, code?: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

const errorText: Record<string, string> = {
  model_settings_unavailable: "服务端没有配置 COCRAFT_MODEL_SECRET，暂不能在页面里管理模型。",
  unknown_model: "所选模型已停用，请换一个模型。",
  session_not_found: "找不到这条对话，它可能已被删除。",
  session_busy: "这条对话还在生成，请先停止或等待完成。",
  run_not_found: "找不到这次回复。",
  run_not_active: "这次回复已经结束。",
  run_service_unavailable: "服务暂时不可用，请稍后重试。",
  provider_error: "模型服务返回了错误。",
};

export async function request<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  if (response.status === 401 && !["/auth/me", "/auth/login"].includes(url))
    window.dispatchEvent(new Event("cocraft-expired"));
  if (response.status === 204) return undefined as T;
  if (response.ok) return (await response.json()) as T;
  const failure = (await response.json().catch(() => null)) as {
    error?: { code?: string; message?: string };
  } | null;
  const code = failure?.error?.code;
  const known = code ? errorText[code] : undefined;
  const detail = failure?.error?.message;
  throw new ApiRequestError(
    response.status,
    known && code === "provider_error" && detail
      ? `${known}${detail}`
      : (known ?? detail ?? `请求失败（${response.status}）`),
    code,
  );
}

export function sendJson(method: string, body?: object): RequestInit {
  return {
    method,
    ...(body
      ? { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }
      : {}),
  };
}

export function describeError(error: unknown): string {
  return error instanceof Error && !(error instanceof TypeError)
    ? error.message
    : "无法连接服务，请检查网络后重试。";
}

export const effortLevels: readonly ThinkingLevel[] = ["minimal", "low", "medium", "high"];

export function availableThinkingLevels(profile?: ModelProfile): ThinkingLevel[] {
  return effortLevels.filter((level) => profile?.thinkingLevels.includes(level));
}

export function sessionFileUrl(sessionId: string, fileId: string) {
  return `/sessions/${sessionId}/files/${fileId}`;
}

export const api = {
  filePreview: (url: string, page: number, signal?: AbortSignal, digest?: string) =>
    request<SessionFilePreview>(
      `${url}/preview?page=${page}` + (digest ? "&digest=" + encodeURIComponent(digest) : ""),
      { signal },
    ),
  agents: () => request<AgentRoster>("/auth/agents"),
  saveAgents: (value: AgentRoster) => request<AgentRoster>("/auth/agents", sendJson("PUT", value)),
  accountMemory: () => request<AccountMemory>("/auth/memory"),
  saveAccountMemory: (value: AccountMemory) =>
    request<AccountMemory>("/auth/memory", sendJson("PUT", value)),
  context: (id: string) => request<SessionContext>(`/sessions/${id}/context`),
  saveContext: (id: string, context: SessionContext) =>
    request<SessionContext>(`/sessions/${id}/context`, sendJson("PUT", context)),
  sessionFiles: (sessionId: string) =>
    request<{ files: SessionFile[] }>(`/sessions/${sessionId}/files/`),
  uploadFile: (
    sessionId: string,
    fileId: string,
    file: File,
    plainText: boolean,
    authored = false,
  ) =>
    request<SessionFile>(
      sessionFileUrl(sessionId, fileId) +
        "?" +
        new URLSearchParams({
          name: file.name,
          ...(authored ? { authored: "1" } : {}),
          ...(plainText ? { format: "text/plain" } : {}),
        }),
      {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: file,
      },
    ),
  generateImage: (body: GenerateImageInput) =>
    request<GeneratedImage>("/images/generations", sendJson("POST", body)),
  skills: () => request<{ skills: SkillSummary[] }>("/skills"),
  models: () => request<ModelCatalog & { models: string[] }>("/models?scope=workbench"),
  sessions: (limit = 100, offset = 0) =>
    request<{ sessions: Session[] }>("/sessions?limit=" + limit + "&offset=" + offset),
  session: (id: string) => request<Session>(`/sessions/${id}`),
  createSession: () => request<Session>("/sessions", sendJson("POST", {})),
  renameSession: (id: string, title: string) =>
    request<Session>(`/sessions/${id}`, sendJson("PATCH", { title })),
  deleteSession: (id: string) => request<void>(`/sessions/${id}`, sendJson("DELETE")),
  messages: (id: string) =>
    request<{
      messages: SessionMessage[];
      running?: boolean;
      pending?: { runId: string; input: RunSupplement }[];
    }>(`/sessions/${id}/messages`),
  startRun: (sessionId: string, body: CreateRunBody) =>
    request<Run>(`/sessions/${sessionId}/runs`, sendJson("POST", body)),
  run: (id: string) => request<Run>(`/runs/${id}`),
  supplement: (runId: string, input: RunSupplement) =>
    request<{ accepted: boolean }>(`/runs/${runId}/supplements`, {
      ...sendJson("POST", input),
      signal: AbortSignal.timeout(15000),
    }),
  approve: (runId: string, body: ApprovalReply) =>
    request<{ accepted: boolean }>(`/runs/${runId}/approvals`, sendJson("POST", body)),
  answer: (runId: string, body: QuestionReply) =>
    request<{ accepted: boolean }>(`/runs/${runId}/answers`, sendJson("POST", body)),
  finishTeam: (runId: string, batchId: string) =>
    request<{ accepted: boolean }>(`/runs/${runId}/team/finish`, sendJson("POST", { batchId })),
  cancelRun: (id: string) => request<Run>(`/runs/${id}/cancel`, sendJson("POST", {})),
};

const EVENT_TYPES: RunEventType[] = [
  "run.started",
  "context.updated",
  "input.queued",
  "input.applied",
  "step.started",
  "step.completed",
  "goal.advanced",
  "thinking.delta",
  "message.delta",
  "message.completed",
  "tool.preparing",
  "tool.started",
  "approval.requested",
  "approval.resolved",
  "tool.updated",
  "tool.completed",
  "run.completed",
];

/**
 * Follow a run's SSE stream from `after`. EventSource reconnects on its own with
 * Last-Event-ID; the stream is closed here once `run.completed` arrives.
 */
export function followRun(
  runId: string,
  after: number,
  handlers: {
    onConnection: (retrying: boolean) => void;
    onEvent: (event: RunEvent) => void;
    onLost: () => void;
  },
): () => void {
  const source = new EventSource(`/runs/${runId}/events?after=${after}`);
  let closed = false;
  const close = () => {
    closed = true;
    source.close();
  };
  for (const type of EVENT_TYPES) {
    source.addEventListener(type, (message) => {
      if (closed) return;
      const event = JSON.parse((message as MessageEvent<string>).data) as RunEvent;
      handlers.onEvent(event);
      if (event.type === "run.completed") close();
    });
  }
  source.onopen = () => handlers.onConnection(false);
  source.onerror = () => {
    if (!closed && source.readyState === EventSource.CONNECTING) handlers.onConnection(true);
    // CLOSED means the browser gave up (e.g. 404); CONNECTING is a normal automatic retry.
    if (!closed && source.readyState === EventSource.CLOSED) {
      close();
      handlers.onLost();
    }
  };
  return close;
}

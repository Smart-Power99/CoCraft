import type { ThreadMessageLike } from "@assistant-ui/react";
import type { Message } from "../api/types";

export type ReplyState = "submitting" | "queued" | "generating" | "stopping" | "completed" | "stopped" | "failed";
export const replyLabels: Record<ReplyState, string> = {
  submitting: "正在提交", queued: "排队中", generating: "正在生成", stopping: "正在停止",
  completed: "已完成", stopped: "已停止", failed: "回复失败",
};

export function replyState(message: Message): ReplyState {
  // Business cleanup can finish an interrupted message while its Run awaits M2 reconciliation.
  if (message.status === "done") return "completed";
  if (message.status === "stopped") return "stopped";
  if (message.status === "failed") return "failed";
  if (message.data?.runStatus === "QUEUED") return "queued";
  if (message.data?.runStatus === "CANCELLING") return "stopping";
  if (message.data?.execution === "harness" && (!message.data.runStatus || message.data.runStatus === "CREATED")) return "submitting";
  return "generating";
}

export function toAssistantMessage(message: Message): ThreadMessageLike {
  const base = { id: message.id, createdAt: new Date(message.createdAt), content: [{ type: "text" as const, text: message.text }] };
  if (message.kind !== "ai") return { ...base, role: message.kind === "user" ? "user" : "system" };
  const state = replyState(message);
  return { ...base, role: "assistant", status: state === "completed" ? { type: "complete", reason: "stop" }
    : state === "stopped" ? { type: "incomplete", reason: "cancelled" }
    : state === "failed" ? { type: "incomplete", reason: "error", error: message.error?.message ?? "回复失败，请重试。" }
    : { type: "running" }, metadata: { custom: { replyState: state } } };
}

export function replyRecovery(code?: string) {
  if (["model_authentication", "gateway_error", "model_not_configured", "default_model_unavailable", "user_gateway_disabled"].includes(code ?? "")) {
    return { text: "检查模型设置后，再重试这次回复。", settings: true };
  }
  if (["quota_exceeded", "quota_exceeded_global", "budget_exceeded"].includes(code ?? "")) return { text: "额度恢复后再重试，或在模型设置中检查可用额度。", settings: true };
  if (code === "forbidden") return { text: "请联系房主确认当前编辑权限。", settings: false };
  if (code === "sensitive_data") return { text: "移除敏感信息后，重新发送问题。", settings: false };
  if (["model_context_limit", "model_output_limit", "model_content_filtered"].includes(code ?? "")) return { text: "缩小范围或调整问题后重新发送，也可以重试。", settings: false };
  return { text: "可以重试这次回复，已生成的内容会保留。", settings: false };
}

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { tokenCount } from "@cocraft/protocol";
import type { SessionMessage, ToolCallSummary } from "@cocraft/protocol";
import type { StoredMessage } from "./store.ts";

type ContentPart = { type: string; text?: string };

/** Concatenate the text parts of a message or tool result; other parts are not public text. */
export function textOf(content: string | readonly ContentPart[] | undefined): string {
  if (typeof content === "string") return content;
  if (!content) return "";
  return content
    .filter((part) => part.type === "text" && typeof part.text === "string")
    .map((part) => part.text)
    .join("");
}

/** Concatenate the readable reasoning parts of an assistant message. */
export function thinkingOf(message: AgentMessage): string {
  if (message.role !== "assistant") return "";
  return message.content
    .map((part) => (part.type === "thinking" && !part.redacted ? part.thinking : ""))
    .join("");
}

export function loadedSkillIds(message: AgentMessage): string[] {
  if (message.role !== "toolResult" || message.toolName !== "load_skill" || message.isError)
    return [];
  try {
    const data = JSON.parse(textOf(message.content));
    if (typeof data?.skill !== "string") return [];
    return [
      data.skill,
      ...(Array.isArray(data.also)
        ? data.also.filter((id: unknown) => typeof id === "string")
        : []),
    ];
  } catch {
    return [];
  }
}

export function toolCallsOf(message: AgentMessage): ToolCallSummary[] {
  if (message.role !== "assistant") return [];
  return message.content
    .filter((part) => part.type === "toolCall")
    .map((part) => ({ id: part.id, name: part.name, arguments: part.arguments }));
}

export function isConversationMessage(message: AgentMessage): boolean {
  return message.role === "user" || message.role === "assistant" || message.role === "toolResult";
}

export function toSessionMessage(stored: StoredMessage): SessionMessage {
  const { message } = stored;
  const base = { id: stored.id, runId: stored.runId, createdAt: stored.createdAt.toISOString() };
  switch (message.role) {
    case "user":
      return {
        ...base,
        role: "user",
        ...(message.supplementId ? { supplementId: message.supplementId } : {}),
        text: textOf(message.content),
        ...(message.advanceGoal ? { goal: message.goal } : {}),
        ...(message.planMode ? { planMode: true } : {}),
        ...(message.checkpointRunId ? { checkpointRunId: message.checkpointRunId } : {}),
        ...(message.executePlanId ? { executePlanId: message.executePlanId } : {}),
        ...(message.skillIds ? { skillIds: message.skillIds } : {}),
        ...(message.skillId ? { skillId: message.skillId } : {}),
      };
    case "assistant":
      return {
        ...base,
        role: "assistant",
        text: textOf(message.content),
        thinking: thinkingOf(message),
        tokens: tokenCount(message.usage),
        toolCalls: toolCallsOf(message),
        stopReason: message.stopReason,
      };
    case "toolResult":
      return {
        ...base,
        role: "toolResult",
        toolCallId: message.toolCallId,
        toolName: message.toolName,
        text: textOf(message.content),
        isError: message.isError,
      };
    default:
      throw new Error(`Stored message ${stored.id} has unsupported role ${message.role}`);
  }
}

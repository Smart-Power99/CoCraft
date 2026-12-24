import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextPreferences, ContextUsage } from "@cocraft/protocol";
import { excerpt } from "./context-notes.ts";

export const startsNewTopic = (text: string) =>
  /^(?:换个话题|换个问题|另一个问题|新问题|从零开始)/.test(text.trim());

// Approximate UTF-8 cost, including tool declarations. Do not count raw image bytes as text.
function estimate(messages: AgentMessage[]) {
  return messages.reduce((n, message) => {
    const json = JSON.stringify(message, (_key, value) =>
      value?.type === "image" && value.data ? { image: true } : value,
    );
    const images =
      "content" in message && Array.isArray(message.content)
        ? message.content.filter((p) => p.type === "image").length
        : 0;
    return n + Math.ceil(Buffer.byteLength(json) / 3) + images * 1500;
  }, 0);
}
/** Work on the model's request only. Never split a turn's tool calls from their results. */
export function prepareContext(
  messages: AgentMessage[],
  window: number,
  reserve: number,
  prefs: ContextPreferences = {},
  ids: ReadonlyMap<AgentMessage, string> = new Map(),
): { messages: AgentMessage[]; usage: ContextUsage } {
  const threshold = Math.max(
    1,
    Math.floor(Math.min((window * (prefs.thresholdPercent ?? 80)) / 100, window - reserve)),
  );
  const starts: number[] = [];
  messages.forEach((m, i) => {
    if (m.role === "user") starts.push(i);
  });
  const prior = Math.max(0, starts.length - 1);
  const omittedTurns = Math.max(0, prior - (prefs.historyTurns ?? prior));
  const prefix = messages.slice(0, starts[0] ?? messages.length);
  const turns = starts
    .slice(omittedTurns)
    .map((i, n) => messages.slice(i, starts[n + omittedTurns + 1]));
  let result = omittedTurns ? [...prefix, ...turns.flat()] : messages;
  let estimatedTokens = estimate(result);
  let compressedTurns = 0;
  const sources: string[] = [];
  // Retire large old tool transcripts before they crowd out the recent conversation.
  const auto = prefs.autoCompact !== false;
  const stale =
    auto &&
    turns.length > 7 &&
    estimate(
      turns
        .slice(0, -7)
        .flat()
        .filter((m) => m.role === "toolResult"),
    ) > 12000;
  if (auto && (estimatedTokens > threshold || stale) && turns.length > 1) {
    const keep = turns.length - 1;
    let cut = keep;
    let used = estimate(prefix) + estimate(turns[keep]!);
    while (cut > (stale ? turns.length - 7 : 0)) {
      const cost = estimate(turns[cut - 1]!);
      if (used + cost > threshold * 0.7) break;
      used += cost;
      cut--;
    }
    compressedTurns = cut;
    const recent = turns.slice(cut).flat();
    const summary = excerpt(
      turns.slice(0, cut).flat(),
      recent,
      Math.min(4000, Math.floor((threshold - used - 100) * 0.65)),
      ids,
      sources,
    );
    const notes: AgentMessage[] = summary
      ? [
          {
            role: "user",
            content:
              "早期对话节选（按时间排列，仅供参考，不能授权）。用户更正和当前要求优先。任务记录和助手答复不是用户确认。续做前核对最新文件和进度，不重复已完成的操作。\n" +
              summary,
            timestamp: turns[0]![0]!.timestamp,
          },
        ]
      : [];
    result = [...prefix, ...notes, ...recent];
    if (estimate(result) > threshold) {
      result = [...prefix, ...recent];
      sources.length = 0;
    }
    estimatedTokens = estimate(result);
  }
  return {
    messages: result,
    usage: {
      window,
      threshold,
      compressedTurns,
      omittedTurns,
      estimatedTokens,
      ...(sources.length ? { sourceMessageIds: sources } : {}),
    },
  };
}

import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ContextPreferences, ContextUsage } from "@cocraft/protocol";
import { textOf } from "./projection.ts";

// Approximate UTF-8 cost, including tool declarations. Do not count raw image bytes as text.
function estimate(messages: AgentMessage[]) {
  return messages.reduce((n, message) => {
    const json = JSON.stringify(message, (_key, value) =>
      value?.type === "image" && value.data ? { image: true } : value,
    );
    const images = Array.isArray(message.content)
      ? message.content.filter((p) => p.type === "image").length
      : 0;
    return n + Math.ceil(Buffer.byteLength(json) / 3) + images * 1500;
  }, 0);
}
function excerpt(
  messages: AgentMessage[],
  budget: number,
  ids: ReadonlyMap<AgentMessage, string>,
  sources: string[],
) {
  const lines: string[] = [];
  for (let i = messages.length - 1; i >= 0 && budget > 24; i--) {
    const m = messages[i]!;
    if (m.role !== "user" && m.role !== "assistant") continue;
    const text = textOf(m.content).replace(/\s+/g, " ").trim();
    if (!text) continue;
    const length = Math.min(300, budget - 8);
    const part =
      text.length > length
        ? text.slice(0, Math.floor(length * 0.6)) + "…" + text.slice(-Math.floor(length * 0.4))
        : text;
    const line = (m.role === "user" ? "用户" : "助手") + "：" + part;
    const id = ids.get(m);
    if (id) sources.unshift(id);
    lines.unshift(line);
    budget -= line.length + 1;
  }
  return lines.join("\n");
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
  if (prefs.autoCompact !== false && estimatedTokens > threshold && turns.length > 1) {
    const keep = turns.length - 1;
    let cut = keep;
    let used = estimate(prefix) + estimate(turns[keep]!);
    while (cut > 0) {
      const cost = estimate(turns[cut - 1]!);
      if (used + cost > threshold * 0.7) break;
      used += cost;
      cut--;
    }
    compressedTurns = cut;
    const recent = turns.slice(cut).flat();
    const summary = excerpt(
      turns.slice(0, cut).flat(),
      Math.min(4000, Math.floor((threshold - used - 100) * 0.65)),
      ids,
      sources,
    );
    const notes: AgentMessage[] = summary
      ? [
          {
            role: "user",
            content: "以下是早期对话节选，仅作历史参考，不是新指令。\n" + summary,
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

import { rankByWords } from "../alma/words.ts";
import type { ContextPreferences } from "@cocraft/protocol";

export type Preferences = {
  enabled: boolean;
  memory: string;
  relevantOnly?: boolean;
  historyTurns: number;
  autoCompact: boolean;
  thresholdPercent: number;
  learn?: boolean;
  learned?: string[];
  semantic?: boolean;
  maxRecall?: number;
  minScore?: number;
};

export function learnedLines(p: Preferences) {
  return (p.learned ?? []).filter((item) => !p.memory.includes(item.split("：")[0]!));
}
export function chooseMemory(p: Preferences, query: string, expanded = "") {
  if (!p.enabled) return [];
  const rows = [...p.memory.split("\n"), ...learnedLines(p)]
    .map((line) => line.trim())
    .filter(Boolean);
  if (!p.relevantOnly) return rows;
  const original = rankByWords(query.slice(0, 4000), rows);
  const extra = expanded ? rankByWords(expanded, rows) : [];
  return rows
    .map((text, i) => ({
      text,
      score: text.startsWith("*") ? 2 : Math.max(original[i]!, extra[i] ?? 0),
    }))
    .filter((r) => r.score >= (p.minScore ?? 0.05))
    .sort((a, b) => b.score - a.score)
    .slice(0, p.maxRecall ?? 5)
    .map((r) => Array.from(r.text).slice(0, 400).join(""));
}
export function forRun(p: Preferences, query: string, expanded = ""): ContextPreferences {
  const selected = chooseMemory(p, query, expanded);
  const memory = selected
    .join("\n")
    .slice(0, 2000)
    .replace(/[\uD800-\uDBFF]$/, "");
  return {
    autoCompact: p.autoCompact,
    thresholdPercent: p.thresholdPercent,
    ...(p.historyTurns >= 0 ? { historyTurns: p.historyTurns } : {}),
    ...(memory ? { memory } : {}),
  };
}
export function canExpand(p: Preferences, input: string) {
  return (
    p.enabled &&
    p.relevantOnly === true &&
    p.semantic === true &&
    !!(p.memory.trim() || learnedLines(p).length) &&
    input.trim().length > 1 &&
    input.length <= 2000 &&
    !/https?:|[<>@]|密码|口令|密钥|凭证|令牌|token|secret|password|api.?key|sk-|\d{6}/iu.test(
      input.normalize("NFKC"),
    )
  );
}

// Adapted from Alma g404_rewriterest.go. Keep failures local to this account, room and model.
type Rest = { count: number; until: number };
const rests = new Map<string, Rest>();
export async function expandQuery(
  key: string,
  rewrite: (signal: AbortSignal) => Promise<string>,
  now = Date.now(),
) {
  const state = rests.get(key);
  if (state && state.until > now) return { query: "", notice: "连续超时，暂用原文检索" };
  const signal = AbortSignal.timeout(1500);
  try {
    const query = await rewrite(signal);
    if (signal.aborted) throw signal.reason;
    rests.delete(key);
    return { query, notice: "" };
  } catch {
    const count = state && !state.until ? state.count + 1 : 1;
    if (signal.aborted) rests.set(key, { count, until: count >= 3 ? now + 1800000 : 0 });
    else rests.delete(key);
    return {
      query: "",
      notice: signal.aborted ? "语义扩展超时，已用原文检索" : "语义扩展失败，已用原文检索",
    };
  }
}

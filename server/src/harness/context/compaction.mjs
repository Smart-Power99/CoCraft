import { clipText, estimateText } from "./token-budget.mjs";

const important = /必须|不要|禁止|不得|要求|约束|决定|采用|待办|尚未|未完成|保留|\b(?:must|never|always|only|required|constraint|decided|todo|pending)\b/iu;
const artifactRef = /\b[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}\b/iu;

// Copy original excerpts with provenance. Generated summaries would require a second model and quota.
export function compactHistory(newestFirst, budget, costOf, maxRecent = newestFirst.length) {
  const recent = [];
  let remaining = Math.max(0, budget);
  const summaryBudget = Math.min(1800, Math.floor(remaining / 4));
  for (const row of newestFirst.slice(0, maxRecent)) {
    const cost = costOf(row);
    if (cost > remaining - summaryBudget) break;
    recent.push(row);
    remaining -= cost;
  }
  const summary = [];
  const excluded = newestFirst.slice(recent.length);
  const excerpts = row => row.text.split(/\n+|(?<=[。！？；])\s*|(?<=[.!?])\s+/u).filter(Boolean);
  const byImportance = excluded.map(row => ({ row, lines: excerpts(row).filter(line => important.test(line) || artifactRef.test(line)) }));
  // Include decisions and requirements across the whole retained source range before ordinary excerpts.
  const candidates = [...byImportance.filter(item => item.lines.length),
    ...byImportance.filter(item => !item.lines.length && item.row.kind === "user")];
  for (const { row, lines } of candidates) {
    const quote = clipText(lines.length ? lines.join("\n") : row.text, 480);
    const entry = { id: row.id, role: row.kind === "ai" ? "assistant" : "user", quote };
    const cost = estimateText(entry) + 6;
    if (remaining - cost < 64 || summary.length >= 24) break;
    summary.push(entry);
    remaining -= cost;
  }
  return { recent: recent.reverse(), summary: summary.reverse(), considered: newestFirst.length, omitted: excluded.length };
}

import { ExternalLink } from "lucide-react";
import type { AssistantTurn } from "../conversation.ts";

type Source = { url: string; title: string; read: boolean };
export function ResearchSources({ turn }: { turn: AssistantTurn }) {
  const sources = new Map<string, Source>();
  for (const step of turn.steps)
    for (const b of step.blocks) {
      if (b.kind !== "tool") continue;
      const t = b.tool;
      if (!t.done || t.isError || !t.result || !["web_read", "web_search"].includes(t.name))
        continue;
      const read = t.name === "web_read";
      try {
        const data = JSON.parse(t.result);
        for (const row of read ? [data] : data.results) {
          const url = URL.parse(row.url);
          if (
            !url ||
            url.protocol !== "https:" ||
            url.username ||
            url.password ||
            sources.get(url.href)?.read
          )
            continue;
          sources.set(url.href, {
            url: url.href,
            title: (typeof row.title === "string" && row.title.trim()) || url.hostname,
            read,
          });
        }
      } catch {
        continue;
      }
    }
  if (!sources.size) return null;
  return (
    <details className="max-w-xl text-sm text-muted">
      <summary className="cursor-pointer hover:text-fg">网页来源</summary>
      <ul className="mt-2 space-y-2">
        {[...sources.values()]
          .sort((a, b) => Number(b.read) - Number(a.read))
          .map((s) => (
            <li key={s.url} className="flex items-baseline gap-2">
              <span className="shrink-0 text-xs">{s.read ? "已读取" : "搜索摘要"}</span>
              <a
                href={s.url}
                className="min-w-0 wrap-anywhere text-fg hover:underline"
                target="_blank"
                rel="noopener noreferrer"
              >
                {s.title}
                <ExternalLink className="ml-1 inline size-3" aria-hidden />
              </a>
            </li>
          ))}
      </ul>
    </details>
  );
}

import { ChevronRight, ExternalLink, Globe } from "lucide-react";
import type { AssistantTurn } from "../conversation.ts";

type Source = { url: string; title: string; read: boolean };
export function ResearchSources({ turn }: { turn: AssistantTurn }) {
  const issues = new Map<string, string>();
  const sources = new Map<string, Source>();
  for (const step of turn.steps)
    for (const b of step.blocks) {
      if (b.kind !== "tool") continue;
      const t = b.tool;
      if (!t.done || !["web_read", "web_search"].includes(t.name)) continue;
      const read = t.name === "web_read";
      if (t.isError) {
        const raw = (t.args as { url?: string })?.url;
        const url = typeof raw === "string" ? URL.parse(raw) : null;
        const msg = t.result ?? "";
        const reason = /拒绝|跳过联网/.test(msg)
          ? "已跳过"
          : /限制访问|403|429/.test(msg)
            ? "访问受限"
            : /不存在/.test(msg)
              ? "页面不存在"
              : /跳转/.test(msg)
                ? "跳转受限"
                : /超时|timeout/i.test(msg)
                  ? "连接超时"
                  : "暂时无法访问";
        issues.set(url?.href ?? (read ? "网页" : "联网搜索"), reason);
        continue;
      }
      if (!t.result) continue;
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
          if (read) issues.delete(url.href);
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
  if (!sources.size && !issues.size) return null;
  const list = [...sources.values()].sort((a, b) => Number(b.read) - Number(a.read));
  const hosts = [...new Set(list.map((s) => new URL(s.url).hostname.replace(/^www\./, "")))];
  return (
    <details className="group/sources max-w-xl text-[13px] text-muted">
      <summary className="inline-flex max-w-full cursor-pointer list-none items-center gap-2 rounded-full border border-line bg-panel px-3 py-1.5 transition-colors hover:bg-hover [&::-webkit-details-marker]:hidden">
        <Globe size={14} className="shrink-0" />
        <span className="shrink-0 font-medium">
          {sources.size ? sources.size + " 个来源" : "联网未完成"}
        </span>
        {hosts.length > 0 && (
          <span className="hidden truncate text-faint sm:block">
            {hosts.slice(0, 2).join(" · ")}
          </span>
        )}
        {issues.size > 0 && <span className="shrink-0">{issues.size} 项未核实</span>}
        <ChevronRight
          size={14}
          className="shrink-0 transition-transform group-open/sources:rotate-90"
        />
      </summary>
      <ul className="mt-2 max-h-72 divide-y divide-line overflow-auto rounded-2xl border border-line bg-panel px-3">
        {list.map((s) => (
          <li key={s.url}>
            <a
              href={s.url}
              target="_blank"
              rel="noopener noreferrer"
              className="flex items-center gap-3 py-2.5 hover:text-fg"
            >
              <span className="min-w-0 flex-1">
                <span className="line-clamp-2 wrap-anywhere font-medium text-fg">{s.title}</span>
                <span className="block truncate text-xs">
                  {new URL(s.url).hostname} · <span>{s.read ? "已读取" : "搜索摘要"}</span>
                </span>
              </span>
              <ExternalLink size={14} className="shrink-0" />
            </a>
          </li>
        ))}
        {[...issues].map(([url, reason]) => (
          <li className="flex items-center justify-between gap-2 py-2.5" key={"issue:" + url}>
            <span className="truncate">{URL.parse(url)?.hostname || url}</span>
            <span className="shrink-0 text-xs">{reason}</span>
          </li>
        ))}
      </ul>
    </details>
  );
}

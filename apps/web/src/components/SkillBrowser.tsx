import { useState } from "react";
import { ExternalLink, RefreshCw, Search } from "lucide-react";
import { request, sendJson, describeError } from "../api.ts";
import { ghostButton } from "./ModelSettings.tsx";

type Item = { repo: string; name: string; description: string };
const featured: Item[] = [
  { repo: "pbakaus/impeccable", name: "impeccable", description: "审查界面层级、排版与交互细节" },
  {
    repo: "Leonxlnx/taste-skill",
    name: "design-taste-frontend",
    description: "规划视觉方向，设计与实现前端页面",
  },
  { repo: "anthropics/skills", name: "frontend-design", description: "设计网页、组件与交互原型" },
  { repo: "anthropics/skills", name: "skill-creator", description: "编写和改进 Skills 说明" },
];
export function SkillBrowser({
  search,
  installed,
  pending,
  inspect,
}: {
  search: boolean;
  installed: { id: string; installed?: boolean }[];
  pending: string;
  inspect: (v: string) => void;
}) {
  const [value, set] = useState(search ? "" : "anthropics/skills");
  const [items, show] = useState(search ? [] : featured);
  const [filter, filterBy] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [title, report] = useState(search ? "" : "推荐");
  async function load() {
    lock(true);
    fail("");
    try {
      const result = await request<{ skills: Item[] }>(
        "/skills/discover",
        sendJson("POST", { kind: search ? "search" : "repo", query: value.trim() }),
      );
      show(result.skills);
      filterBy("");
      report(value.trim());
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  const visible = items.filter((x) =>
    [x.name, x.repo, x.description].join(" ").toLowerCase().includes(filter.trim().toLowerCase()),
  );
  return (
    <section>
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          void load();
        }}
      >
        <input
          className="h-9 min-w-0 flex-1 rounded-lg border border-line px-3 text-[13px]"
          aria-label={search ? "搜索 skills.sh" : "GitHub 仓库"}
          placeholder={search ? "搜索 skills.sh" : "作者/仓库或 GitHub 链接"}
          value={value}
          disabled={busy}
          onChange={(e) => set(e.target.value)}
        />
        <button className={ghostButton} disabled={busy || !!pending || value.trim().length < 2}>
          {search ? (
            <Search size={15} />
          ) : (
            <RefreshCw size={15} className={busy ? "animate-spin" : ""} />
          )}
          {busy ? "读取中…" : search ? "搜索" : "刷新仓库"}
        </button>
      </form>
      {error && (
        <p role="alert" className="mt-3 text-sm text-danger">
          {error}
        </p>
      )}
      {title && (
        <div className="my-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <span className="min-w-0 truncate">
            {title} · {visible.length} 项
          </span>
          <input
            className="h-8 min-w-0 flex-1 rounded-lg bg-chip px-3 text-fg"
            type="search"
            placeholder="筛选名称、描述或仓库"
            aria-label="筛选 Skills"
            value={filter}
            onChange={(e) => filterBy(e.target.value)}
          />
        </div>
      )}
      {title && !visible.length && (
        <p className="py-6 text-center text-sm text-muted">没有匹配的 Skills</p>
      )}
      <ul className="divide-y divide-line rounded-xl border-line has-[li]:border">
        {visible.map((item) => {
          const exists = installed.some((i) => i.installed && i.id === "user-" + item.name);
          const command = "npx skills add " + item.repo + " --skill " + item.name;
          return (
            <li key={command} className="flex items-center gap-2 px-3 py-3">
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-baseline gap-x-2">
                  <strong className="truncate text-[13px] font-medium">{item.name}</strong>
                  <span className="truncate font-mono text-xs text-muted">{item.repo}</span>
                </div>
                <p className="mt-1 line-clamp-2 text-xs wrap-anywhere text-muted">
                  {item.description}
                </p>
              </div>
              <button
                className="shrink-0 cursor-pointer rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-hover disabled:opacity-50"
                disabled={exists || !!pending || busy}
                onClick={() => inspect(command)}
              >
                {exists ? "已安装" : pending === command ? "读取中…" : "安装"}
              </button>
              <a
                href={"https://github.com/" + item.repo}
                target="_blank"
                rel="noreferrer"
                aria-label={"查看 " + item.repo}
                className="p-1 text-muted hover:text-fg"
              >
                <ExternalLink size={14} />
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

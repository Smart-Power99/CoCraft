import type { SkillId, SkillSummary } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { Blocks, LoaderCircle, Plug, Sparkles, X } from "lucide-react";
import { useEffect, useState, type ReactNode } from "react";
import { describeError, request } from "../api.ts";
import { cx, Toasts } from "../ui.tsx";
import type { SettingsTab } from "./Header.tsx";
import { ghostButton, ModelsPanel } from "./ModelSettings.tsx";

/* ---------- MCP and skills ---------- */

interface ToolInfo {
  name: string;
  server: string | null;
  description: string;
}

function McpPanel() {
  const [tools, setTools] = useState<ToolInfo[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    request<{ tools: ToolInfo[] }>("/tools")
      .then(({ tools }) => setTools(tools))
      .catch((failure: unknown) => setError(describeError(failure)));
  }, []);
  const servers = new Map<string, ToolInfo[]>();
  for (const tool of tools ?? []) {
    const key = tool.server ?? "其他";
    servers.set(key, [...(servers.get(key) ?? []), tool]);
  }
  return (
    <div className="flex flex-col gap-4">
      <p className="rounded-2xl bg-sidebar px-4 py-3 text-sm leading-6 text-muted ring-1 ring-line">
        MCP 服务在服务端 <code className="font-mono text-[13px]">cocraft.config.json</code> 的{" "}
        <code className="font-mono text-[13px]">mcpServers</code>{" "}
        中配置，重启服务后生效。这里列出当前已连接、模型可以调用的工具。
      </p>
      {error && (
        <p role="alert" className="rounded-xl bg-danger-soft px-3.5 py-2.5 text-sm text-danger">
          {error}
        </p>
      )}
      {!tools && !error && (
        <LoaderCircle className="size-5 animate-spin text-faint" aria-label="加载中" />
      )}
      {tools?.length === 0 && <p className="text-sm text-faint">当前没有连接任何 MCP 服务。</p>}
      {[...servers].map(([server, items]) => (
        <section key={server} className="rounded-2xl bg-panel p-4 shadow-soft ring-1 ring-line">
          <h3 className="flex items-center gap-2 text-[15px] font-semibold">
            <Plug className="size-4 text-accent" aria-hidden="true" />
            {server}
            <span className="ml-auto rounded-full bg-chip px-2.5 py-0.5 text-xs font-normal text-muted">
              已连接 · {items.length} 个工具
            </span>
          </h3>
          <ul className="mt-3 space-y-2">
            {items.map((tool) => (
              <li key={tool.name} className="text-sm leading-6">
                <code className="font-mono text-[13px] text-fg">
                  {tool.name.replace(/^mcp__.+?__/, "")}
                </code>
                {tool.description && <span className="text-muted"> — {tool.description}</span>}
              </li>
            ))}
          </ul>
        </section>
      ))}
    </div>
  );
}

function SkillsPanel({
  skills,
  selected,
  error,
  onUse,
  onRetry,
}: {
  skills: SkillSummary[] | null;
  selected: SkillId | undefined;
  error: string | null;
  onUse: (skillId: SkillId) => void;
  onRetry: () => void;
}) {
  if (error) {
    return (
      <div className="flex flex-wrap items-center gap-3" role="alert">
        <span className="text-sm text-danger">技能读取失败。{error}</span>
        <button type="button" className={ghostButton} onClick={onRetry}>
          重试
        </button>
      </div>
    );
  }
  if (!skills)
    return <LoaderCircle className="size-5 animate-spin text-faint" aria-label="加载中" />;
  if (skills.length === 0) return <p className="text-sm text-muted">当前没有可用技能。</p>;
  return (
    <ul className="grid gap-3 sm:grid-cols-2">
      {skills.map((skill) => (
        <li
          key={skill.id}
          className="flex flex-col items-start gap-3 rounded-2xl bg-panel p-4 shadow-soft ring-1 ring-line"
        >
          <div>
            <h3 className="text-[15px] font-semibold">{skill.name}</h3>
            <p className="mt-1 text-sm leading-6 text-muted">{skill.description}</p>
          </div>
          <button
            type="button"
            className={cx(ghostButton, "mt-auto")}
            onClick={() => onUse(skill.id)}
          >
            {selected === skill.id ? "已选，回到对话" : "用于下一条消息"}
          </button>
        </li>
      ))}
    </ul>
  );
}

/* ---------- Dialog ---------- */

const TABS: { id: SettingsTab; label: string; icon: ReactNode }[] = [
  { id: "models", label: "模型", icon: <Sparkles className="size-4" aria-hidden="true" /> },
  { id: "skills", label: "技能", icon: <Blocks className="size-4" aria-hidden="true" /> },
  { id: "mcp", label: "MCP 服务", icon: <Plug className="size-4" aria-hidden="true" /> },
];

export function SettingsDialog({
  tab,
  onTab,
  onClose,
  onModelsChange,
  skills,
  selectedSkill,
  skillsError,
  onUseSkill,
  onRetrySkills,
}: {
  tab: SettingsTab | null;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onModelsChange: () => void;
  skills: SkillSummary[] | null;
  selectedSkill: SkillId | undefined;
  skillsError: string | null;
  onUseSkill: (skillId: SkillId) => void;
  onRetrySkills: () => void;
}) {
  return (
    <Dialog.Root open={tab !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#1c1b19]/30 backdrop-blur-[5px] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 dark:bg-black/55" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex h-[min(760px,calc(100dvh-32px))] w-[min(1000px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-3xl bg-panel shadow-lift ring-1 ring-line transition-[opacity,scale] duration-200 outline-none data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 max-sm:inset-0 max-sm:h-dvh max-sm:w-screen max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none">
          {tab && <Toasts inDialog />}
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-5 sm:h-16 sm:pl-7">
            <Dialog.Title className="text-lg font-semibold tracking-tight">设置</Dialog.Title>
            <Dialog.Close
              aria-label="关闭设置"
              className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full text-muted transition-[background-color,transform] hover:bg-hover hover:text-fg active:scale-95"
            >
              <X className="size-5" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 max-sm:flex-col">
            <nav
              aria-label="设置分类"
              className="flex shrink-0 gap-1 bg-sidebar p-2 sm:w-40 sm:flex-col sm:border-r sm:border-line sm:px-3 sm:py-6 lg:w-44 max-sm:border-b max-sm:border-line"
            >
              {TABS.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => onTab(item.id)}
                  className={cx(
                    "flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-xl px-3 text-sm transition-colors max-sm:flex-1 max-sm:justify-center max-sm:px-1",
                    tab === item.id
                      ? "bg-panel font-semibold text-fg shadow-soft ring-1 ring-line [&>svg]:text-accent"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  {item.icon}
                  {item.label}
                </button>
              ))}
            </nav>
            <div className="settings-body min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-6">
              {tab === "models" && <ModelsPanel onChange={onModelsChange} />}
              {tab === "skills" && (
                <SkillsPanel
                  skills={skills}
                  selected={selectedSkill}
                  error={skillsError}
                  onUse={onUseSkill}
                  onRetry={onRetrySkills}
                />
              )}
              {tab === "mcp" && <McpPanel />}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

import { useAccount } from "../Account.tsx";
import { SkillGroups } from "./SkillGroups.tsx";
import type { SkillId, SkillSummary } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { ContextPanel, type ContextProps } from "./ContextPanel.tsx";
import { Bot, Layers, Brain, Blocks, SlidersHorizontal, X } from "lucide-react";
import { type ReactNode } from "react";
import { Plugins } from "./Plugins.tsx";
import { cx, Toasts } from "../ui.tsx";
import type { SettingsTab } from "./Header.tsx";
import { ModelsPanel } from "./ModelSettings.tsx";

/* ---------- Dialog ---------- */

const TABS: { id: SettingsTab; label: string; icon: ReactNode }[] = [
  {
    id: "models",
    label: "模型",
    icon: <SlidersHorizontal className="size-4" aria-hidden="true" />,
  },
  { id: "agents", label: "Agents", icon: <Bot size={16} /> },
  { id: "skills", label: "Skills", icon: <Layers size={16} /> },
  { id: "context", label: "上下文", icon: <Brain size={16} /> },
  { id: "plugins", label: "插件", icon: <Blocks className="size-4" aria-hidden="true" /> },
];

export function SettingsDialog({
  tab,
  context,
  project,
  agents,
  onTab,
  onClose,
  onModelsChange,
  skills,
  current,
  apply,
  onUseSkill,
  onRetrySkills,
}: {
  context: ContextProps;
  project: ReactNode;
  agents: ReactNode;
  tab: SettingsTab | null;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onModelsChange: () => void;
  skills: SkillSummary[];
  current: string[];
  apply: (ids: string[]) => void;
  onUseSkill: (skillId: SkillId) => void;
  onRetrySkills: () => void;
}) {
  const { user } = useAccount();
  return (
    <Dialog.Root open={tab !== null} onOpenChange={(open) => !open && onClose()}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#1c1b19]/30 backdrop-blur-[5px] transition-opacity duration-200 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 dark:bg-black/55" />
        <Dialog.Popup className="settings-shell fixed top-1/2 left-1/2 z-50 flex h-[min(660px,calc(100dvh-32px))] w-[min(910px,calc(100vw-32px))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl bg-panel shadow-lift ring-1 ring-line transition-[opacity,scale] duration-200 outline-none data-[ending-style]:scale-[0.97] data-[ending-style]:opacity-0 data-[starting-style]:scale-[0.97] data-[starting-style]:opacity-0 max-sm:inset-0 max-sm:h-dvh max-sm:w-screen max-sm:translate-x-0 max-sm:translate-y-0 max-sm:rounded-none">
          {tab && <Toasts inDialog />}
          <div className="flex h-14 shrink-0 items-center justify-between border-b border-line pr-3 pl-5 sm:h-12 sm:pl-5">
            <Dialog.Title className="text-base font-semibold tracking-tight">设置</Dialog.Title>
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
              className="flex shrink-0 gap-1 bg-sidebar p-2 sm:w-36 sm:flex-col sm:border-r sm:border-line sm:px-3 sm:py-4 max-sm:border-b max-sm:border-line"
            >
              {TABS.filter(
                (t) => user.admin || t.id === "context" || t.id === "agents" || t.id === "skills",
              ).map((item) => (
                <button
                  key={item.id}
                  type="button"
                  aria-current={tab === item.id ? "page" : undefined}
                  onClick={() => onTab(item.id)}
                  className={cx(
                    "flex h-9 shrink-0 cursor-pointer items-center gap-2 rounded-lg px-3 text-[13px] transition-colors max-sm:flex-1 max-sm:justify-center max-sm:px-1",
                    tab === item.id
                      ? "bg-chip font-medium text-fg"
                      : "text-muted hover:bg-hover hover:text-fg",
                  )}
                >
                  <span className="max-sm:hidden">{item.icon}</span>
                  {item.label}
                </button>
              ))}
            </nav>
            <div
              key={tab}
              className="settings-body min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-6"
            >
              {tab === "agents" && agents}
              {tab === "skills" && (
                <SkillGroups
                  account={user.id}
                  skills={skills}
                  current={current}
                  select={apply}
                  management={
                    user.admin ? (
                      <Plugins skillOnly reload={onRetrySkills} onUse={onUseSkill} />
                    ) : null
                  }
                />
              )}
              {tab === "context" && (
                <>
                  <ContextPanel {...context} />
                  {project}
                </>
              )}
              {tab === "models" && <ModelsPanel onChange={onModelsChange} />}
              {tab === "plugins" && (
                <Plugins
                  reload={() => {
                    onRetrySkills();
                    onModelsChange();
                  }}
                  onUse={onUseSkill}
                />
              )}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

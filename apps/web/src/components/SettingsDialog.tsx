import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { useAccount } from "../Account.tsx";
import { SkillGroups, type CombinationProps } from "./SkillGroups.tsx";
import type { SkillId, SkillSummary } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { ContextPanel, type ContextProps } from "./ContextPanel.tsx";
import { X } from "lucide-react";
import { type ReactNode, useState, useEffect } from "react";
import { Plugins } from "./Plugins.tsx";
import { Toasts } from "../ui.tsx";
import { settingsSections, type SettingsTab } from "./Header.tsx";
import { ModelsPanel } from "./ModelSettings.tsx";

/* ---------- Dialog ---------- */

// Mount on the first visit. Keep drafts and scroll in this dialog until it closes.
function SettingsPage({ active, children }: { active: boolean; children: ReactNode }) {
  const [visited, visit] = useState(active);
  useEffect(() => {
    if (active) visit(true);
  }, [active]);
  if (!visited && !active) return null;
  return (
    <div
      hidden={!active}
      className="settings-body min-h-0 min-w-0 flex-1 overflow-y-auto p-4 sm:p-6"
    >
      {children}
    </div>
  );
}

export function SettingsDialog({
  tab: destination,
  context,
  project,
  agents,
  onTab,
  onClose,
  onModelsChange,
  skills,
  current,
  apply,
  label,
  disabled,
  onUseSkill,
  onRetrySkills,
}: {
  context: ContextProps;
  project: ReactNode;
  agents: ReactNode;
  tab: SettingsTab | "mcp" | null;
  onTab: (tab: SettingsTab) => void;
  onClose: () => void;
  onModelsChange: () => void;
  skills: SkillSummary[];
  current: string[];
  apply: CombinationProps["apply"];
  label?: string;
  disabled: boolean;
  onUseSkill: (skillId: SkillId) => void;
  onRetrySkills: () => void;
}) {
  const { user } = useAccount();
  const tab = destination === "mcp" ? "plugins" : destination;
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
          {tab && (
            <div
              className="flex min-h-0 flex-1 max-sm:flex-col"
              key={JSON.stringify([context.scope, context.sessionId])}
            >
              <div className="settings-nav">
                <ChoiceStrip
                  label="设置分类"
                  value={tab}
                  items={settingsSections(user.admin)}
                  onSelect={onTab}
                />
              </div>

              <SettingsPage active={tab === "agents"}>{agents}</SettingsPage>
              <SettingsPage active={tab === "skills"}>
                {user.admin ? (
                  <Plugins skillOnly reload={onRetrySkills} onUse={onUseSkill} />
                ) : (
                  <section>
                    <h2 className="text-lg font-semibold">技能库</h2>
                    {skills
                      .filter((s) => !s.id.startsWith("mcp-"))
                      .map((s) => (
                        <button
                          key={s.id}
                          disabled={disabled}
                          onClick={() => onUseSkill(s.id)}
                          className="block w-full cursor-pointer rounded-lg p-3 text-left text-sm hover:bg-hover"
                        >
                          <strong>{s.name}</strong>
                          <p className="text-muted">{s.description}</p>
                        </button>
                      ))}
                  </section>
                )}
              </SettingsPage>
              <SettingsPage active={tab === "team"}>
                <SkillGroups
                  active={tab === "team"}
                  account={user.id}
                  scope={context.scope}
                  skills={skills}
                  current={current}
                  apply={apply}
                  label={label}
                  disabled={disabled}
                />
              </SettingsPage>
              <SettingsPage active={tab === "context"}>
                <ContextPanel {...context} />
                {project}
              </SettingsPage>
              {user.admin && (
                <SettingsPage active={tab === "models"}>
                  <ModelsPanel onChange={onModelsChange} />
                </SettingsPage>
              )}
              {user.admin && (
                <SettingsPage active={tab === "plugins"}>
                  <Plugins
                    startMcp={destination === "mcp"}
                    reload={() => {
                      onRetrySkills();
                      onModelsChange();
                    }}
                    onUse={onUseSkill}
                  />
                </SettingsPage>
              )}
            </div>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

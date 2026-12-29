import { CraftMark } from "./CraftMark.tsx";
import { useAccount, states, type Presence } from "../Account.tsx";
import { Menu } from "@base-ui/react/menu";
import {
  Brain,
  Bot,
  UsersRound,
  UserRound,
  MenuIcon,
  Blocks,
  Check,
  Monitor,
  Moon,
  SlidersHorizontal,
  Layers,
  SquarePen,
  Sun,
  LogOut,
} from "lucide-react";
import type { ReactNode } from "react";
import { cx, IconButton, Tip } from "../ui.tsx";

export type ThemeChoice = "light" | "dark" | "system" | "graphite";
export type SettingsTab = "team" | "agents" | "skills" | "models" | "plugins" | "context";

export function settingsSections(admin: boolean) {
  const entries: { id: SettingsTab; label: string; icon: ReactNode; admin?: boolean }[] = [
    { id: "models", label: "模型", icon: <SlidersHorizontal size={16} />, admin: true },

    { id: "team", label: "共创团队", icon: <UsersRound size={16} /> },
    { id: "agents", label: "助手", icon: <Bot size={16} /> },
    { id: "skills", label: "技能库", icon: <Layers size={16} /> },
    { id: "context", label: "记忆与上下文", icon: <Brain size={16} /> },
    { id: "plugins", label: "插件", icon: <Blocks size={16} />, admin: true },
  ];
  return entries.filter((item) => admin || !item.admin);
}

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("garden-brand", className)}>
      <CraftMark />
      <span>CoCraft</span>
    </span>
  );
}

const menuItem =
  "flex h-10 cursor-pointer items-center gap-3 rounded-lg px-3 text-sm text-fg outline-none select-none data-[highlighted]:bg-hover";

function MenuLine({ icon, children }: { icon: ReactNode; children: ReactNode }) {
  return (
    <>
      <span className="text-muted">{icon}</span>
      <span className="flex-1">{children}</span>
    </>
  );
}

export function Header({
  documents,
  title,
  showNav,
  heading,
  onNewChat,

  onSettings,
  theme,
  onTheme,
}: {
  documents?: ReactNode;
  title?: string | null;
  showNav?: () => void;
  heading: string;
  onNewChat?: () => void;

  onSettings: (tab: SettingsTab) => void;
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
}) {
  const { user, change, logout, busy } = useAccount();
  const themes: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
    { value: "light", label: "浅色", icon: <Sun className="size-4" aria-hidden="true" /> },
    { value: "dark", label: "深色", icon: <Moon className="size-4" aria-hidden="true" /> },
    {
      value: "graphite",
      label: "石墨 · 跟随系统",
      icon: <Monitor className="size-4" aria-hidden="true" />,
    },
    { value: "system", label: "跟随系统", icon: <Monitor className="size-4" aria-hidden="true" /> },
  ];
  return (
    <header className="garden-header relative z-20 flex shrink-0 items-center gap-2 max-[410px]:gap-1">
      {showNav && (
        <IconButton label="展开侧栏" side="bottom" onClick={showNav}>
          <MenuIcon size={18} />
        </IconButton>
      )}
      <div className="min-w-0 flex-1 truncate text-sm font-semibold" title={title || heading}>
        {title || (heading === "个人工作台" ? <Wordmark /> : heading)}
      </div>
      {heading !== "共创房间" && (
        <a
          href="/workbench/#rooms"
          target="_blank"
          rel="noopener"
          className="desk-rooms"
          aria-label="共创房间"
        >
          <UsersRound size={17} />
          <span>共创房间</span>
        </a>
      )}
      {documents}
      {onNewChat && (
        <IconButton label="新对话" side="bottom" onClick={onNewChat}>
          <SquarePen className="size-[18px]" aria-hidden="true" />
        </IconButton>
      )}
      <Menu.Root>
        <Tip label="账户与设置" side="bottom">
          <Menu.Trigger
            aria-label="账户与设置"
            className="ml-1 flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-full border border-line bg-panel p-1 text-fg transition-colors hover:border-muted data-[popup-open]:border-muted sm:pr-3"
          >
            <span className="relative grid size-[30px] place-items-center rounded-full bg-accent/15 text-accent">
              <UserRound size={18} strokeWidth={2} aria-hidden="true" />
              <span
                aria-label={states[user.presence].name}
                className={cx(
                  "absolute right-0 bottom-0 size-2 rounded-full ring-2 ring-panel",
                  states[user.presence].color,
                )}
              />
            </span>
            <span className="hidden max-w-28 truncate text-sm font-medium sm:block">
              {user.username}
            </span>
          </Menu.Trigger>
        </Tip>
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
            <Menu.Popup className="genie-popup w-60 rounded-2xl bg-panel p-1.5 shadow-lift ring-1 ring-line">
              <div className="px-3 pt-2 pb-2.5">
                <div className="flex items-center justify-between gap-2">
                  <p className="truncate text-sm font-semibold text-fg" title={user.username}>
                    {user.username}
                  </p>
                  {user.admin && <span className="shrink-0 text-xs text-muted">管理员</span>}
                </div>
                <Menu.RadioGroup
                  aria-label="个人状态"
                  value={user.presence}
                  onValueChange={(value) => change(value as Presence)}
                  className="mt-3 flex rounded-full bg-chip p-1"
                >
                  {(Object.keys(states) as Presence[]).map((key) => (
                    <Menu.RadioItem
                      key={key}
                      value={key}
                      disabled={busy}
                      closeOnClick={false}
                      className="flex h-8 flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-full text-xs text-muted transition-colors outline-none data-[checked]:bg-panel data-[checked]:font-medium data-[checked]:text-fg data-[checked]:shadow-sm data-[highlighted]:ring-1 data-[highlighted]:ring-accent"
                    >
                      <span
                        className={cx(
                          "size-2 rounded-full transition-transform motion-reduce:transition-none",
                          states[key].color,
                          user.presence === key && "scale-125",
                        )}
                      />
                      {states[key].name}
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </div>
              <Menu.Separator className="mx-2 my-1 h-px bg-line" />
              <Menu.Group>
                <Menu.GroupLabel className="px-3 pt-1.5 pb-1 text-xs text-faint">
                  设置
                </Menu.GroupLabel>
                {settingsSections(user.admin).map((item) => (
                  <Menu.Item key={item.id} className={menuItem} onClick={() => onSettings(item.id)}>
                    <MenuLine icon={item.icon}>{item.label}</MenuLine>
                  </Menu.Item>
                ))}
              </Menu.Group>
              <Menu.Separator className="mx-2 my-1 h-px bg-line" />
              <Menu.Group>
                <Menu.GroupLabel className="px-3 pt-1.5 pb-1 text-xs text-faint">
                  外观
                </Menu.GroupLabel>
                <Menu.RadioGroup
                  value={theme}
                  onValueChange={(value) => onTheme(value as ThemeChoice)}
                >
                  {themes.map((item) => (
                    <Menu.RadioItem
                      key={item.value}
                      value={item.value}
                      className={menuItem}
                      closeOnClick={false}
                    >
                      <MenuLine icon={item.icon}>{item.label}</MenuLine>
                      <Menu.RadioItemIndicator>
                        <Check className="size-4 text-accent" aria-hidden="true" />
                      </Menu.RadioItemIndicator>
                    </Menu.RadioItem>
                  ))}
                </Menu.RadioGroup>
              </Menu.Group>
              <Menu.Separator className="mx-2 my-1 h-px bg-line" />
              <Menu.Item className={menuItem} disabled={busy} onClick={logout}>
                <MenuLine icon={<LogOut size={16} />}>退出登录</MenuLine>
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </header>
  );
}

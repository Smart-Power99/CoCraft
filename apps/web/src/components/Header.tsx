import { useAccount, states, type Presence } from "../Account.tsx";
import { Menu } from "@base-ui/react/menu";
import {
  Brain,
  History,
  Blocks,
  Check,
  ImagePlus,
  Monitor,
  Moon,
  Sparkles,
  SquarePen,
  Sun,
  LogOut,
} from "lucide-react";
import type { ReactNode } from "react";
import { cx, IconButton, Tip } from "../ui.tsx";

export type ThemeChoice = "light" | "dark" | "system";
export type SettingsTab = "models" | "plugins" | "context";

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("garden-brand", className)}>
      <svg aria-hidden="true" viewBox="-18 -18 36 36" width="30" height="30" fill="currentColor">
        {Array.from({ length: 10 }, (_, i) => (
          <ellipse key={i} rx="3.1" ry="8.6" cy="-8.6" transform={`rotate(${i * 36})`} />
        ))}
      </svg>
      CoCraft
    </span>
  );
}

export function HomeNav({ history, examples }: { history: () => void; examples: ReactNode }) {
  return (
    <nav className="garden-nav" aria-label="首页导航">
      {examples}
      <button type="button" onClick={history} aria-label="历史会话">
        <History size={16} />
        <span>历史会话</span>
      </button>
    </nav>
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
  examples,
  documents,
  title,
  onHome,
  onHistory,
  onNewChat,
  onGenerateImage,
  onSettings,
  theme,
  onTheme,
}: {
  examples: ReactNode;
  documents?: ReactNode;
  title?: string | null;
  onHome: () => void;
  onHistory: () => void;
  onNewChat?: () => void;
  onGenerateImage?: () => void;
  onSettings: (tab: SettingsTab) => void;
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
}) {
  const { user, change, logout, busy } = useAccount();
  const themes: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
    { value: "light", label: "浅色", icon: <Sun className="size-4" aria-hidden="true" /> },
    { value: "dark", label: "深色", icon: <Moon className="size-4" aria-hidden="true" /> },
    { value: "system", label: "跟随系统", icon: <Monitor className="size-4" aria-hidden="true" /> },
  ];
  return (
    <header className="garden-header relative z-20 flex shrink-0 items-center gap-2">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <button
          type="button"
          onClick={onHome}
          aria-label="CoCraft 首页"
          className="cursor-pointer rounded-lg px-1.5 py-1 text-[26px] leading-none text-fg transition-opacity hover:opacity-75 sm:text-[28px]"
        >
          <Wordmark />
        </button>
        {onNewChat ? (
          <IconButton label="历史会话" side="bottom" onClick={onHistory}>
            <History size={18} />
          </IconButton>
        ) : (
          <HomeNav history={onHistory} examples={examples} />
        )}
        {title && (
          <span className="ml-1 hidden min-w-0 truncate text-sm text-muted sm:block">{title}</span>
        )}
      </div>
      {documents}
      {onGenerateImage && (
        <IconButton label="生成图片" side="bottom" onClick={onGenerateImage}>
          <ImagePlus className="size-[18px]" aria-hidden="true" />
        </IconButton>
      )}
      {onNewChat && (
        <IconButton label="新对话" side="bottom" onClick={onNewChat}>
          <SquarePen className="size-[18px]" aria-hidden="true" />
        </IconButton>
      )}
      <Menu.Root>
        <Tip label="账户与设置" side="bottom">
          <Menu.Trigger
            aria-label="账户与设置"
            className="relative ml-1 flex size-10 cursor-pointer items-center justify-center rounded-full border border-line bg-sidebar text-ink transition-[background-color,transform] duration-150 hover:bg-chip active:scale-95 data-[popup-open]:bg-chip"
          >
            <span className="font-serif text-lg font-semibold">
              {user.username[0]?.toUpperCase()}
            </span>
            <span
              aria-label={states[user.presence].name}
              className={cx(
                "absolute right-0 bottom-0 size-3 rounded-full ring-2 ring-panel",
                states[user.presence].color,
              )}
            />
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
                {user.admin && (
                  <>
                    <Menu.Item className={menuItem} onClick={() => onSettings("models")}>
                      <MenuLine icon={<Sparkles className="size-4" aria-hidden="true" />}>
                        模型
                      </MenuLine>
                    </Menu.Item>
                    <Menu.Item className={menuItem} onClick={() => onSettings("plugins")}>
                      <MenuLine icon={<Blocks className="size-4" aria-hidden="true" />}>
                        插件
                      </MenuLine>
                    </Menu.Item>
                  </>
                )}
                <Menu.Item className={menuItem} onClick={() => onSettings("context")}>
                  <MenuLine icon={<Brain size={16} />}>记忆与上下文</MenuLine>
                </Menu.Item>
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

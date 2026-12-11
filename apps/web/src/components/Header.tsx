import { Menu } from "@base-ui/react/menu";
import {
  ArrowRightToLine,
  Blocks,
  Check,
  ImagePlus,
  Monitor,
  Moon,
  Plug,
  Sparkles,
  SquarePen,
  Sun,
  UserRound,
} from "lucide-react";
import type { ReactNode } from "react";
import { cx, IconButton, Tip } from "../ui.tsx";

export type ThemeChoice = "light" | "dark" | "system";
export type SettingsTab = "models" | "skills" | "mcp";

export function Wordmark({ className }: { className?: string }) {
  return (
    <span className={cx("font-serif font-bold tracking-[-0.02em]", className)}>
      C<span className="text-[#a77d4f] dark:text-[#c9a072]">o</span>Craft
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
  title,
  onHome,
  onHistory,
  onNewChat,
  onGenerateImage,
  onSettings,
  theme,
  onTheme,
}: {
  title?: string | null;
  onHome: () => void;
  onHistory: () => void;
  onNewChat?: () => void;
  onGenerateImage?: () => void;
  onSettings: (tab: SettingsTab) => void;
  theme: ThemeChoice;
  onTheme: (theme: ThemeChoice) => void;
}) {
  const themes: { value: ThemeChoice; label: string; icon: ReactNode }[] = [
    { value: "light", label: "浅色", icon: <Sun className="size-4" aria-hidden="true" /> },
    { value: "dark", label: "深色", icon: <Moon className="size-4" aria-hidden="true" /> },
    { value: "system", label: "跟随系统", icon: <Monitor className="size-4" aria-hidden="true" /> },
  ];
  return (
    <header className="relative z-20 flex h-16 shrink-0 items-center gap-2 border-b border-line px-3 sm:px-6">
      <div className="flex min-w-0 flex-1 items-center gap-1">
        <button
          type="button"
          onClick={onHome}
          aria-label="CoCraft 首页"
          className="cursor-pointer rounded-lg px-1.5 py-1 text-[26px] leading-none text-fg transition-opacity hover:opacity-75 sm:text-[28px]"
        >
          <Wordmark />
        </button>
        <IconButton label="历史会话" side="bottom" onClick={onHistory}>
          <ArrowRightToLine className="size-[18px]" aria-hidden="true" />
        </IconButton>
        {title && (
          <span className="ml-1 hidden min-w-0 truncate text-sm text-muted sm:block">{title}</span>
        )}
      </div>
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
            className="ml-1 flex size-10 cursor-pointer items-center justify-center rounded-full border border-line bg-sidebar text-ink transition-[background-color,transform] duration-150 hover:bg-chip active:scale-95 data-[popup-open]:bg-chip"
          >
            <UserRound className="size-5" aria-hidden="true" />
          </Menu.Trigger>
        </Tip>
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="end" sideOffset={8} className="z-50">
            <Menu.Popup className="genie-popup w-60 rounded-2xl bg-panel p-1.5 shadow-lift ring-1 ring-line">
              <div className="px-3 pt-2 pb-2.5">
                <p className="text-sm font-medium text-fg">本机访客</p>
                <p className="text-xs text-faint">内网测试环境 · 未启用登录</p>
              </div>
              <Menu.Separator className="mx-2 my-1 h-px bg-line" />
              <Menu.Group>
                <Menu.GroupLabel className="px-3 pt-1.5 pb-1 text-xs text-faint">
                  设置
                </Menu.GroupLabel>
                <Menu.Item className={menuItem} onClick={() => onSettings("models")}>
                  <MenuLine icon={<Sparkles className="size-4" aria-hidden="true" />}>
                    模型
                  </MenuLine>
                </Menu.Item>
                <Menu.Item className={menuItem} onClick={() => onSettings("skills")}>
                  <MenuLine icon={<Blocks className="size-4" aria-hidden="true" />}>技能</MenuLine>
                </Menu.Item>
                <Menu.Item className={menuItem} onClick={() => onSettings("mcp")}>
                  <MenuLine icon={<Plug className="size-4" aria-hidden="true" />}>
                    MCP 服务
                  </MenuLine>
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
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </header>
  );
}

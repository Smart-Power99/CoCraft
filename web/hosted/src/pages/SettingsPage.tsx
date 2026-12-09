import { ArrowLeft, Blocks, ChevronRight, Cpu, Plug, Shield, UserRound } from "lucide-react";
import { useEffect, useRef, useState, type MouseEvent } from "react";
import { navigate } from "../lib/router";
import { useIsDesktop } from "../lib/viewport";
import { useApp } from "../state/AppContext";
import { AccountSettings, SecuritySettings } from "./AccountSettings";
import { RoomAgentSettings } from "./RoomAgentSettings";
import { ModelSettings } from "./ModelSettings";
import { SkillSettings } from "./SkillSettings";
import { SkillPackages } from "./SkillPackages";
import { McpSettings } from "./McpSettings";
import { PersonalAgentSettings } from "./PersonalAgentSettings";
import { SettingsDisclosure } from "./SettingsControls";

const sections = [
  { id: "models", name: "模型", description: "选择对话模型，管理个人模型网关。", icon: Cpu },
  { id: "skills", name: "技能", description: "管理助手可用的技能和默认选项。", icon: Blocks },
  { id: "mcp", name: "MCP", description: "管理个人对话和房间私人工作区的工具连接。", icon: Plug },
  { id: "account", name: "账户", description: "管理个人资料和界面外观。", icon: UserRound },
  { id: "security", name: "安全", description: "管理登录密码和助手权限。", icon: Shield },
] as const;

type SectionId = (typeof sections)[number]["id"];
const aliases: Record<string, SectionId> = { appearance: "account", agents: "security", "room-agent": "security" };

function handleLink(event: MouseEvent<HTMLAnchorElement>, run: () => void) {
  if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
  event.preventDefault();
  run();
}

export function SettingsPage({ section }: { section: string | null }) {
  const { me, managedTools } = useApp();
  const isDesktop = useIsDesktop("(min-width: 768px)");
  const active = sections.find(item => item.id === section || item.id === aliases[section ?? ""])
    ?? (isDesktop ? sections[0] : undefined);
  const activeId = active?.id;
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLElement>(null);
  const previousSection = useRef<SectionId | undefined>(undefined);
  const [visited, setVisited] = useState<SectionId[]>([]);

  useEffect(() => {
    const last = previousSection.current;
    previousSection.current = activeId;
    if (activeId) setVisited(ids => ids.includes(activeId) ? ids : [...ids, activeId]);
    if (scroll.current) scroll.current.scrollTop = 0;
    const trigger = !activeId && last ? document.getElementById(`choose-${last}`) : null;
    (trigger ?? heading.current)?.focus({ preventScroll: true });
  }, [activeId]);

  if (!me) return null;

  return (
    <div className={`settings-page settings-layout${isDesktop ? " settings-layout--desktop" : ""}`}>
      {(isDesktop || !active) && (
        <aside className="settings-navigation">
          <a href="/" className="settings-back" onClick={event => handleLink(event, () => navigate("/"))}>
            <ArrowLeft aria-hidden="true" size={16} /> 返回 CoCraft
          </a>
          {isDesktop ? <p className="settings-navigation__title">设置</p> : (
            <h1 ref={heading} tabIndex={-1} className="settings-heading">设置</h1>
          )}
          <nav className="settings-directory" aria-label="设置分类">
            {sections.map(({ id, name, icon: Icon }) => (
              <a key={id} id={`choose-${id}`} href={`/settings?section=${id}`}
                aria-current={id === activeId ? "page" : undefined}
                onClick={event => handleLink(event, () => navigate(event.currentTarget.getAttribute("href")!, { fromSettingsIndex: !isDesktop }))}>
                <Icon aria-hidden="true" size={17} />
                <span>{name}</span>
                {!isDesktop && <ChevronRight aria-hidden="true" size={16} />}
              </a>
            ))}
          </nav>
        </aside>
      )}
      <main ref={scroll} className="settings-scroll" hidden={!active}>
        <div className="settings-inner">
          {active && (
            <header key={activeId} className="settings-detail__head">
              {!isDesktop && <a href="/settings" className="settings-back" onClick={event => handleLink(event, () => {
                if (history.state?.fromSettingsIndex) history.back();
                else navigate("/settings", { replace: true });
              })}>
                <ArrowLeft aria-hidden="true" size={16} /> 全部设置
              </a>}
              <h1 ref={heading} tabIndex={-1} className="settings-heading">{active.name}</h1>
              <p>{active.description}</p>
            </header>
          )}
          {sections.filter(item => item.id === activeId || visited.includes(item.id)).map(item => (
            <section key={item.id} id={`settings-${item.id}`} className="settings-content" aria-label={item.name} hidden={item.id !== activeId}>
              {item.id === "models" && <ModelSettings model={me.model} />}
              {item.id === "skills" && <><SkillSettings preferences={me.skillPreferences} />{managedTools && <SkillPackages />}</>}
              {item.id === "mcp" && (managedTools ? <McpSettings /> : <p className="settings-empty">当前部署未启用 MCP 连接。</p>)}
              {item.id === "account" && <AccountSettings />}
              {item.id === "security" && <>
                <SecuritySettings />
                {(managedTools || me.isAdmin) && <section className="settings-card" aria-labelledby="settings-agent-scope">
                  <h2 id="settings-agent-scope" className="settings-card__title">助手权限</h2>
                  {managedTools && <SettingsDisclosure title="个人助手" description="个人对话和私人工作区的指令与权限" initiallyOpen={section === "agents"}>
                    <PersonalAgentSettings model={me.model} />
                  </SettingsDisclosure>}
                  {me.isAdmin && <SettingsDisclosure title="房间 AI" description="管理员设置 · 作用于所有房间" initiallyOpen={section === "room-agent"}>
                    <RoomAgentSettings />
                  </SettingsDisclosure>}
                </section>}
              </>}
            </section>
          ))}
        </div>
      </main>
    </div>
  );
}

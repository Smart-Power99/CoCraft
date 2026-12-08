import { useEffect, useRef, useState } from "react";
import { ThemeSelect } from "../../../shared/ThemeSelect";
import { navigate } from "../lib/router";
import { useApp } from "../state/AppContext";
import { AccountSettings } from "./AccountSettings";
import { RoomAgentSettings } from "./RoomAgentSettings";
import { ModelSettings } from "./ModelSettings";
import { SkillSettings } from "./SkillSettings";
import { SkillPackages } from "./SkillPackages";
import { McpSettings } from "./McpSettings";
import { PersonalAgentSettings } from "./PersonalAgentSettings";

const sections = [
  { id: "account", name: "账号与安全", group: "个人" },
  { id: "appearance", name: "外观", group: "个人" },
  { id: "models", name: "对话模型", group: "个人" },
  { id: "agents", name: "个人助手", group: "个人", managed: true },
  { id: "skills", name: "技能", group: "工具" },
  { id: "mcp", name: "外部工具连接", group: "工具", managed: true },
  { id: "room-agent", name: "房间 AI", group: "管理员", admin: true },
];

export function SettingsPage({ section, isDesktop }: { section: string | null; isDesktop: boolean }) {
  const { me, managedTools } = useApp();
  const allowed = sections.filter(s => (!s.admin || me?.isAdmin) && (!s.managed || managedTools));
  const active = allowed.find(s => s.id === section);
  const heading = useRef<HTMLHeadingElement>(null);
  const scroll = useRef<HTMLDivElement>(null);
  const previous = useRef<string | undefined>(undefined);
  const [visited, setVisited] = useState<string[]>([]);
  useEffect(() => {
    const last = previous.current;
    previous.current = active?.id;
    if (active) setVisited(ids => ids.includes(active.id) ? ids : [...ids, active.id]);
    if (scroll.current) scroll.current.scrollTop = 0;
    const trigger = !active && last ? document.getElementById(`choose-${last}`) : null;
    (trigger ?? heading.current)?.focus({ preventScroll: true });
  }, [active]);
  if (!me) return null;

  return <div className="settings-page settings-book">
    <div ref={scroll} className="settings-scroll"><div className="settings-inner">
      <header className="settings-book-head">
        {active ? <button type="button" className="btn-link" onClick={() => {
          if (history.state?.fromSettingsIndex) history.back();
          else navigate("/settings", { replace: true });
        }} aria-label="全部设置">‹ 全部设置</button> : !isDesktop && <button type="button" className="btn-link" onClick={() => navigate("/")}>‹ 房间列表</button>}
        <h1 ref={heading} tabIndex={-1} className="settings-heading">{active?.name ?? "设置"}</h1>
      </header>
      {!active && <nav className="settings-directory" aria-label="设置分类">
        {[...new Set(allowed.map(s => s.group))].map(group => <section key={group}>
          <h2>{group}</h2>{allowed.filter(s => s.group === group).map(s => <button key={s.id} id={`choose-${s.id}`} type="button" aria-label={s.name}
            onClick={() => navigate(`/settings?section=${s.id}`, { fromSettingsIndex: true })}>
            <span>{s.name}</span><small>{s.id === "account" ? me.name : s.id === "models" ? (me.model.source === "own" ? me.model.own?.chatModel : me.model.defaultAvailable ? "平台模型" : "待配置") : s.id === "mcp" ? "MCP" : ""}</small>
            <span aria-hidden="true">›</span>
          </button>)}
        </section>)}
      </nav>}
      {allowed.filter(s => s === active || visited.includes(s.id)).map(s => <section key={s.id} id={`settings-${s.id}`} className="settings-content" aria-label={s.name} hidden={s !== active}>
        {s.id === "account" && <AccountSettings />}
        {s.id === "appearance" && <ThemeSelect />}
        {s.id === "models" && <ModelSettings model={me.model} />}
        {s.id === "room-agent" && <RoomAgentSettings />}
        {s.id === "agents" && <PersonalAgentSettings model={me.model} />}
        {s.id === "skills" && <><SkillSettings preferences={me.skillPreferences} />{managedTools && <SkillPackages />}</>}
        {s.id === "mcp" && <McpSettings />}
      </section>)}
    </div></div>
  </div>;
}

import { useState } from "react";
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
  { id: "models", name: "模型管理" },
  { id: "room-agent", name: "CoCraft AI", admin: true },
  { id: "agents", name: "个人 Agent", managed: true },
  { id: "skills", name: "技能管理" },
  { id: "mcp", name: "MCP 连接", managed: true },
  { id: "account", name: "账号安全" },
] as const;

export function SettingsPage({ isDesktop }: { isDesktop: boolean }) {
  const [section, setSection] = useState<(typeof sections)[number]["id"]>("models");
  const { me, managedTools } = useApp();
  if (!me) return null;
  const visibleSections = sections.filter(item => (!("admin" in item) || me.isAdmin) && (!("managed" in item) || managedTools));

  return (
    <div className="settings-page">
      {!isDesktop ? (
        <header className="topbar topbar--room">
          <div className="topbar__left">
            <button
              type="button"
              className="icon-btn"
              aria-label="返回房间列表"
              onClick={() => navigate("/")}
            >
              <svg width="20" height="20" viewBox="0 0 20 20" fill="none" aria-hidden="true">
                <path
                  d="M12.5 4.5L7 10l5.5 5.5"
                  stroke="currentColor"
                  strokeWidth="1.75"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                />
              </svg>
            </button>
            <h1 className="topbar__title">设置</h1>
          </div>
        </header>
      ) : null}

      <div className="settings-scroll">
        <div className="settings-inner">
          {isDesktop && <h1 className="settings-heading">设置</h1>}
          <nav className="settings-nav" aria-label="设置分类">
            {visibleSections.map(item => (
              <button key={item.id} type="button" aria-current={section === item.id ? "page" : undefined}
                aria-controls={`settings-${item.id}`} onClick={() => setSection(item.id)}>
                {item.name}
              </button>
            ))}
          </nav>
          <section id="settings-models" className="settings-content" aria-label="模型管理" hidden={section !== "models"}>
            <ModelSettings model={me.model} />
          </section>
          {me.isAdmin && <section id="settings-room-agent" className="settings-content" aria-label="CoCraft AI" hidden={section !== "room-agent"}>
            <RoomAgentSettings />
          </section>}
          <section id="settings-skills" className="settings-content" aria-label="技能管理" hidden={section !== "skills"}>
            <SkillSettings preferences={me.skillPreferences} />
            {managedTools && section === "skills" && <SkillPackages />}
          </section>
          {managedTools && <section id="settings-mcp" className="settings-content" aria-label="MCP 连接" hidden={section !== "mcp"}>
            {section === "mcp" && <McpSettings />}
          </section>}
          {managedTools && section === "agents" && <section id="settings-agents" className="settings-content" aria-label="个人 Agent">
            <PersonalAgentSettings model={me.model} />
          </section>}
          <section id="settings-account" className="settings-content" aria-label="账号安全" hidden={section !== "account"}>
            <AccountSettings />
          </section>
        </div>
      </div>
    </div>
  );
}

import { Blocks, ChevronRight, Search } from "lucide-react";
import { useState } from "react";
import { api } from "../api/client";
import { isApiError, type SkillPreferences } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { SettingsDialog, SettingsFeedback, SettingsSwitch } from "./SettingsControls";
import { SettingsSelect } from "./SettingsSelect";

export function SkillSettings({ preferences }: { preferences: SkillPreferences }) {
  const { skills, skillsFailed, loadSkills, setMe, handleUnauthenticated } = useApp();
  const [pending, setPending] = useState<string | null>(null);
  const [query, setQuery] = useState("");
  const [selected, setSelected] = useState<string>();
  const [reloading, setReloading] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const disabled = preferences.disabled.filter(slug => skills.some(item => item.slug === slug));
  const enabled = skills.filter(item => !disabled.includes(item.slug));
  const storedDefault = preferences.defaultSkill;
  const defaultSkill = storedDefault === "none" || storedDefault === "auto" ||
    enabled.some(item => item.slug === storedDefault) ? storedDefault : null;

  const match = query.trim().toLowerCase();
  const visible = skills.filter(item => `${item.name} ${item.slug} ${item.description}`.toLowerCase().includes(match));
  const active = skills.find(item => item.slug === selected);

  async function save(next: SkillPreferences, target: string) {
    setFeedback(null);
    setPending(target);
    try {
      const { me } = await api.updateSkillPreferences(next);
      setMe(me);
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setFeedback({ error: true, text: formatErrorMessage(error) });
    } finally {
      setPending(null);
    }
  }

  return (
    <section className="settings-card" aria-labelledby="settings-skill-title">
      <h2 id="settings-skill-title" className="settings-card__title">技能库</h2>
      {skillsFailed ? (
        <div className="settings-management">
          <p role="alert">暂时无法加载技能库。</p>
          <button type="button" className="btn btn--secondary" disabled={reloading}
            onClick={async () => {
              setReloading(true);
              try { await loadSkills(); } finally { setReloading(false); }
            }}>{reloading ? "加载中…" : "重试"}</button>
        </div>
      ) : (
        <>
          <div className="settings-row settings-row--field settings-skill-default">
            <div>
              <label htmlFor="settings-default-skill"><strong>默认技能</strong></label>
              <p className="field__hint">用于个人对话和个人工作区，发送时可以改选。</p>
            </div>
            <SettingsSelect id="settings-default-skill" value={defaultSkill ?? ""} disabled={pending !== null}
              onChange={value => void save({ disabled, defaultSkill: value || null }, "")} options={[
                { value: "", label: "个人默认不使用" },
                { value: "auto", label: "自动选择" },
                { value: "none", label: "不使用" },
                ...enabled.map(item => ({ value: item.slug, label: item.name })),
              ]} />
          </div>
          {skills.length > 0 && <label className="settings-search">
            <Search size={16} aria-hidden="true" />
            <input className="input" type="search" placeholder="搜索技能" aria-label="搜索技能"
              value={query} onChange={event => setQuery(event.target.value)} />
          </label>}
          {visible.length > 0 ? <ul className="settings-list">
            {visible.map(item => {
              const on = !disabled.includes(item.slug);
              return <li key={item.slug} className="settings-row settings-row--interactive">
                <button type="button" className="settings-row-link" onClick={() => setSelected(item.slug)}>
                  <Blocks size={16} aria-hidden="true" />
                  <span><strong>{item.name}</strong><span className="field__hint settings-truncate">{item.description}</span></span>
                  <ChevronRight size={15} aria-hidden="true" />
                </button>
                <SettingsSwitch label={`启用 ${item.name}`} checked={on} pending={pending === item.slug} disabled={pending !== null}
                  onChange={() => void save({
                    disabled: on ? [...disabled, item.slug] : disabled.filter(slug => slug !== item.slug),
                    defaultSkill: defaultSkill === item.slug ? null : defaultSkill,
                  }, item.slug)} />
              </li>;
            })}
          </ul> : <p className="settings-empty">{skills.length ? "没有匹配的技能。" : "此范围还没有可用技能。"}</p>}
        </>
      )}
      <SettingsFeedback message={feedback} />
      {active && <SettingsDialog title={active.name} detail onClose={() => setSelected(undefined)}>
        <p className="settings-skill-description">{active.description}</p>
        <dl className="settings-detail-list">
          <div><dt>技能 ID</dt><dd>{active.slug}</dd></div>
          {active.version && <div><dt>版本</dt><dd>{active.version}</dd></div>}
          <div><dt>状态</dt><dd>{disabled.includes(active.slug) ? "已停用" : "已启用"}</dd></div>
        </dl>
      </SettingsDialog>}
    </section>
  );
}

import { useState } from "react";
import { api } from "../api/client";
import { isApiError, type SkillPreferences } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";

export function SkillSettings({ preferences }: { preferences: SkillPreferences }) {
  const { skills, skillsFailed, loadSkills, setMe, handleUnauthenticated } = useApp();
  const [pending, setPending] = useState(false);
  const [reloading, setReloading] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);
  const disabled = preferences.disabled.filter(slug => skills.some(item => item.slug === slug));
  const enabled = skills.filter(item => !disabled.includes(item.slug));
  const storedDefault = preferences.defaultSkill;
  const defaultSkill = storedDefault === "none" || storedDefault === "auto" ||
    enabled.some(item => item.slug === storedDefault) ? storedDefault : null;

  async function save(next: SkillPreferences) {
    setFeedback(null);
    setPending(true);
    try {
      const { me } = await api.updateSkillPreferences(next);
      setMe(me);
      setFeedback({ error: false, text: "技能设置已保存。" });
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setFeedback({ error: true, text: formatErrorMessage(error) });
    } finally {
      setPending(false);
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
          <div className="settings-row settings-skill-default">
            <div>
              <label htmlFor="settings-default-skill"><strong>默认技能</strong></label>
              <p className="field__hint">用于个人对话和个人工作区，发送时可以改选。</p>
            </div>
            <select id="settings-default-skill" className="input" value={defaultSkill ?? ""} disabled={pending}
              onChange={event => void save({ disabled, defaultSkill: event.target.value || null })}>
              <option value="">个人默认不使用</option>
              <option value="auto">自动选择</option>
              <option value="none">不使用</option>
              {enabled.map(item => <option key={item.slug} value={item.slug}>{item.name}</option>)}
            </select>
          </div>
          {skills.length ? (
            <ul className="settings-list">
              {skills.map(item => {
                const on = !disabled.includes(item.slug);
                return (
                  <li key={item.slug} className="settings-row settings-skill-row">
                    <div>
                      <strong>{item.name}</strong>
                      <p className="field__hint">{item.description}</p>
                    </div>
                    <label className="settings-check settings-skill-check">
                      <input type="checkbox" aria-label={`启用 ${item.name}`} checked={on} disabled={pending}
                        onChange={event => void save({
                          disabled: event.target.checked ? disabled.filter(slug => slug !== item.slug) : [...disabled, item.slug],
                          defaultSkill: defaultSkill === item.slug ? null : defaultSkill,
                        })} />
                      启用
                    </label>
                  </li>
                );
              })}
            </ul>
          ) : <p className="settings-empty">服务端暂未安装技能。</p>}
        </>
      )}
      {feedback && <div className={`alert ${feedback.error ? "alert--danger" : "alert--ok"}`}
        role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
    </section>
  );
}

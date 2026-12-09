import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type RoomAgentConfig, type UpdateRoomAgent } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { SettingsSelect } from "./SettingsSelect";

export function RoomAgentSettings() {
  const { skills, skillsFailed, handleUnauthenticated } = useApp();
  const [config, setConfig] = useState<RoomAgentConfig>();
  const [attempt, setAttempt] = useState(0);
  const [loadError, setLoadError] = useState("");
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string }>();
  const [apiKey, setApiKey] = useState("");
  const [clearKey, setClearKey] = useState(false);

  useEffect(() => {
    const controller = new AbortController();
    setLoadError("");
    void api.getRoomAgent(controller.signal).then(setConfig).catch(error => {
      if (controller.signal.aborted) return;
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setLoadError(formatErrorMessage(error, "无法读取 CoCraft AI 设置。"));
    });
    return () => controller.abort();
  }, [attempt, handleUnauthenticated]);

  if (loadError) return (
    <div className="settings-card">
      <p role="alert">{loadError}</p>
      <button className="btn btn--secondary" type="button" onClick={() => setAttempt(value => value + 1)}>重试</button>
    </div>
  );
  if (!config) return <p className="loading-line" role="status">正在读取 CoCraft AI 设置…</p>;

  const draft = config;
  const custom = draft.source === "custom";

  function change(patch: Partial<RoomAgentConfig>) {
    setConfig({ ...draft, ...patch });
    setFeedback(undefined);
  }

  async function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const { source, instructions, replyMode, cooldownSeconds, temperature, maxOutputTokens, disabledSkills,
      vision, tools, contextWindow } = draft;
    const behavior = { instructions, replyMode, cooldownSeconds, temperature, maxOutputTokens, disabledSkills,
      vision, tools, contextWindow };
    const payload: UpdateRoomAgent = source === "custom" ? {
      ...behavior, source, baseURL: draft.baseURL ?? "", chatModel: draft.chatModel ?? "",
      apiKey: clearKey ? "" : apiKey.trim() || undefined,
    } : { ...behavior, source };
    setSaving(true);
    setFeedback(undefined);
    try {
      setConfig(await api.updateRoomAgent(payload));
      setApiKey("");
      setClearKey(false);
      setFeedback({ error: false, text: "CoCraft AI 设置已保存。" });
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      else setFeedback({ error: true, text: formatErrorMessage(error, "保存失败，请稍后重试。") });
    } finally {
      setSaving(false);
    }
  }

  return (
    <form className="settings-agent" onSubmit={save}>
      <fieldset className="settings-card settings-agent__section" aria-labelledby="agent-model-title" disabled={saving}>
        <div className="settings-section-head">
          <h2 id="agent-model-title" className="settings-card__title">CoCraft AI</h2>
          <span className="settings-state">所有房间</span>
        </div>
        <div className="field">
          <label className="field__label" htmlFor="agent-source">模型来源</label>
          <SettingsSelect id="agent-source" value={draft.source} disabled={saving} onChange={source => change({ source })} options={[
            { value: "default", label: "平台模型" },
            { value: "custom", label: "自定义模型" },
          ]} />
          {!custom && <p className="field__hint">{draft.platformModel || "平台模型尚未配置，请选择自定义模型。"}</p>}
        </div>
        {custom && <>
          <div className="field">
            <label className="field__label" htmlFor="agent-url">模型 API 地址</label>
            <input className="input input--mono" id="agent-url" type="url" maxLength={2048}
              placeholder="https://api.example.com/v1" value={draft.baseURL ?? ""} required
              onChange={event => change({ baseURL: event.target.value })} />
            <p className="field__hint">支持 OpenAI 兼容的 HTTPS 公网地址。</p>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="agent-model">模型 ID</label>
            <input className="input input--mono" id="agent-model" maxLength={180} value={draft.chatModel ?? ""} required
              onChange={event => change({ chatModel: event.target.value })} />
          </div>
          <div className="field">
            <label className="field__label" htmlFor="agent-key">API 密钥</label>
            <input className="input input--mono" id="agent-key" type="password" autoComplete="new-password"
              maxLength={4096} disabled={clearKey} value={apiKey}
              placeholder={draft.hasApiKey && !clearKey ? "已保存，留空沿用" : "由模型服务提供"}
              onChange={event => { setApiKey(event.target.value); setFeedback(undefined); }} />
            {draft.hasApiKey && <label className="settings-check">
              <input type="checkbox" checked={clearKey}
                onChange={event => { setClearKey(event.target.checked); setApiKey(""); }} />
              保存时清除密钥
            </label>}
          </div>
        </>}
        <details className="settings-connection">
          <summary>生成参数</summary>
          <div className="settings-agent__parameters settings-connection-fields">
            <div className="field">
              <label className="field__label" htmlFor="agent-temperature">温度</label>
              <input className="input" id="agent-temperature" type="number" min={0} max={2} step="any"
                placeholder="模型默认" value={draft.temperature ?? ""}
                onChange={event => change({ temperature: event.target.value ? event.target.valueAsNumber : null })} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="agent-tokens">最大输出 token</label>
              <input className="input" id="agent-tokens" type="number" min={64} max={32768} step={1}
                placeholder="模型默认" value={draft.maxOutputTokens ?? ""}
                onChange={event => change({ maxOutputTokens: event.target.value ? event.target.valueAsNumber : null })} />
            </div>
            <div className="field">
              <label className="field__label" htmlFor="agent-context-window">上下文窗口</label>
              <input className="input" id="agent-context-window" type="number" min={1024} max={2000000}
                placeholder="自动" value={draft.contextWindow ?? ""}
                onChange={event => change({ contextWindow: event.target.value ? event.target.valueAsNumber : null })} />
            </div>
            {(["vision", "tools"] as const).map(capability => <div className="field" key={capability}>
              <label className="field__label" htmlFor={`agent-capability-${capability}`}>{capability === "vision" ? "图片理解" : "工具调用"}</label>
              <SettingsSelect id={`agent-capability-${capability}`} value={draft[capability]?.toString() ?? ""}
                disabled={saving} onChange={value => change({ [capability]: value ? value === "true" : undefined })} options={[
                  { value: "", label: "随网关设置" },
                  { value: "true", label: "支持" },
                  { value: "false", label: "关闭" },
                ]} />
            </div>)}
          </div>
        </details>
      </fieldset>

      <fieldset className="settings-card settings-agent__section" aria-labelledby="agent-behavior-title" disabled={saving}>
        <h2 id="agent-behavior-title" className="settings-card__title">群聊行为</h2>
        <div className={draft.replyMode === "automatic" ? "settings-agent__parameters" : undefined}>
          <div className="field">
            <label className="field__label" htmlFor="agent-mode">回复方式</label>
            <SettingsSelect id="agent-mode" value={draft.replyMode} disabled={saving}
              onChange={replyMode => {
                const cooldown = draft.cooldownSeconds;
                change({
                  replyMode,
                  ...(replyMode === "mention" && !(Number.isInteger(cooldown) && cooldown >= 10 && cooldown <= 600)
                    ? { cooldownSeconds: 30 } : {}),
                });
              }} options={[
                { value: "automatic", label: "主动参与，也响应 @" },
                { value: "mention", label: "仅响应 @" },
              ]} />
          </div>
          {draft.replyMode === "automatic" && <div className="field">
            <label className="field__label" htmlFor="agent-cooldown">主动回复间隔（秒）</label>
            <input className="input" id="agent-cooldown" type="number" min={10} max={600} step={1}
              value={Number.isNaN(draft.cooldownSeconds) ? "" : draft.cooldownSeconds} required
              onChange={event => change({ cooldownSeconds: event.target.valueAsNumber })} />
          </div>}
        </div>
        <div className="field">
          <label className="field__label" htmlFor="agent-instructions">助手提示词</label>
          <textarea className="input settings-agent__instructions" id="agent-instructions" rows={3} maxLength={4000}
            value={draft.instructions} placeholder="例如：简明列出分歧，征求确认后再改作品"
            onChange={event => change({ instructions: event.target.value })} />
        </div>
      </fieldset>

      <fieldset className="settings-card settings-agent__section" aria-labelledby="agent-skills-title" disabled={saving}>
        <h2 id="agent-skills-title" className="settings-card__title">群聊技能</h2>
        {skillsFailed ? <p role="alert">技能库暂时无法读取。</p> : skills.length ? <div className="settings-agent__skills">
          {skills.map(item => {
            const enabled = !draft.disabledSkills.includes(item.slug);
            return <label className="settings-check" key={item.slug}>
              <input type="checkbox" checked={enabled} onChange={() => change({
                disabledSkills: enabled ? [...draft.disabledSkills, item.slug] : draft.disabledSkills.filter(slug => slug !== item.slug),
              })} />
              {item.name}
            </label>;
          })}
        </div> : <p className="settings-empty">还没有安装技能。</p>}
      </fieldset>

      <div className="settings-footer">
        <button className="btn btn--primary" type="submit" disabled={saving}>{saving ? "保存中…" : "保存设置"}</button>
        {feedback && <span className={feedback.error ? "room-create__err" : "field__hint"}
          role={feedback.error ? "alert" : "status"}>{feedback.text}</span>}
      </div>
    </form>
  );
}

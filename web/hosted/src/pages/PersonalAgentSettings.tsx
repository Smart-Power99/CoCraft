import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { AgentPermission, AgentSettings, Me } from "../api/types";
import { formatErrorMessage } from "../lib/validation";

const permissionLabels: Record<AgentPermission, string> = {
  skills: "使用技能", resources: "读取授权资源", input: "请求补充信息", integrations: "调用已授权连接及房间工具",
};
const available = Object.keys(permissionLabels) as AgentPermission[];

export function PersonalAgentSettings({ model }: { model: Me["model"] }) {
  const [kind, setKind] = useState<"chat" | "workspace">("chat");
  const [draft, setDraft] = useState<AgentSettings>();
  const [revision, retry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  const models = model.source === "own" ? model.own?.models ?? [] : [];

  useEffect(() => {
    const controller = new AbortController();
    setDraft(undefined);
    setFailed(false);
    setFeedback("");
    api.getAgentSettings(kind, controller.signal).then(setDraft).catch(error => {
      if (controller.signal.aborted) return;
      setFailed(true);
      setFeedback(formatErrorMessage(error));
    });
    return () => controller.abort();
  }, [kind, revision]);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setFailed(false);
    setFeedback("");
    try {
      setDraft(await api.saveAgentSettings(kind, draft));
      setFeedback("已保存");
    } catch (error) {
      setFailed(true);
      setFeedback(formatErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  const permissions = draft?.permissions ?? available;

  return <form className="settings-card settings-agent" onSubmit={event => { event.preventDefault(); void save(); }}>
    <div className="field">
      <label className="field__label" htmlFor="personal-agent-kind">使用场景</label>
      <select className="input" id="personal-agent-kind" value={kind} disabled={busy}
        onChange={event => setKind(event.target.value === "workspace" ? "workspace" : "chat")}>
        <option value="chat">个人对话</option>
        <option value="workspace">个人工作区</option>
      </select>
    </div>
    {draft ? <fieldset className="settings-agent__section settings-agent__controls" disabled={busy}>
      <label className="field">
        <span className="field__label">助手指令</span>
        <textarea className="input" rows={4} maxLength={4000} value={draft.instructions}
          onChange={event => setDraft({ ...draft, instructions: event.target.value })} />
      </label>
      {(models.length > 0 || draft.modelId) && <label className="field">
        <span className="field__label">模型</span>
        <select className="input" value={draft.modelId ?? ""} onChange={event => setDraft({ ...draft, modelId: event.target.value || null })}>
          <option value="">随模型设置</option>
          {draft.modelId && !models.includes(draft.modelId) && <option value={draft.modelId} disabled>{draft.modelId}</option>}
          {models.map(id => <option key={id} value={id}>{id}</option>)}
        </select>
      </label>}
      <details className="settings-connection">
        <summary>权限与输出限制</summary>
        <label className="field">
          <span className="field__label">输出 Token 上限</span>
          <input className="input" type="number" min={64} max={4096} placeholder="默认"
            value={draft.maxOutputTokens ?? ""} onChange={event => setDraft({
              ...draft, maxOutputTokens: event.target.value ? event.target.valueAsNumber : null,
            })} />
        </label>
        <div className="field" role="group" aria-label="允许运行的能力">
          {available.map(permission => <label key={permission}>
            <input type="checkbox" checked={permissions.includes(permission)} onChange={event => {
              const next = event.target.checked ? [...permissions, permission] : permissions.filter(value => value !== permission);
              setDraft({ ...draft, permissions: next });
            }} /> {permissionLabels[permission]}
          </label>)}
        </div>
      </details>
      <button className="btn btn--primary">保存</button>
    </fieldset> : !failed ? <p role="status">正在读取…</p>
      : <button type="button" className="btn btn--secondary" onClick={() => retry(count => count + 1)}>重试</button>}
    {feedback && <p role={failed ? "alert" : "status"}>{feedback}</p>}
  </form>;
}

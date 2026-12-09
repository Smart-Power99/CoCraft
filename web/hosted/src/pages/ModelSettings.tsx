import { Cpu, Globe } from "lucide-react";
import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, reasoningEffortLabels, type Me, type ReasoningEffort, type UpdateModelPayload } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { SettingsDialog, SettingsFeedback } from "./SettingsControls";
import { SettingsSelect } from "./SettingsSelect";

const modelLimit = 50;
const effortChoices = Object.keys(reasoningEffortLabels) as ReasoningEffort[];

export function ModelSettings({ model }: { model: Me["model"] }) {
  const { setMe, handleUnauthenticated } = useApp();
  const [editing, setEditing] = useState(false);
  const [verified, setVerified] = useState(false);
  const [baseURL, setBaseURL] = useState(model.own?.baseURL ?? "");
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [gatewayOpen, setGatewayOpen] = useState(!model.defaultAvailable && !model.own);
  const [clearKey, setClearKey] = useState(false);
  const [models, setModels] = useState(model.own?.models ?? []);
  const [chatModel, setChatModel] = useState(model.own?.chatModel ?? "");
  const [effortDraft, setEffortDraft] = useState<{ model: string; levels: ReasoningEffort[] }>();
  const [newModel, setNewModel] = useState("");
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pending, setPending] = useState<"read" | "save" | "source" | "default" | null>(null);
  const [feedback, setFeedback] = useState<{ error: boolean; text: string } | null>(null);

  const busy = pending !== null;
  const newId = newModel.trim();
  const modelEfforts = model.own?.reasoningEffortsByModel;
  const selectedEfforts = baseURL.trim() === model.own?.baseURL && modelEfforts && Object.hasOwn(modelEfforts, chatModel)
    ? modelEfforts[chatModel] ?? [] : [];
  const editedEfforts = effortDraft?.model === chatModel ? effortDraft.levels : undefined;
  const efforts = editedEfforts ?? selectedEfforts;
  const changed =
    baseURL.trim() !== (model.own?.baseURL ?? "") || Boolean(key.trim()) || clearKey ||
    chatModel !== (model.own?.chatModel ?? "") || models.length !== (model.own?.models.length ?? 0) ||
    models.some((id, index) => id !== model.own?.models[index]) ||
    Boolean(editedEfforts && effortChoices.some(level => editedEfforts.includes(level) !== selectedEfforts.includes(level)));
  const keyChange = clearKey ? "" : key.trim() || undefined;
  const available = catalog.filter(id => !models.includes(id));
  const { used, limit } = model.quota;

  function resetGateway() {
    setBaseURL(model.own?.baseURL ?? "");
    setKey("");
    setClearKey(false);
    setShowKey(false);
    setModels(model.own?.models ?? []);
    setChatModel(model.own?.chatModel ?? "");
    setEffortDraft(undefined);
    setNewModel("");
    setCatalog([]);
    setVerified(false);
    setFeedback(null);
  }

  function showError(error: unknown) {
    if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
    else setFeedback({ error: true, text: formatErrorMessage(error) });
  }

  async function readModels() {
    setFeedback(null);
    setCatalog([]);
    setVerified(false);
    setPending("read");
    try {
      const result = await api.checkModel({ baseURL: baseURL.trim(), apiKey: keyChange });
      const ids = [...new Set(result.models.filter(id => id.trim() && id.length <= 180))];
      setCatalog(ids);
      setVerified(true);
      setFeedback({ error: false, text: ids.length ? `已读取 ${ids.length} 个模型。` : "网关未返回模型，可手动添加模型 ID。" });
    } catch (error) {
      showError(error);
    } finally {
      setPending(null);
    }
  }

  async function persist(payload: UpdateModelPayload, action: "save" | "source" | "default") {
    setFeedback(null);
    setPending(action);
    try {
      const { me } = await api.updateModel(payload);
      setMe(me);
      if (action !== "source" && me.model.own) {
        setBaseURL(me.model.own.baseURL);
        setModels(me.model.own.models);
        setChatModel(me.model.own.chatModel);
        setEffortDraft(undefined);
        setKey("");
        setClearKey(false);
        setShowKey(false);
        setVerified(false);
        setEditing(false);
      }
      setFeedback({ error: false, text: action === "source" ? "模型来源已切换。" : action === "default" ? "默认模型已更新。" : "网关已保存。" });
    } catch (error) {
      showError(error);
    } finally {
      setPending(null);
    }
  }

  function addModel(event: FormEvent) {
    event.preventDefault();
    if (!newId || models.includes(newId) || models.length >= modelLimit) return;
    setModels([...models, newId]);
    if (!chatModel) setChatModel(newId);
    setNewModel("");
  }

  function removeModel(id: string) {
    const next = models.filter(item => item !== id);
    setModels(next);
    if (chatModel === id) setChatModel(next[0] ?? "");
    setFeedback(null);
  }

  function toggleEffort(level: ReasoningEffort) {
    const active = new Set(efforts);
    if (active.has(level)) active.delete(level);
    else active.add(level);
    setEffortDraft({ model: chatModel, levels: effortChoices.filter(choice => active.has(choice)) });
  }

  return (
    <>
      <section className="settings-card" aria-labelledby="settings-default-model-title">
        <h2 id="settings-default-model-title" className="settings-card__title">默认模型</h2>
        <div className="settings-row settings-row--field">
          <label htmlFor={model.source === "own" && model.own && model.userGatewayAllowed ? "settings-default-chat-model" : undefined}>
            <strong>对话模型</strong>
            <span className="field__hint">用于个人对话。房间 AI 有独立配置。</span>
          </label>
          {model.source === "own" && model.own && model.userGatewayAllowed ? (
            <SettingsSelect id="settings-default-chat-model" value={model.own.chatModel} disabled={busy}
              options={model.own.models.map(id => ({ value: id, label: id }))}
              onChange={chatModel => {
                const own = model.own;
                if (!own) return;
                void persist({ source: "own", baseURL: own.baseURL, models: own.models, chatModel }, "default");
              }} />
          ) : <span className="settings-value">{model.source === "own" && model.own ? model.own.chatModel : model.defaultAvailable ? "平台模型" : "未配置"}</span>}
        </div>
        {!editing && <SettingsFeedback message={feedback} />}
      </section>
      <section className="settings-card" aria-labelledby="settings-providers-title">
        <h2 id="settings-providers-title" className="settings-card__title">模型来源</h2>
        <ul className="settings-list">
          <li className="settings-row">
            <div className="settings-identity"><Cpu aria-hidden="true" size={18} />
              <span><strong>平台模型</strong><span className="field__hint">{model.defaultAvailable
                ? `今日已用 ${used} / ${limit} 次` : "管理员尚未配置"}</span></span>
            </div>
            {model.source === "default" && model.defaultAvailable ? <span className="settings-state">当前使用</span>
              : model.source === "own" && model.defaultAvailable &&
                <button type="button" className="btn btn--secondary" disabled={busy}
                  onClick={() => void persist({ source: "default" }, "source")}>使用平台模型</button>}
          </li>
          {model.userGatewayAllowed && <li className="settings-row">
            <div className="settings-identity"><Globe aria-hidden="true" size={18} />
              <span><strong>个人网关</strong><span className="field__hint">
                {model.own ? `${model.own.models.length} 个模型${model.source === "own" ? " · 当前使用" : ""}` : "OpenAI 兼容服务"}
              </span></span>
            </div>
            <div className="settings-row-actions">
              {model.source !== "own" && model.own &&
                <button type="button" className="btn btn--ghost" disabled={busy}
                  onClick={() => void persist({ source: "own" }, "source")}>使用</button>}
              <button type="button" className="btn btn--secondary" disabled={busy}
                onClick={() => { resetGateway(); setEditing(true); }}>{model.own ? "管理" : "连接网关"}</button>
            </div>
          </li>}
        </ul>
      </section>

      {model.userGatewayAllowed && editing && (
        <SettingsDialog title={model.own ? "个人网关" : "连接个人网关"} detail={!!model.own} dirty={changed || !!newId} busy={busy}
          onClose={() => { resetGateway(); setEditing(false); }}
          actions={<button type="button" className="btn btn--primary"
                disabled={busy || !changed || !baseURL.trim() || !chatModel}
                onClick={() => void persist({
                  source: "own", baseURL: baseURL.trim(), apiKey: keyChange,
                  models, chatModel, reasoningEfforts: editedEfforts, activate: model.source === "own" || !model.defaultAvailable,
                }, "save")}>{pending === "save" ? "保存中…" : model.source === "own" || !model.defaultAvailable ? "保存并使用" : "保存网关"}</button>}>
          <div className="settings-management">
              <div className="form-stack settings-connection-fields">
                {window.location.protocol === "http:" && <p className="alert alert--warn">当前页面使用 HTTP，网关密钥会通过网络明文传输。</p>}
                <div className="field">
                  <label className="field__label" htmlFor="set-gw-url">网关地址</label>
                  <input id="set-gw-url" className="input input--mono" type="url" data-settings-autofocus maxLength={2048}
                    placeholder="https://gateway.example.com/v1" value={baseURL} disabled={busy}
                    onChange={event => { setBaseURL(event.target.value); setEffortDraft(undefined); setCatalog([]); setVerified(false); setFeedback(null); }} />
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="set-gw-key">API 密钥</label>
                  <div className="inline-field">
                    <input id="set-gw-key" className="input input--mono" type={showKey ? "text" : "password"}
                      maxLength={4096} autoComplete="off" disabled={clearKey || busy} value={key}
                      placeholder={model.own?.hasApiKey && !clearKey ? "已保存，留空保持原密钥" : "输入网关密钥"}
                      onChange={event => { setKey(event.target.value); setCatalog([]); setVerified(false); setFeedback(null); }} />
                    <button type="button" className="btn btn--secondary" disabled={clearKey || busy}
                      onClick={() => setShowKey(!showKey)}>{showKey ? "隐藏" : "显示"}</button>
                  </div>
                  {model.own?.hasApiKey && (
                    <label className="settings-check">
                      <input type="checkbox" checked={clearKey} disabled={busy}
                        onChange={event => { setClearKey(event.target.checked); setKey(""); setCatalog([]); setVerified(false); setFeedback(null); }} />
                      保存时清除已保存的密钥
                    </label>
                  )}
                </div>
              </div>

            <div className="settings-row-actions settings-row-actions--start">
              <button type="button" className="btn btn--secondary" disabled={busy || !baseURL.trim()}
                onClick={() => void readModels()}>{pending === "read" ? "正在测试…" : verified ? "刷新网关模型" : "测试连接"}</button>
              {verified && <span className="settings-state">连接已验证</span>}
            </div>
            <SettingsFeedback message={feedback} />
            {models.length ? (
              <ul className="settings-list">
                {models.map(id => (
                  <li key={id} className="settings-row">
                    <code>{id}</code>
                    <div className="settings-row-actions">
                      {chatModel === id ? <span className="settings-state">默认</span> :
                        <button type="button" className="btn-link btn-link--compact" disabled={busy}
                          aria-label={`将 ${id} 设为默认`} onClick={() => { setChatModel(id); setFeedback(null); }}>设为默认</button>}
                      {(!model.own || models.length > 1) &&
                        <button type="button" className="btn-link btn-link--compact" disabled={busy}
                          aria-label={`移除 ${id}`} onClick={() => removeModel(id)}>移除</button>}
                    </div>
                  </li>
                ))}
              </ul>
            ) : null}

            <form className="field" onSubmit={addModel}>
              <label className="field__label" htmlFor="set-gw-model">添加模型 ID</label>
              <div className="inline-field settings-add">
                <input id="set-gw-model" className="input input--mono" type="text" maxLength={180}
                  value={newModel} placeholder="例如 chat" disabled={busy || models.length >= modelLimit}
                  onChange={event => setNewModel(event.target.value)} />
                <button type="submit" className="btn btn--secondary"
                  disabled={busy || !newId || models.includes(newId) || models.length >= modelLimit}>加入列表</button>
              </div>
              {newId && models.includes(newId) && <p className="field__hint">此模型已在列表中。</p>}
              {models.length >= modelLimit && <p className="field__hint">已达到 {modelLimit} 个模型的上限。</p>}
              {available.length > 0 && (
                <div className="settings-import">
                  <SettingsSelect label="网关返回的模型" disabled={busy || models.length >= modelLimit}
                    value={available.includes(newModel) ? newModel : ""} onChange={setNewModel} options={[
                      { value: "", label: "选择网关返回的模型", disabled: true },
                      ...available.map(id => ({ value: id, label: id })),
                    ]} />
                </div>
              )}
            </form>
            {chatModel && (
              <details className="settings-connection">
                <summary>思考强度</summary>
                <fieldset className="settings-efforts" aria-label="默认模型支持的思考档位">
                  <p className="field__hint">勾选默认模型「{chatModel}」在网关支持的档位。</p>
                  <div className="settings-efforts__choices">
                    {effortChoices.map(level => (
                      <label className="settings-check" key={level}>
                        <input type="checkbox" checked={efforts.includes(level)} disabled={busy}
                          onChange={() => toggleEffort(level)} />
                        {reasoningEffortLabels[level]}
                      </label>
                    ))}
                  </div>
                </fieldset>
              </details>
            )}
          </div>
        </SettingsDialog>
      )}
    </>
  );
}

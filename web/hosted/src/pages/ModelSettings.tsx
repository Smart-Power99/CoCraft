import { useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, reasoningEffortLabels, type Me, type ReasoningEffort, type UpdateModelPayload } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";

const modelLimit = 50;
const effortChoices = Object.keys(reasoningEffortLabels) as ReasoningEffort[];

export function ModelSettings({ model }: { model: Me["model"] }) {
  const { setMe, handleUnauthenticated } = useApp();
  const [baseURL, setBaseURL] = useState(model.own?.baseURL ?? "");
  const [key, setKey] = useState("");
  const [showKey, setShowKey] = useState(false);
  const [clearKey, setClearKey] = useState(false);
  const [models, setModels] = useState(model.own?.models ?? []);
  const [chatModel, setChatModel] = useState(model.own?.chatModel ?? "");
  const [effortDraft, setEffortDraft] = useState<{ model: string; levels: ReasoningEffort[] }>();
  const [newModel, setNewModel] = useState("");
  const [catalog, setCatalog] = useState<string[]>([]);
  const [pending, setPending] = useState<"read" | "save" | "source" | null>(null);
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

  function showError(error: unknown) {
    if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
    else setFeedback({ error: true, text: formatErrorMessage(error) });
  }

  async function readModels() {
    setFeedback(null);
    setCatalog([]);
    setPending("read");
    try {
      const result = await api.checkModel({ baseURL: baseURL.trim(), apiKey: keyChange });
      const ids = [...new Set(result.models.filter(id => id.trim() && id.length <= 180))];
      setCatalog(ids);
      setFeedback({ error: false, text: ids.length ? `已读取 ${ids.length} 个模型。` : "网关未返回模型，可手动添加模型 ID。" });
    } catch (error) {
      showError(error);
    } finally {
      setPending(null);
    }
  }

  async function persist(payload: UpdateModelPayload, action: "save" | "source") {
    setFeedback(null);
    setPending(action);
    try {
      const { me } = await api.updateModel(payload);
      setMe(me);
      if (action === "save" && me.model.own) {
        setBaseURL(me.model.own.baseURL);
        setModels(me.model.own.models);
        setChatModel(me.model.own.chatModel);
        setEffortDraft(undefined);
        setKey("");
        setClearKey(false);
        setShowKey(false);
      }
      setFeedback({ error: false, text: action === "save" ? "模型设置已保存。" : "已切换模型来源。" });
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
    setFeedback(null);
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
      <section className="settings-card settings-source" aria-labelledby="settings-source-title">
        <h2 id="settings-source-title" className="settings-card__title">模型来源</h2>
        <div className="settings-row">
          <div>
            <strong>平台模型</strong>
            <p className="field__hint">{model.defaultAvailable
              ? `今日已用 ${used} / ${limit} 次` : "管理员尚未配置"}</p>
          </div>
          {model.source === "default" && model.defaultAvailable
            ? <span className="settings-state">当前使用</span>
            : model.source === "own" && model.defaultAvailable &&
              <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
                onClick={() => void persist({ source: "default" }, "source")}>使用平台模型</button>}
        </div>
        {model.userGatewayAllowed && (
          <div className="settings-row">
            <div>
              <strong>个人网关</strong>
              <p className="field__hint">{model.own?.chatModel ?? "通过 LiteLLM 接入你的模型"}</p>
            </div>
            {model.source === "own" ? <span className="settings-state">当前使用</span>
              : model.own && <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
                onClick={() => void persist({ source: "own" }, "source")}>使用个人网关</button>}
          </div>
        )}
      </section>

      {model.userGatewayAllowed && (
        <section className="settings-card" aria-labelledby="settings-models-title">
          <div className="settings-section-head">
            <h2 id="settings-models-title" className="settings-card__title">模型列表</h2>
            {models.length > 0 && <span className="field__hint">{models.length} 个</span>}
          </div>
          <div className="settings-management">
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
            ) : <p className="settings-empty">添加一个模型 ID，或从网关读取模型。</p>}

            <details className="settings-connection" open={model.own ? undefined : true}>
              <summary>连接设置</summary>
              <div className="form-stack settings-connection-fields">
                {window.location.protocol === "http:" && <p className="alert alert--warn">当前页面使用 HTTP，网关密钥会通过网络明文传输。</p>}
                <div className="field">
                  <label className="field__label" htmlFor="set-gw-url">网关地址</label>
                  <input id="set-gw-url" className="input input--mono" type="url" maxLength={2048}
                    placeholder="https://gateway.example.com/v1" value={baseURL} disabled={busy}
                    onChange={event => { setBaseURL(event.target.value); setEffortDraft(undefined); setCatalog([]); setFeedback(null); }} />
                  <p className="field__hint">使用 HTTPS 公网地址</p>
                </div>
                <div className="field">
                  <label className="field__label" htmlFor="set-gw-key">API 密钥</label>
                  <div className="inline-field">
                    <input id="set-gw-key" className="input input--mono" type={showKey ? "text" : "password"}
                      maxLength={4096} autoComplete="off" disabled={clearKey || busy} value={key}
                      placeholder={model.own?.hasApiKey && !clearKey ? "已保存，留空保持原密钥" : "输入网关密钥"}
                      onChange={event => { setKey(event.target.value); setCatalog([]); setFeedback(null); }} />
                    <button type="button" className="btn btn--secondary" disabled={clearKey || busy}
                      onClick={() => setShowKey(!showKey)}>{showKey ? "隐藏" : "显示"}</button>
                  </div>
                  {model.own?.hasApiKey && (
                    <label className="settings-check">
                      <input type="checkbox" checked={clearKey} disabled={busy}
                        onChange={event => { setClearKey(event.target.checked); setKey(""); setCatalog([]); setFeedback(null); }} />
                      保存时清除已保存的密钥
                    </label>
                  )}
                </div>
              </div>
            </details>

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
              <div className="settings-import">
                <button type="button" className="btn-link btn-link--compact" disabled={busy || !baseURL.trim()}
                  onClick={() => void readModels()}>{pending === "read" ? "正在读取…" : "读取网关模型"}</button>
                {available.length > 0 && (
                  <select className="input" aria-label="网关返回的模型" disabled={busy || models.length >= modelLimit}
                    value={available.includes(newModel) ? newModel : ""} onChange={event => setNewModel(event.target.value)}>
                    <option value="" disabled>选择网关返回的模型</option>
                    {available.map(id => <option key={id} value={id}>{id}</option>)}
                  </select>
                )}
              </div>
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
            <div className="settings-footer">
              <button type="button" className="btn btn--primary"
                disabled={busy || !changed || !baseURL.trim() || !chatModel}
                onClick={() => void persist({
                  source: "own", baseURL: baseURL.trim(), apiKey: keyChange,
                  models, chatModel, reasoningEfforts: editedEfforts, activate: model.source === "own" || !model.defaultAvailable,
                }, "save")}>{pending === "save" ? "保存中…" : "保存更改"}</button>
              {changed && <span className="field__hint">有未保存的更改</span>}
            </div>
          </div>
        </section>
      )}
      {feedback && <div className={`alert ${feedback.error ? "alert--danger" : "alert--ok"}`}
        role={feedback.error ? "alert" : "status"}>{feedback.text}</div>}
    </>
  );
}

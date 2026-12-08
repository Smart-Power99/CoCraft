import { useEffect, useRef, useState, type FormEvent } from "react";
import { ThemeSelect } from "../shared/ThemeSelect";
import { api, errorText, type Settings } from "./api";

export function SettingsDialog({ initial, onSave, onClose }: {
  initial: Settings; onSave: (settings: Settings) => void; onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [draft, setDraft] = useState(initial);
  const [key, setKey] = useState("");
  const [clearKey, setClearKey] = useState(false);
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);
  const [checking, setChecking] = useState(false);
  const [models, setModels] = useState<string[]>();
  useEffect(() => {
    const opener = document.activeElement;
    const element = dialog.current;
    element?.showModal();
    return () => {
      element?.close();
      if (opener instanceof HTMLElement && opener.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  const settingsInput = () => {
    const values = { baseURL: draft.baseURL.trim(), chatModel: draft.chatModel.trim(), imageModel: draft.imageModel.trim() };
    return clearKey || key ? { ...values, apiKey: clearKey ? "" : key } : values;
  };
  async function checkGateway() {
    setChecking(true);
    setModels(undefined);
    setError("");
    try {
      const { models } = await api<{ models: string[] }>("/api/settings/models", "POST", settingsInput());
      setModels(models);
    } catch (failure) { setError(errorText(failure)); }
    finally { setChecking(false); }
  }
  async function save(event: FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const saved = await api<Settings>("/api/settings", "PUT", settingsInput());
      onSave(saved);
    } catch (failure) { setError(errorText(failure)); }
    finally { setSaving(false); }
  }
  return <dialog ref={dialog} aria-labelledby="settings-title" onCancel={onClose}>
    <form className="settings-form" onSubmit={save}>
      <div className="section-head"><h2 id="settings-title">设置</h2><button type="button" className="icon-button" aria-label="关闭设置" onClick={onClose}>×</button></div>
      <ThemeSelect />
      <label>LiteLLM 网关地址<input className="ui-field" type="url" required disabled={checking} placeholder="http://127.0.0.1:4000" value={draft.baseURL} onChange={e => { setDraft({ ...draft, baseURL: e.target.value }); setModels(undefined); }}/></label>
      <label>LiteLLM 网关密钥<input className="ui-field" type="password" autoComplete="off" disabled={clearKey || checking} value={key} onChange={e => { setKey(e.target.value); setModels(undefined); }} placeholder={initial.hasApiKey ? "已配置，留空保留现有密钥" : "输入网关访问密钥"}/></label>
      {initial.hasApiKey && <label className="clear-key"><input type="checkbox" checked={clearKey} disabled={checking} onChange={e => { setClearKey(e.target.checked); setModels(undefined); }}/>清除现有密钥</label>}
      <div className="gateway-check">
        <button type="button" className="subtle" disabled={saving || checking || !draft.baseURL.trim()} onClick={() => void checkGateway()}>{checking ? "正在读取…" : "读取模型列表"}</button>
        {models && <span role="status">{models.length ? `找到 ${models.length} 个模型` : "网关未返回可用模型"}</span>}
      </div>
      <datalist id="gateway-models">{models?.map(id => <option key={id} value={id}/>)}</datalist>
      <label>对话模型<input className="ui-field" list="gateway-models" value={draft.chatModel} onChange={e => setDraft({ ...draft, chatModel: e.target.value })} placeholder="LiteLLM 中配置的对话模型名"/></label>
      <label>图片模型<input className="ui-field" list="gateway-models" value={draft.imageModel} onChange={e => setDraft({ ...draft, imageModel: e.target.value })} placeholder="LiteLLM 中配置的图片模型名"/></label>
      {error && <p className="error" role="alert">{error}</p>}
      <div className="form-actions"><button type="button" className="subtle" onClick={onClose}>取消</button><button className="primary" disabled={saving || checking}>{saving ? "保存中…" : "保存设置"}</button></div>
    </form>
  </dialog>;
}

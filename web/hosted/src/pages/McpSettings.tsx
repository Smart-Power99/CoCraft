import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { McpServer } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RequestError } from "../components/RequestError";

const labels = { ready: "可用", unchecked: "待检查", disabled: "已停用", unavailable: "无法连接" };

export function McpSettings() {
  const { rooms } = useApp();
  const [room, setRoom] = useState("");
  const [servers, setServers] = useState<McpServer[]>([]);
  const [selected, setSelected] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const active = servers.find(item => item.id === selected);
  const scope = room || undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError("");
    api.mcpServers(scope, controller.signal).then(({ servers }) => {
      if (!controller.signal.aborted) setServers(servers);
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(formatErrorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, attempt]);

  async function change(work: () => Promise<{ server: McpServer }>) {
    setBusy(true);
    setError("");
    try {
      const { server } = await work();
      setServers(items => items.some(item => item.id === server.id)
        ? items.map(item => item.id === server.id ? server : item) : [...items, server]);
    } catch (cause) {
      setError(formatErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const endpoint = String(data.get("endpoint") ?? "").trim();
    const credential = String(data.get("credential") ?? "");
    void change(async () => {
      const result = await api.saveMcpServer(scope, active?.id, { endpoint, enabled: active?.enabled ?? true,
        expectedRevision: active?.revision ?? null, credential: data.has("clearCredential") ? null : credential || undefined });
      form.reset();
      setSelected(result.server.id);
      return result;
    });
  }

  return <section className="settings-card">
    <h2 className="settings-card__title">MCP 连接</h2>
    {loading && <p className="loading-line" role="status">读取外部工具连接…</p>}
    {loadError && <RequestError message={loadError} retryLabel="重新读取外部工具连接" onRetry={() => setAttempt(value => value + 1)} />}
    <label className="settings-tool-form">使用范围<select className="input" value={room} disabled={busy} onChange={event => {
      setServers([]); setSelected(""); setError(""); setRoom(event.target.value);
    }}>
      <option value="">个人对话</option>
      {rooms.filter(item => item.role !== "viewer").map(item => <option key={item.id} value={item.id}>{item.name} · 私人工作区</option>)}
    </select></label>
    <form className="settings-tool-form" onSubmit={save}>
      <label>连接<select className="input" value={selected} disabled={busy || loading || !!loadError} onChange={event => setSelected(event.target.value)}>
        <option value="">添加连接</option>
        {servers.map(item => <option key={item.id} value={item.id}>{item.endpoint}</option>)}
      </select></label>
      <div key={selected} className="settings-tool-form">
        <label>服务地址<input className="input" name="endpoint" type="url" required disabled={busy} defaultValue={active?.endpoint} maxLength={300} /></label>
        <label>访问令牌<input className="input" name="credential" type="password" autoComplete="off" disabled={busy} maxLength={2048} /></label>
        {active?.hasCredential && <label><input type="checkbox" name="clearCredential" disabled={busy} /> 清除当前令牌</label>}
      </div>
      <div><button className="btn btn--primary" disabled={busy || loading || !!loadError}>保存连接</button></div>
    </form>
    {error && <p className="alert alert--danger" role="alert">{error}</p>}
    {!loading && !loadError && !servers.length && <p className="empty-list-copy">此范围还没有外部工具连接。</p>}
    {servers.length > 0 && <ul className="settings-list">
      {servers.map(item => <li className="settings-row" key={item.id}>
        <div className="settings-tool-detail">
          <strong>{item.endpoint}</strong><p className="field__hint">{labels[item.status]}</p>
          {item.tools.length > 0 && <details>
            <summary>可用工具（{item.tools.length}）</summary>
            <ul>{item.tools.map(tool =>
              <li key={tool.name}>{tool.description}（{tool.risk === "write" ? "需批准写入" : "只读"}）</li>)}</ul>
          </details>}
        </div>
        <div className="run-wait__actions">
          <button type="button" className="btn btn--secondary btn--compact" disabled={busy || !item.enabled}
            onClick={() => void change(() => api.refreshMcpServer(scope, item))}>检查连接</button>
          <button type="button" className="btn btn--ghost btn--compact" disabled={busy}
            onClick={() => void change(() => api.saveMcpServer(scope, item.id, { endpoint: item.endpoint,
              enabled: !item.enabled, expectedRevision: item.revision }))}>{item.enabled ? "停用" : "启用"}</button>
        </div>
      </li>)}
    </ul>}
  </section>;
}

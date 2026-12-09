import { ChevronRight, Plug, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { McpServer } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RequestError } from "../components/RequestError";
import { SettingsDialog, SettingsFeedback, SettingsLoading, SettingsSwitch, type SettingsMessage } from "./SettingsControls";
import { SettingsSelect } from "./SettingsSelect";

const labels = { ready: "已连接", unchecked: "待检查", disabled: "已停用", unavailable: "连接失败" };

export function McpSettings() {
  const { rooms } = useApp();
  const [room, setRoom] = useState("");
  const [servers, setServers] = useState<McpServer[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState<{ id: string; action: "check" | "toggle" | "save" }>();
  const [feedback, setFeedback] = useState<SettingsMessage>();
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const active = servers.find(item => item.id === selected);
  const scope = room || undefined;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    api.mcpServers(scope, controller.signal).then(({ servers }) => {
      if (!controller.signal.aborted) setServers(servers);
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(formatErrorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [scope, attempt]);

  async function change(id: string, action: NonNullable<typeof pending>["action"], work: () => Promise<{ server: McpServer }>) {
    setPending({ id, action });
    setFeedback(undefined);
    try {
      const { server } = await work();
      setServers(items => items.some(item => item.id === server.id)
        ? items.map(item => item.id === server.id ? server : item) : [...items, server]);
      if (action === "save") {
        setEditing(false);
        setDirty(false);
        setSelected(null);
        setFeedback({ error: false, text: "连接配置已保存。" });
      } else if (action === "check") {
        setFeedback(server.status === "ready"
          ? { error: false, text: "连接检查通过。" }
          : { error: true, text: "检查未通过。请核对服务地址、凭据和部署许可。" });
      }
    } catch (cause) {
      setFeedback({ error: true, text: formatErrorMessage(cause) });
    } finally {
      setPending(undefined);
    }
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    const endpoint = String(data.get("endpoint") ?? "").trim();
    const credential = String(data.get("credential") ?? "");
    void change(active?.id ?? "", "save", () => api.saveMcpServer(scope, active?.id, {
      endpoint, enabled: active?.enabled ?? true, expectedRevision: active?.revision ?? null,
      credential: data.has("clearCredential") ? null : credential || undefined,
    }));
  }

  function open(id: string, edit: boolean) {
    setSelected(id);
    setEditing(edit);
    setDirty(false);
    setFeedback(undefined);
  }

  function close() {
    setSelected(null);
    setEditing(false);
    setDirty(false);
    setFeedback(undefined);
  }

  return <section className="settings-card" aria-labelledby="settings-mcp-list">
    <div className="settings-section-head">
      <h2 className="settings-card__title" id="settings-mcp-list">服务连接</h2>
      <button type="button" className="btn btn--secondary" disabled={!!pending || loading || !!loadError}
        onClick={() => open("", true)}><Plus size={15} aria-hidden="true" /> 添加连接</button>
    </div>
    <div className="settings-row settings-row--field">
      <label htmlFor="settings-mcp-scope"><strong>使用范围</strong><span className="field__hint">连接只在所选的私人空间可用。</span></label>
      <SettingsSelect id="settings-mcp-scope" value={room} disabled={!!pending} onChange={nextRoom => {
        setServers([]); close(); setRoom(nextRoom);
      }} options={[
        { value: "", label: "个人对话" },
        ...rooms.filter(item => item.role !== "viewer").map(item => ({ value: item.id, label: `${item.name} · 私人工作区` })),
      ]} />
    </div>
    {loading ? <SettingsLoading label="正在读取 MCP 连接" /> : loadError
      ? <RequestError message={loadError} retryLabel="重试" onRetry={() => setAttempt(value => value + 1)} />
      : servers.length === 0 && <p className="settings-empty">此范围还没有连接。可添加部署允许的 MCP 服务。</p>}
    {!loading && !loadError && servers.length > 0 && <ul className="settings-list">
      {servers.map(item => <li className="settings-row settings-row--interactive" key={item.id}>
        <button type="button" className="settings-row-link" onClick={() => open(item.id, false)} disabled={!!pending}>
          <Plug size={17} aria-hidden="true" />
          <span><strong>{item.endpoint}</strong><span className="field__hint">
            {pending?.id === item.id && pending.action === "check" ? "检查中…" : labels[item.status]}
            {item.status === "ready" && ` · ${item.tools.length} 个工具`}
          </span></span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <SettingsSwitch label={`启用 ${item.endpoint}`} checked={item.enabled} disabled={!!pending}
          pending={pending?.id === item.id && pending.action === "toggle"}
          onChange={() => void change(item.id, "toggle", () => api.saveMcpServer(scope, item.id, {
            endpoint: item.endpoint, enabled: !item.enabled, expectedRevision: item.revision,
          }))} />
      </li>)}
    </ul>}
    {selected === null && <SettingsFeedback message={feedback} />}
    {editing ? <SettingsDialog key="edit" title={active ? "编辑 MCP 连接" : "添加 MCP 连接"} dirty={dirty} busy={!!pending} onClose={close}
      actions={<button type="submit" form="settings-mcp-form" className="btn btn--primary" disabled={!!pending}>{pending ? "保存中…" : "保存连接"}</button>}>
      <form id="settings-mcp-form" className="settings-form" onSubmit={save} onChange={() => { setDirty(true); setFeedback(undefined); }}>
        <label className="field">
          <span className="field__label">服务地址</span>
          <input className="input" name="endpoint" type="url" required data-settings-autofocus disabled={!!pending} defaultValue={active?.endpoint} maxLength={300} placeholder="https://example.com/mcp" />
          <span className="field__hint">Streamable HTTP · 仅支持部署允许的地址</span>
        </label>
        <label className="field">
          <span className="field__label">访问令牌（可选）</span>
          <input className="input" name="credential" type="password" autoComplete="off" disabled={!!pending} maxLength={2048}
            placeholder={active?.hasCredential ? "已保存，留空保留" : undefined} />
        </label>
        {active?.hasCredential && <label className="settings-check"><input type="checkbox" name="clearCredential" disabled={!!pending} /> 保存时清除令牌</label>}
        <SettingsFeedback message={feedback} />
      </form>
    </SettingsDialog> : active && <SettingsDialog key="detail" title="MCP 连接" detail busy={!!pending} onClose={close}>
      <dl className="settings-detail-list">
        <div><dt>服务地址</dt><dd>{active.endpoint}</dd></div>
        <div><dt>传输方式</dt><dd>Streamable HTTP</dd></div>
        <div><dt>连接状态</dt><dd>{pending?.action === "check" ? "检查中…" : labels[active.status]}</dd></div>
        <div><dt>访问令牌</dt><dd>{active.hasCredential ? "已保存" : "未配置"}</dd></div>
      </dl>
      {active.tools.length > 0 && <details className="settings-connection">
        <summary>可用工具（{active.tools.length}）</summary>
        <ul className="settings-list">{active.tools.map(tool => <li className="settings-row" key={tool.name}>
          <span><strong>{tool.name}</strong><span className="field__hint">{tool.description}</span></span>
          <span className="settings-state">{tool.risk === "write" ? "写入需批准" : "只读"}</span>
        </li>)}</ul>
      </details>}
      <SettingsFeedback message={feedback} />
      <div className="settings-footer">
        <button type="button" className="btn btn--secondary" disabled={!!pending || !active.enabled}
          onClick={() => void change(active.id, "check", () => api.refreshMcpServer(scope, active))}>{pending?.action === "check" ? "检查中…" : "测试连接"}</button>
        <button type="button" className="btn btn--secondary" disabled={!!pending} onClick={() => open(active.id, true)}>编辑连接</button>
      </div>
    </SettingsDialog>}
  </section>;
}

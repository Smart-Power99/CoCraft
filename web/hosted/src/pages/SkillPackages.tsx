import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { SkillPackage } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RequestError } from "../components/RequestError";

export function SkillPackages() {
  const { me, rooms, loadSkills } = useApp();
  const [scope, setScope] = useState("personal");
  const [items, setItems] = useState<SkillPackage[]>([]);
  const [selected, setSelected] = useState("");
  const [removing, setRemoving] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const roomId = scope.startsWith("room/") ? scope.slice(5) : undefined;
  const kind = roomId ? "room" : scope === "approved" ? "approved" : "personal";

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true); setLoadError("");
    api.skillPackages(kind, roomId, controller.signal).then(({ packages }) => {
      if (!controller.signal.aborted) setItems(packages);
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(formatErrorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [roomId, kind, attempt]);

  async function change(work: () => Promise<unknown>) {
    setBusy(true);
    setError("");
    try {
      await work();
      setItems((await api.skillPackages(kind, roomId)).packages);
      await loadSkills();
    } catch (cause) {
      setError(formatErrorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    void change(async () => {
      const doc = data.get("document");
      const files = data.getAll("references").filter((item): item is File => item instanceof File && Boolean(item.name));
      if (!(doc instanceof File) || doc.size > 256 * 1024 || files.length > 8 || files.some(file => file.size > 16 * 1024)) {
        throw new Error("技能正文最多 256 KiB，最多添加 8 份 16 KiB 的引用。");
      }
      const current = items.find(item => item.id === selected);
      const references = Object.fromEntries(await Promise.all(files.map(async file => [`references/${file.name}`, await file.text()])));
      await api.saveSkillPackage(kind, roomId, current?.id, { document: await doc.text(), references,
        expectedRevision: current?.revision ?? null });
      form.reset();
      setSelected("");
    });
  }

  return <section className="settings-card">
    <h2 className="settings-card__title">已安装技能</h2>
    {loading && <p className="loading-line" role="status">读取已安装技能…</p>}
    {loadError && <RequestError message={loadError} retryLabel="重新读取已安装技能" onRetry={() => setAttempt(value => value + 1)} />}
    <form className="settings-tool-form" onSubmit={upload}>
      <label>管理范围<select className="input" value={scope} disabled={busy} onChange={event => {
        setItems([]); setSelected(""); setRemoving(""); setError(""); setScope(event.target.value);
      }}>
        <option value="personal">仅自己</option>
        {me?.isAdmin && <option value="approved">管理员批准</option>}
        {rooms.filter(room => room.role === "owner").map(room =>
          <option key={room.id} value={`room/${room.id}`}>{room.name}</option>)}
      </select></label>
      <label>安装或更新<select className="input" value={selected} disabled={busy || loading || !!loadError} onChange={event => setSelected(event.target.value)}>
        <option value="">安装新技能</option>
        {items.map(item => <option key={item.id} value={item.id}>更新 {item.name}</option>)}
      </select></label>
      <label>SKILL.md<input className="input" name="document" type="file" accept=".md" required disabled={busy} /></label>
      <label>引用文件（可选）<input className="input" name="references" type="file" accept=".md,.txt,.csv,.json" multiple disabled={busy} /></label>
      <div><button className="btn btn--primary" disabled={busy || loading || !!loadError}>{selected ? "更新技能" : "安装技能"}</button></div>
    </form>
    {error && <p className="alert alert--danger" role="alert">{error}</p>}
    {!loading && !loadError && !items.length && <p className="empty-list-copy">此范围还没有安装技能。</p>}
    {items.length > 0 && <ul className="settings-list">
      {items.map(item => <li className="settings-row" key={item.id}>
        <div><strong>{item.name}</strong>{item.version && <p className="field__hint">版本 {item.version}</p>}</div>
        <div className="run-wait__actions">
          <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
            onClick={() => void change(() => api.setSkillPackage(kind, roomId, item, !item.enabled))}>{item.enabled ? "停用" : "启用"}</button>
          {removing === item.id ? <>
            <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
              onClick={() => void change(async () => {
                await api.removeSkillPackage(kind, roomId, item); setRemoving(""); setSelected("");
              })}>确认卸载</button>
            <button type="button" className="btn btn--ghost btn--compact" onClick={() => setRemoving("")}>取消</button>
          </> : <button type="button" className="btn btn--ghost btn--compact" disabled={busy}
            onClick={() => setRemoving(item.id)}>卸载</button>}
        </div>
      </li>)}
    </ul>}
  </section>;
}

import { Blocks, ChevronRight, Plus } from "lucide-react";
import { useEffect, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { SkillPackage } from "../api/types";
import { formatErrorMessage } from "../lib/validation";
import { useApp } from "../state/AppContext";
import { RequestError } from "../components/RequestError";
import { SettingsDialog, SettingsFeedback, SettingsLoading, SettingsSwitch, type SettingsMessage } from "./SettingsControls";
import { SettingsSelect } from "./SettingsSelect";

const sources = { personal: "仅自己", room: "房间", approved: "管理员批准" };

export function SkillPackages() {
  const { me, rooms, loadSkills } = useApp();
  const [scope, setScope] = useState("personal");
  const [items, setItems] = useState<SkillPackage[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<SettingsMessage>();
  const [loadError, setLoadError] = useState("");
  const [loading, setLoading] = useState(true);
  const [attempt, setAttempt] = useState(0);
  const roomId = scope.startsWith("room/") ? scope.slice(5) : undefined;
  const kind = roomId ? "room" : scope === "approved" ? "approved" : "personal";
  const active = items.find(item => item.id === selected);
  const busy = pending !== null;

  useEffect(() => {
    const controller = new AbortController();
    setLoading(true);
    setLoadError("");
    api.skillPackages(kind, roomId, controller.signal).then(({ packages }) => {
      if (!controller.signal.aborted) setItems(packages);
    }).catch(cause => {
      if (!controller.signal.aborted) setLoadError(formatErrorMessage(cause));
    }).finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => controller.abort();
  }, [roomId, kind, attempt]);

  function open(id: string | null, edit = false) {
    setSelected(id);
    setEditing(edit);
    setDirty(false);
    setRemoving(false);
    setFeedback(undefined);
  }

  async function change(id: string, work: () => Promise<void>) {
    setPending(id);
    setFeedback(undefined);
    try {
      await work();
      await loadSkills();
    } catch (cause) {
      setFeedback({ error: true, text: formatErrorMessage(cause) });
    } finally {
      setPending(null);
    }
  }

  function updateItem(item: SkillPackage) {
    setItems(current => current.some(entry => entry.id === item.id)
      ? current.map(entry => entry.id === item.id ? item : entry) : [...current, item]);
  }

  function upload(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    void change(active?.id ?? "", async () => {
      const doc = data.get("document");
      const files = data.getAll("references").filter((item): item is File => item instanceof File && Boolean(item.name));
      if (!(doc instanceof File) || doc.size > 256 * 1024 || files.length > 8 || files.some(file => file.size > 16 * 1024)) {
        throw new Error("技能正文最多 256 KiB，最多添加 8 份 16 KiB 的引用。");
      }
      const references = Object.fromEntries(await Promise.all(files.map(async file => [`references/${file.name}`, await file.text()])));
      const result = await api.saveSkillPackage(kind, roomId, active?.id, {
        document: await doc.text(), references, expectedRevision: active?.revision ?? null,
      });
      updateItem(result.package);
      open(null);
      setFeedback({ error: false, text: active ? "技能已更新。" : "技能已安装。" });
    });
  }

  function remove(item: SkillPackage) {
    void change(item.id, async () => {
      await api.removeSkillPackage(kind, roomId, item);
      setItems(current => current.filter(entry => entry.id !== item.id));
      open(null);
      setFeedback({ error: false, text: "技能已卸载。" });
    });
  }

  return <section className="settings-card" aria-labelledby="settings-packages">
    <div className="settings-section-head">
      <h2 id="settings-packages" className="settings-card__title">已安装技能</h2>
      <button type="button" className="btn btn--secondary" disabled={busy || loading || !!loadError}
        onClick={() => open("", true)}><Plus size={15} aria-hidden="true" /> 安装技能</button>
    </div>
    <div className="settings-row settings-row--field">
      <label htmlFor="settings-skill-scope"><strong>管理范围</strong></label>
      <SettingsSelect id="settings-skill-scope" value={scope} disabled={busy} onChange={nextScope => {
        setItems([]); open(null); setScope(nextScope);
      }} options={[
        { value: "personal", label: "仅自己" },
        ...(me?.isAdmin ? [{ value: "approved", label: "管理员批准" }] : []),
        ...rooms.filter(room => room.role === "owner").map(room => ({ value: `room/${room.id}`, label: room.name })),
      ]} />
    </div>
    {loading ? <SettingsLoading label="正在读取已安装技能" /> : loadError
      ? <RequestError message={loadError} retryLabel="重试" onRetry={() => setAttempt(value => value + 1)} />
      : items.length === 0 && <p className="settings-empty">此范围还没有安装技能。</p>}
    {!loading && !loadError && items.length > 0 && <ul className="settings-list">
      {items.map(item => <li className="settings-row settings-row--interactive" key={item.id}>
        <button type="button" className="settings-row-link" onClick={() => open(item.id)} disabled={busy}>
          <Blocks size={16} aria-hidden="true" />
          <span><strong>{item.name}</strong><span className="field__hint">
            {sources[item.source]}{item.version && ` · ${item.version}`}
          </span></span>
          <ChevronRight size={15} aria-hidden="true" />
        </button>
        <SettingsSwitch label={`启用技能包 ${item.name}`} checked={item.enabled} pending={pending === item.id} disabled={busy}
          onChange={() => void change(item.id, async () => {
            const result = await api.setSkillPackage(kind, roomId, item, !item.enabled);
            updateItem(result.package);
          })} />
      </li>)}
    </ul>}
    {selected === null && <SettingsFeedback message={feedback} />}

    {editing ? <SettingsDialog key="edit" title={active ? "更新技能" : "安装技能"} dirty={dirty} busy={busy} onClose={() => open(null)}
      actions={<button type="submit" form="settings-skill-upload" className="btn btn--primary" disabled={busy}>
          {busy ? (active ? "正在更新…" : "正在安装…") : (active ? "更新技能" : "安装技能")}
        </button>}>
      <form id="settings-skill-upload" className="settings-form" onSubmit={upload} onChange={() => { setDirty(true); setFeedback(undefined); }}>
        <p className="field__hint">管理范围 · {roomId ? rooms.find(room => room.id === roomId)?.name : sources[kind]}</p>
        <label className="field"><span className="field__label">SKILL.md</span>
          <input className="input" name="document" type="file" accept=".md" required disabled={busy} data-settings-autofocus />
        </label>
        <label className="field"><span className="field__label">引用文件（可选）</span>
          <input className="input" name="references" type="file" accept=".md,.txt,.csv,.json" multiple disabled={busy} />
        </label>
        <SettingsFeedback message={feedback} />
      </form>
    </SettingsDialog> : active && <SettingsDialog key="detail" title={active.name} detail busy={busy} onClose={() => open(null)}>
      <p className="settings-skill-description">{active.description}</p>
      <dl className="settings-detail-list">
        <div><dt>来源</dt><dd>{sources[active.source]}</dd></div>
        {active.version && <div><dt>版本</dt><dd>{active.version}</dd></div>}
        <div><dt>状态</dt><dd>{active.enabled ? "已启用" : "已停用"}</dd></div>
      </dl>
      <SettingsFeedback message={feedback} />
      {removing ? <div className="settings-dialog__confirm">
        <p>卸载后，此范围无法再使用这个技能。</p>
        <div className="settings-row-actions">
          <button type="button" className="btn btn--secondary" disabled={busy} data-settings-autofocus onClick={() => setRemoving(false)}>保留</button>
          <button type="button" className="btn btn--danger-outline" disabled={busy} onClick={() => remove(active)}>{busy ? "卸载中…" : "确认卸载"}</button>
        </div>
      </div> : <div className="settings-footer">
        <button type="button" className="btn btn--secondary" disabled={busy} onClick={() => open(active.id, true)}>更新技能</button>
        <button type="button" className="btn btn--ghost" disabled={busy} onClick={() => setRemoving(true)}>卸载</button>
      </div>}
    </SettingsDialog>}
  </section>;
}

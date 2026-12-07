import { useEffect, useState } from "react";
import { api } from "../api/client";
import { isApiError, type RoomGoalSnapshot } from "../api/types";
import { formatConfirmTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";

export function RoomGoalEditor({ roomId, canEdit, onSaved }: { roomId: string; canEdit: boolean; onSaved: () => void }) {
  const [snapshot, setSnapshot] = useState<RoomGoalSnapshot>();
  const [draft, setDraft] = useState("");
  const [expectedRevision, setExpectedRevision] = useState(0);
  const [retry, setRetry] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const latest = snapshot?.goal;
  const conflict = Boolean(latest && latest.revision !== expectedRevision);

  useEffect(() => {
    const controller = new AbortController();
    api.getRoomGoal(roomId, controller.signal).then(data => {
      if (controller.signal.aborted) return;
      setSnapshot(data);
      setDraft(data.goal.text);
      setExpectedRevision(data.goal.revision);
    }).catch(cause => {
      if (!controller.signal.aborted) setError(formatErrorMessage(cause));
    });
    return () => controller.abort();
  }, [roomId, retry]);

  async function save() {
    if (!latest || conflict || busy) return;
    setBusy(true);
    setSaved(false);
    setError("");
    try {
      const { goal } = await api.saveRoomGoal(roomId, draft, expectedRevision);
      setSnapshot(current => current && { ...current, goal,
        history: current.history.some(item => item.revision === goal.revision) ? current.history : [goal, ...current.history] });
      setExpectedRevision(goal.revision);
      setDraft(goal.text);
      setSaved(true);
      onSaved();
    } catch (cause) {
      if (isApiError(cause) && cause.code === "goal_changed") {
        try { setSnapshot(await api.getRoomGoal(roomId)); }
        catch (readError) { setError(formatErrorMessage(readError)); return; }
      }
      setError(formatErrorMessage(cause));
    } finally { setBusy(false); }
  }

  async function older() {
    if (!snapshot?.nextBefore || busy) return;
    setBusy(true);
    setError("");
    try {
      const page = await api.getRoomGoal(roomId, undefined, snapshot.nextBefore);
      setSnapshot(current => current && { ...current, history: [...current.history, ...page.history], nextBefore: page.nextBefore });
    } catch (cause) { setError(formatErrorMessage(cause)); }
    finally { setBusy(false); }
  }

  return <div className="room-goal-editor">
    {error && <p className="room-create__err" role="alert">{error}</p>}
    {!latest && (error ? <button className="btn-link" type="button" onClick={() => { setError(""); setRetry(value => value + 1); }}>重试</button>
      : <p className="loading-line" role="status">读取共同目标…</p>)}
    {latest && (canEdit ? <form className="room-goal-editor" onSubmit={event => { event.preventDefault(); void save(); }}>
      <label className="field">
        <span className="field__label">目标或简介</span>
        <textarea className="input" value={draft} rows={4} maxLength={500} disabled={busy}
          onChange={event => { setDraft(event.target.value); setSaved(false); }} />
      </label>
      {conflict && <div className="room-goal-editor">
        <p className="room-goal-text">当前目标：{latest.text || "已清空"}</p>
        <button className="btn-link" type="button" onClick={() => { setExpectedRevision(latest.revision); setError(""); }}>
          看过了，保留我的修改
        </button>
      </div>}
      <div className="room-content-dialog__actions">
        <button className="btn btn--primary btn--compact" type="submit"
          disabled={busy || conflict || latest.text === draft.trim()}>{busy ? "处理中…" : "保存目标"}</button>
        {saved && <span role="status">已保存</span>}
      </div>
    </form> : <p className="room-goal-text">{latest.text || "房间还没有设置共同目标。"}</p>)}
    {snapshot && snapshot.history.length > 0 && <details>
      <summary>目标记录</summary>
      <ol className="notes-confirmed-list room-goal-history">{snapshot.history.map(item => <li key={item.revision}>
        <p className="room-goal-text">{item.text || "清空了目标"}</p>
        <span className="notes-confirmed-item__meta">{item.editedBy?.name} · {item.editedAt && formatConfirmTime(item.editedAt)}</span>
      </li>)}</ol>
      {snapshot.nextBefore !== null && <button className="btn-link" type="button" disabled={busy} onClick={() => void older()}>更早的记录</button>}
    </details>}
  </div>;
}

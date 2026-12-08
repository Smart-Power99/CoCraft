import { useEffect, useState } from "react";
import { api } from "../api/client";
import type { TaskMemory } from "../api/types";
import { formatErrorMessage } from "../lib/validation";

const emptyMemory: TaskMemory = { text: "", enabled: false, revision: null };

export function TaskMemoryControl({ sessionId }: { sessionId: string }) {
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TaskMemory>();
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState("");
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!open) return;
    const controller = new AbortController();
    setDraft(undefined);
    setFeedback("");
    setFailed(false);
    api.getTaskMemory(sessionId, controller.signal).then(setDraft).catch(error => {
      if (controller.signal.aborted) return;
      setFailed(true);
      setFeedback(formatErrorMessage(error));
    });
    return () => controller.abort();
  }, [open, sessionId, attempt]);

  async function change(clear: boolean) {
    if (!draft || busy) return;
    setBusy(true);
    setFailed(false);
    setFeedback("");
    try {
      if (clear) {
        await api.clearTaskMemory(sessionId);
        setDraft(emptyMemory);
      } else {
        setDraft(await api.saveTaskMemory(sessionId, draft));
      }
      setFeedback(clear ? "已清空" : "已保存");
    } catch (error) {
      setFailed(true);
      setFeedback(formatErrorMessage(error));
    } finally {
      setBusy(false);
    }
  }

  return <details className="settings-card" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>任务记忆</summary>
    {open && (draft ? <form className="settings-agent" onSubmit={event => { event.preventDefault(); void change(false); }}>
      <label>
        <input type="checkbox" checked={draft.enabled} disabled={busy}
          onChange={event => setDraft({ ...draft, enabled: event.target.checked })} /> 启用
      </label>
      <label className="field">
        <span className="field__label">本会话记忆</span>
        <textarea className="input" rows={3} maxLength={2000} value={draft.text} disabled={busy}
          onChange={event => setDraft({ ...draft, text: event.target.value })} />
      </label>
      <div className="studio-draft-actions">
        <button className="btn btn--primary btn--compact" disabled={busy}>保存</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={busy || draft.revision === null}
          onClick={() => void change(true)}>清空</button>
      </div>
    </form> : !failed && <p className="loading-line" role="status">正在读取…</p>)}
    {open && feedback && <p role={failed ? "alert" : "status"}>{feedback}</p>}
    {open && failed && !draft && <button type="button" className="btn btn--secondary btn--compact"
      onClick={() => setAttempt(value => value + 1)}>重新读取任务记忆</button>}
  </details>;
}

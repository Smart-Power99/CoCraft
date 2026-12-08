import { useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import type { WorkMergeProposal } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatErrorMessage } from "../lib/validation";

export function WorkMergeReview({ roomId, versionId, onSaved }: {
  roomId: string; versionId: string; onSaved: (id: string) => void;
}) {
  const [proposal, setProposal] = useState<WorkMergeProposal>();
  const [text, setText] = useState("");
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef<string | undefined>(undefined);

  async function load() {
    setBusy(true); setError("");
    try {
      const result = await api.getWorkMerge(roomId, versionId);
      setProposal(result); setConfirmed(false); requestId.current = undefined;
      if (result.supported) setText(result.proposedText);
    } catch (error) { setError(formatErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy || !proposal?.supported || !confirmed) return;
    setBusy(true); setError("");
    try {
      const result = await api.saveWorkMerge(roomId, versionId, { clientId: requestId.current ??= generateClientId(),
        text, expectedHeadVersionId: proposal.headVersionId, confirmed: true });
      onSaved(result.id);
    } catch (error) { setError(formatErrorMessage(error)); }
    finally { setBusy(false); }
  }

  return <section className="work-merge" aria-label="合并审阅">
    {!proposal && <button type="button" className="btn btn--secondary btn--compact" disabled={busy} onClick={() => void load()}>
      {busy ? "正在整理…" : "整理与共同版的合并建议"}
    </button>}
    {proposal && !proposal.supported && <p role="status">{proposal.reason}</p>}
    {proposal?.supported && <form className="room-content-form" onSubmit={save} aria-label="审阅合并建议">
      <p id="merge-review-help">{proposal.conflictCount ? `有 ${proposal.conflictCount} 处冲突，请逐处取舍并删除冲突标记。` : "未发现行冲突，请检查合并后的内容。"}保存后会新增候选，供房主决定采用。</p>
      <label htmlFor="merge-review-text">合并后的作品内容（必填）</label>
      <textarea id="merge-review-text" name="mergedText" className="input work-merge__text" rows={12} maxLength={30_000} required
        aria-describedby="merge-review-help" disabled={busy} value={text} onChange={event => {
          setText(event.target.value); setConfirmed(false); requestId.current = undefined;
        }} />
      <label className="work-reference-option"><input type="checkbox" name="confirmed" required checked={confirmed} disabled={busy}
        onChange={event => setConfirmed(event.target.checked)} />我已检查内容并处理所有冲突</label>
      <div className="room-content-dialog__actions">
        <button type="submit" className="btn btn--primary btn--compact" disabled={busy}>{busy ? "正在保存…" : "保存合并候选"}</button>
        <button type="button" className="btn btn--secondary btn--compact" disabled={busy} onClick={() => {
          setProposal(undefined); setError("");
        }}>放弃本次合并</button>
      </div>
    </form>}
    {error && <p role="alert" className="room-create__err">{error}</p>}
  </section>;
}

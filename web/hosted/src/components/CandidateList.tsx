import { useEffect, useState } from "react";
import { api } from "../api/client";
import { candidateLabels, type CandidatePage } from "../api/types";
import { formatConfirmTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";

export function CandidateList({ roomId, revision, onOpen }: { roomId: string; revision: number; onOpen: (id: string) => void }) {
  const [cursors, setCursors] = useState<number[]>([]);
  const [page, setPage] = useState<CandidatePage>();
  const [refresh, setRefresh] = useState(0);
  const [error, setError] = useState("");
  const [actionError, setActionError] = useState("");
  const [busy, setBusy] = useState(false);
  const before = cursors.at(-1);
  useEffect(() => {
    const controller = new AbortController();
    setError("");
    api.getCandidates(roomId, before, controller.signal).then(result => {
      if (!controller.signal.aborted) setPage(result);
    }).catch(cause => { if (!controller.signal.aborted) setError(formatErrorMessage(cause)); });
    return () => controller.abort();
  }, [roomId, before, revision, refresh]);

  async function decide(id: string, title: string, status: "declined" | "withdrawn") {
    const action = status === "declined" ? "将候选标为未采用" : "撤回候选";
    if (!window.confirm(`${action}《${title}》？房间成员仍可查看这个版本。`)) return;
    setBusy(true);
    setActionError("");
    try { await api.decideCandidate(roomId, id, status); }
    catch (cause) { setActionError(formatErrorMessage(cause)); }
    finally { setBusy(false); setRefresh(value => value + 1); }
  }

  return <>
    {error && <p role="alert">{error} <button type="button" className="btn-link" onClick={() => setRefresh(value => value + 1)}>重试</button></p>}
    {actionError && <p role="alert">{actionError}</p>}
    {!page && !error && <p role="status">读取候选…</p>}
    {page && (page.candidates.length ? <ul className="candidate-list">
      {page.candidates.map(item => <li key={item.id}>
        <div className="candidate-list__heading">
          <button type="button" className="btn-link" onClick={() => onOpen(item.id)}>{item.title}</button>
          <span>{candidateLabels[item.status]}</span>
        </div>
        <div className="candidate-list__meta">
          <span>{item.author} · {formatConfirmTime(item.createdAt)}</span>
          {item.canDecline && <button type="button" className="btn-link btn-link--compact" disabled={busy}
            onClick={() => void decide(item.id, item.title, "declined")}>标为未采用</button>}
          {item.canWithdraw && <button type="button" className="btn-link btn-link--compact" disabled={busy}
            onClick={() => void decide(item.id, item.title, "withdrawn")}>撤回候选</button>}
        </div>
      </li>)}
    </ul> : <p>房间里还没有分享的候选。</p>)}
    {(before || page?.nextBefore) && <nav className="room-content-dialog__actions" aria-label="候选分页">
      {before && <button className="btn-link" onClick={() => { setPage(undefined); setCursors(cursors.slice(0, -1)); }}>上一页</button>}
      {page?.nextBefore && <button className="btn-link" onClick={() => { setPage(undefined); setCursors([...cursors, page.nextBefore!]); }}>下一页</button>}
    </nav>}
  </>;
}

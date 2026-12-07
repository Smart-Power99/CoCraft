import { candidateLabels, isApiError } from "../api/types";
import { CandidateList } from "./CandidateList";
import { downloadBlob } from "../lib/download";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "./RoomDialog";
import { api } from "../api/client";
import type { RoomNotes, RoomOperation, RoomProgress, RoomWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { stripLeadingTitle } from "../lib/markdownBlocks";
import { formatConfirmTime, formatDividerTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import type { UndoAutoResult } from "../state/useRoom";
import { ResultText, WorkPreview } from "./WorkPreview";
import { FavoriteVersions, useWorkFavorites } from "./WorkFavorites";
import { WorkVersionComparison } from "./WorkVersionComparison";

export type RoomSurface =
  | { view: "notes" | "favorites" | "progress" | "candidates" }
  | { view: "source" | "work"; id: string }
  | { view: "start"; text: string; sourceId?: string; baseId?: string }
  | null;

const operationLabels: Record<RoomOperation["kind"], string> = {
  generate: "生成",
  revise: "改版",
  submit: "发布",
  adopt: "采用",
  unadopt: "取消采用",
  auto: "AI 总结",
  undo: "撤回 AI 总结",
  export: "导出",
};
const statusLabels = { streaming: "进行中", done: "已完成", stopped: "已停止", failed: "失败" };

export function RoomContent({ roomId, memberId, operationsOpen, surface, open, onOperationStarted, onSource, onUndoAuto, onStageRefresh, onPrivateEdit, onUnconfirmed, canWrite, canAdopt, revision }:{
  roomId: string; memberId: string; operationsOpen: boolean; surface: RoomSurface; open: (surface: RoomSurface) => void;
  onOperationStarted: () => void; onSource: (id: string) => void;
  onUndoAuto?: (versionId: string) => Promise<UndoAutoResult>;
  onPrivateEdit: (work: RoomWork) => void;
  onStageRefresh?: () => void; onUnconfirmed?: (id: string) => void;
  canWrite: boolean; canAdopt: boolean; revision: number;
}) {
  const [operations, setOperations] = useState<RoomOperation[]>();
  const [notes, setNotes] = useState<RoomNotes>();
  const [progress, setProgress] = useState<RoomProgress>();
  const [work, setWork] = useState<RoomWork>();
  const [source, setSource] = useState<string>();
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmUndoAuto, setConfirmUndoAuto] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const { ids: favorites, setFavorite } = useWorkFavorites(roomId, memberId);
  const [refresh, setRefresh] = useState(0);
  const adoptionRequest = useRef<{ versionId: string; head: string | null; clientId: string } | null>(null);
  const noteRequest = useRef<string | undefined>(undefined);
  const view = surface?.view;
  const id = surface && "id" in surface ? surface.id : undefined;
  const readsOperations = operationsOpen || view === "start";

  useEffect(() => {
    const controller = new AbortController();
    const signal = controller.signal;
    setReadError("");
    function read<T>(request: Promise<T>, done: (value: T) => void) {
      request.then(value => { if (!signal.aborted) done(value); }).catch(error => {
        if (!signal.aborted) setReadError(formatErrorMessage(error));
      });
    }
    if (readsOperations) read(api.getOperations(roomId, signal), data => setOperations(data.operations));
    if (view === "notes") read(api.getNotes(roomId, signal), setNotes);
    if (view === "progress") read(api.getRoomProgress(roomId, signal), setProgress);
    if (view === "work" && id) read(api.getWork(roomId, id, signal), setWork);
    if (view === "source" && id) read(api.getSource(roomId, id, signal), item => setSource(item.text));
    return () => controller.abort();
  }, [roomId, readsOperations, view, id, revision, refresh]);

  function switchSurface(next: RoomSurface) {
    setNotice("");
    setSource(undefined);
    setConfirmUndoAuto(false);
    setCompareOpen(false);
    open(next);
  }

  function saveFavorite(id: string, saved: boolean) {
    setNotice("");
    try { setFavorite(id, saved); }
    catch { setNotice("当前浏览器无法保存收藏。"); }
  }

  async function run(action: () => Promise<void>) {
    setNotice("");
    setBusy(true);
    try { await action();setRefresh(value => value + 1); }
    catch (error) { setNotice(formatErrorMessage(error)); }
    finally { setBusy(false); }
  }

  async function adopt(version: RoomWork) {
    const { id, currentHead, staleBase } = version;
    if (staleBase && !window.confirm(currentHead
      ? "这个候选基于旧版本。确定替换当前采用版本？"
      : "这个候选基于历史版本。确定将它设为当前采用版本？")) return;
    let request = adoptionRequest.current;
    if (request?.versionId !== id || request.head !== currentHead) {
      request = { versionId: id, head: currentHead, clientId: generateClientId() };
      adoptionRequest.current = request;
    }
    setNotice("");
    setBusy(true);
    try {
      await api.adoptWork(roomId, id, currentHead, request.clientId, Boolean(staleBase));
      adoptionRequest.current = null;
      onStageRefresh?.();
      setRefresh(value => value + 1);
    } catch (cause) {
      setNotice(isApiError(cause) && cause.code === "head_changed"
        ? "共同版本刚刚更新。请查看当前采用版本后再决定。"
        : formatErrorMessage(cause, "采用结果未确认，请重试。"));
      if (isApiError(cause) && cause.status === 409) setRefresh(value => value + 1);
    } finally {
      setBusy(false);
    }
  }

  const error = readError ? <p className="room-create__err" role="alert">{readError}{" "}
    <button type="button" className="btn-link btn-link--compact" onClick={() => setRefresh(value => value + 1)}>重试</button>
  </p> : null;
  const actionError = notice ? <p className="room-create__err" role="alert">{notice}</p> : null;
  const close = () => switchSurface(null);
  const workNow = view === "work" && work?.id === id ? work : undefined;
  const versions = workNow?.versions ?? [];
  const comparing = compareOpen && versions.length > 1;
  const isFavorite = Boolean(workNow && favorites.includes(workNow.id));

  return <>
    {operationsOpen && <section className="chat-operations" aria-label="操作记录">
      <div className="chat-operations__toolbar">
        <button type="button" className="btn btn--secondary btn--compact" disabled={busy && !surface}
          onClick={() => void run(async () => { const result = await api.exportConfirmed(roomId); downloadBlob(new Blob([result.content], { type: "text/markdown;charset=utf-8" }), "房间确认事项.md"); })}>导出确认事项</button>
        {canWrite && <button type="button" className="btn btn--primary btn--compact"
          onClick={() => switchSurface({ view: "start", text: "" })}>发起操作</button>}
      </div>
      {error}
      {!surface && actionError}
      {!operations && !error && <p className="loading-line">读取操作…</p>}
      {operations?.length === 0 && <p className="empty-list-copy">还没有操作。</p>}
      {operations && operations.length > 0 && <ol className="chat-operations__list">{operations.map(item => <li key={item.id}
        data-kind={item.kind} data-status={item.status}>
        <div className="chat-operations__meta">
          <strong>{operationLabels[item.kind] ?? item.kind}</strong><span>{item.author}</span>
          <span role="status" className={`op-status op-status--${item.status}`}>
            <span className="op-status__dot" aria-hidden="true" />{statusLabels[item.status] ?? item.status}
          </span>
        </div>
        <p>{item.text}</p>
        {item.error && <p className="room-create__err">{item.error}</p>}
        <div className="chat-operations__links">
          {item.resultId && <button type="button" className="btn-link btn-link--compact"
            onClick={() => switchSurface({ view: "work", id: item.resultId! })}>查看作品版本</button>}
          {item.sourceId && <button type="button" className="btn-link btn-link--compact" onClick={() => onSource(item.sourceId!)}>查看原消息</button>}
        </div>
      </li>)}</ol>}
    </section>}

    {view === "candidates" && <Dialog title="房间候选" onClose={close}>
      <CandidateList roomId={roomId} revision={revision} onOpen={id => switchSurface({ view: "work", id })} />
    </Dialog>}

    {surface?.view === "start" && <Dialog key="start" title="发起操作" onClose={close}>
      <OperationForm roomId={roomId} initial={surface} operations={operations ?? []} onStarted={() => {
        setRefresh(value => value + 1);close();onOperationStarted();
      }} />
      {error}
    </Dialog>}

    {view === "progress" && <Dialog key="progress" title="房间进展" onClose={close}>
      {error}
      {progress?.roomId !== roomId ? !error && <p className="loading-line" role="status">读取进展…</p> :
        <div>
          {progress.goals.length > 0 && <section><h3>共享目标</h3><ul className="notes-confirmed-list">{progress.goals.map(goal =>
            <li key={goal.id}><button type="button" className="btn-link notes-confirmed-item__link" onClick={() => onSource(goal.id)}>{goal.text}</button></li>)}</ul></section>}
          {progress.adopted.length > 0 && <section><h3>已采用</h3><ul className="notes-confirmed-list">{progress.adopted.map(work =>
            <li key={work.versionId}><button type="button" className="btn-link notes-confirmed-item__link"
              onClick={() => switchSurface({ view: "work", id: work.versionId })}>{work.title}</button></li>)}</ul></section>}
          {progress.tasks.length > 0 && <section><h3>进行中</h3><ul className="notes-confirmed-list">{progress.tasks.map(task =>
            <li key={task.id}>{task.text}</li>)}</ul></section>}
          {progress.pendingCandidates.length > 0 && <section><h3>待采用</h3><ul className="notes-confirmed-list">{progress.pendingCandidates.map(work =>
            <li key={work.id}><button type="button" className="btn-link notes-confirmed-item__link"
              onClick={() => switchSurface({ view: "work", id: work.id })}>{work.title}</button></li>)}</ul></section>}
          {!progress.goals.length && !progress.adopted.length && !progress.tasks.length && !progress.pendingCandidates.length &&
            <p className="empty-list-copy">暂无已确认的进展。</p>}
        </div>}
    </Dialog>}

    {view === "notes" && <Dialog key="notes" title="聊天笔记" onClose={close}>
      {error}{actionError}
      {!notes && !error ? <p className="loading-line">读取笔记…</p> : null}
      {notes && <>
        <h3>已确认</h3>
        {notes.confirmed.length ? <ul className="notes-confirmed-list">{notes.confirmed.map(item => {
          const confirmTime = formatConfirmTime(item.confirmedAt);
          const metaParts = [item.confirmedBy, confirmTime].filter(Boolean);
          return <li key={item.id} className="notes-confirmed-item">
            <div className="notes-confirmed-item__main">
              <button type="button" className="btn-link btn-link--compact notes-confirmed-item__link" onClick={() => item.work
                ? switchSurface({ view: "work", id: item.id }) : onSource(item.id)}>{item.text}</button>
              {metaParts.length > 0 && <span className="notes-confirmed-item__meta">{metaParts.join(" · ")}</span>}
            </div>
            {(item.work ? canAdopt : canWrite) && <button type="button" className="notes-confirmed-item__cancel" disabled={busy}
              aria-label={`取消确认 ${Array.from(item.text).slice(0, 20).join("")}`}
              onClick={() => void run(async () => {
                await api.unconfirm(roomId, item.id);
                onUnconfirmed?.(item.id);
                if (item.work) onStageRefresh?.();
              })}>取消</button>}
          </li>;
        })}</ul> : <p>暂无。</p>}
        {notes.note ? <ResultText text={notes.note.text} notes /> : <p>还没有待办和待确认笔记。</p>}
        {!!notes.note?.sources.length && <details>
          <summary>相关原话</summary>
          <ul>{notes.note.sources.map(item => <li key={item.id}><button type="button" className="btn-link btn-link--compact"
            onClick={() => onSource(item.id)}>{item.author} · {item.text}</button></li>)}</ul>
        </details>}
        {notes.latest?.error && <p className="room-create__err" role="alert">{notes.latest.error}</p>}
        {notes.latest?.status === "streaming" && <p role="status">正在整理…</p>}
        {canWrite && <div className="room-content-dialog__actions">
          <button type="button" className="btn btn--primary btn--compact" disabled={busy || notes.latest?.status === "streaming"}
            onClick={() => void run(async () => {
              await api.updateNotes(roomId, noteRequest.current ??= generateClientId());
              noteRequest.current = undefined;
            })}>更新笔记</button>
        </div>}
      </>}
    </Dialog>}

    {view === "favorites" && <Dialog key="favorites" title="我的收藏" onClose={close}>
      {actionError}
      <FavoriteVersions roomId={roomId} ids={favorites} onRemove={id => saveFavorite(id, false)}
        onOpen={id => switchSurface({ view: "work", id })} />
    </Dialog>}

    {view === "work" && <Dialog key="work" title="作品版本"
      className={`room-content-dialog--work${comparing ? " room-content-dialog--comparing" : ""}`} onClose={close}>
      {error}{actionError}
      {!workNow && !error && <p className="loading-line">读取作品…</p>}
      {workNow && <>
        <h3>{workNow.title}</h3>
        {workNow.staleBase && <p className="status-banner status-banner--warn" role="status">这个候选基于较早的版本。</p>}
        <div className="work-dialog-meta">
          <span className={`work-dialog-meta__badge ${workNow.adopted ? "work-dialog-meta__badge--adopted" : "work-dialog-meta__badge--pending"}`}>
            {workNow.adopted ? "当前采用" : candidateLabels[workNow.candidateStatus ?? "pending"]}
          </span>
          {(workNow.origin === "auto" || workNow.author === "CoCraft AI") ? (
            <span className="work-dialog-meta__badge work-dialog-meta__badge--auto">AI 总结</span>
          ) : null}
          {workNow.author ? <span>{workNow.author}</span> : null}
          {workNow.createdAt ? <span className="ll-num">{formatDividerTime(workNow.createdAt)}</span> : null}
          {(!workNow.adopted || isFavorite) && <button type="button" className="btn-link btn-link--compact"
            onClick={() => saveFavorite(workNow.id, !isFavorite)}>{isFavorite ? "取消收藏" : "收藏候选"}</button>}
        </div>
        {versions.length > 0 && (
          <section className="work-versions" aria-label="版本历史">
            <div className="work-versions__head">
              <h4 className="work-versions__label">版本历史 · {versions.length === 50 ? "最近" : "共"} {versions.length} 版</h4>
              {versions.length > 1 && <button type="button" className="btn btn--secondary btn--compact" aria-expanded={comparing}
                aria-controls={comparing ? "work-version-comparison" : undefined}
                onClick={() => {
                  setConfirmUndoAuto(false);
                  setCompareOpen(value => !value);
                }}>{comparing ? "返回预览" : "对比版本"}</button>}
            </div>
            <ul className="work-versions__list">
              {versions.map((ver, idx) => {
                const isCurrent = ver.id === workNow.id;
                const versionNumber = versions.length - idx;
                const labelAuthor = ver.origin === "auto" ? "AI 总结" : ver.author;
                const timeText = formatConfirmTime(ver.createdAt);
                return (
                  <li key={ver.id}>
                    <button
                      type="button"
                      className={`work-version-btn${isCurrent ? " is-current" : ""}`}
                      aria-pressed={isCurrent}
                      onClick={() => switchSurface({ view: "work", id: ver.id })}
                    >
                      <span className="ll-num">v{versionNumber}</span>
                      <span>{labelAuthor}</span>
                      {timeText ? <span className="ll-num">{timeText}</span> : null}
                      {ver.adopted ? <span className="work-version-btn__adopted">采用</span> : null}
                      {favorites.includes(ver.id) ? <span className="work-version-btn__favorite">已收藏</span> : null}
                    </button>
                  </li>
                );
              })}
            </ul>
          </section>
        )}
        {comparing
          ? <WorkVersionComparison key={workNow.id} roomId={roomId} work={workNow} versions={versions} />
          : <WorkPreview text={stripLeadingTitle(workNow.text, workNow.title)} />}
        {!comparing && workNow.attachments?.map((file, index) => <img key={file.id} className="candidate-image"
          src={file.url} alt={`候选配图 ${index + 1}`} width={file.width} height={file.height} />)}
        {!comparing && confirmUndoAuto && workNow.autoUndo && (
          <div className="work-dialog-undo-confirm" role="region" aria-label="确认撤回 AI 总结">
            <p>撤回这次 AI 总结？方案会恢复到上一版，这一版会保留在历史里。</p>
            <div className="work-dialog-undo-confirm__actions">
              <button
                type="button"
                className="btn btn--secondary btn--compact"
                disabled={busy}
                onClick={() => setConfirmUndoAuto(false)}
              >
                取消
              </button>
              <button
                type="button"
                className="btn btn--danger btn--compact"
                disabled={busy}
                onClick={() => void (async () => {
                  if (!onUndoAuto) return;
                  setNotice("");
                  setBusy(true);
                  try {
                    const result = await onUndoAuto(workNow.id);
                    setConfirmUndoAuto(false);
                    if (result.ok) {
                      setRefresh((value) => value + 1);
                    } else {
                      setNotice(result.error);
                    }
                  } finally {
                    setBusy(false);
                  }
                })()}
              >
                {busy ? "撤回中…" : "确认撤回"}
              </button>
            </div>
          </div>
        )}
        {!comparing && <div className="room-content-dialog__actions">
          {workNow.staleBase && workNow.currentHead && <button type="button" className="btn btn--ghost btn--compact"
            onClick={() => switchSurface({ view: "work", id: workNow.currentHead! })}>查看当前采用版本</button>}
          {workNow.baseId && <button type="button" className="btn btn--ghost btn--compact"
            onClick={() => switchSurface({ view: "work", id: workNow.baseId! })}>查看基于版本</button>}
          {canAdopt && workNow.autoUndo && onUndoAuto && !confirmUndoAuto && (
            <button
              type="button"
              className="btn btn--danger-outline btn--compact"
              disabled={busy}
              onClick={() => {
                setNotice("");
                setConfirmUndoAuto(true);
              }}
            >
              撤回
            </button>
          )}
          {canWrite && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => { close(); onPrivateEdit(workNow); }}>私下修改此版</button>}
          {canWrite && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => switchSurface({ view: "start", text: "", baseId: workNow.id })}>继续改版</button>}
          {canAdopt && workNow.candidateStatus !== "declined" && workNow.candidateStatus !== "withdrawn" && (workNow.adopted ? (
            <button type="button" className="btn btn--danger-outline btn--compact" disabled={busy}
              onClick={() => void run(async () => {
                await api.unconfirm(roomId, workNow.id);
                onStageRefresh?.();
              })}>取消采用</button>
          ) : (
            <button type="button" className="btn btn--primary btn--compact" disabled={busy}
              onClick={() => void adopt(workNow)}>{workNow.staleBase ? "仍然采用" : "采用版本"}</button>
          ))}
        </div>}
      </>}
    </Dialog>}

    {view === "source" && <Dialog key={id} title="原消息" onClose={close}>
      {error}{source === undefined && !error ? <p className="loading-line">读取原消息…</p> : <p className="chat-original">{source}</p>}
    </Dialog>}
  </>;
}

function OperationForm({ roomId, initial, operations, onStarted }:{
  roomId: string; initial: Extract<RoomSurface, { view: "start" }>; operations: RoomOperation[]; onStarted: () => void;
}) {
  const [text, setText] = useState(initial.text);
  const [base, setBase] = useState(initial.baseId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const requestId = useRef<string | undefined>(undefined);
  const versions = [...new Map(operations.filter(item => item.resultId && ["generate", "revise", "submit", "auto"].includes(item.kind))
    .map(item => [item.resultId!, item.text])).entries()];
  if (initial.baseId && !versions.some(([id]) => id === initial.baseId)) versions.push([initial.baseId, "当前作品版本"]);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api.startOperation(roomId, {
        clientId: requestId.current ??= generateClientId(), text, sourceId: initial.sourceId, baseId: base || undefined,
      });
      onStarted();
    } catch (error) { setError(formatErrorMessage(error)); }
    finally { setBusy(false); }
  }

  return <form className="room-content-form" onSubmit={submit}>
    <label>要做什么<textarea autoFocus className="input" rows={4} maxLength={4000} required disabled={busy} value={text}
      onChange={event => { requestId.current = undefined;setText(event.target.value); }} /></label>
    <label>基于作品<select className="input" disabled={busy} value={base}
      onChange={event => { requestId.current = undefined;setBase(event.target.value); }}>
      <option value="">新建作品</option>
      {versions.map(([id, label]) => <option key={id} value={id}>{Array.from(label).slice(0, 50).join("")}</option>)}
    </select></label>
    {error && <p role="alert" className="room-create__err">{error}</p>}
    <div className="room-content-dialog__actions">
      <button type="submit" className="btn btn--primary btn--compact" disabled={busy || !text.trim()}>
        {busy ? "正在提交…" : base ? "发起改版" : "发起生成"}
      </button>
    </div>
  </form>;
}

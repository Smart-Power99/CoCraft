import { candidateLabels } from "../api/types";
import { CandidateList } from "./CandidateList";
import { downloadBlob } from "../lib/download";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { Dialog } from "./RoomDialog";
import { api } from "../api/client";
import { isApiError, type BuildTask, type RoomNotes, type RoomOperation, type RoomProgress, type RoomWork, type RunTask, type StageWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { stripLeadingTitle } from "../lib/markdownBlocks";
import { formatConfirmTime, formatDividerTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";
import type { UndoAutoResult } from "../state/useRoom";
import { ResultText, WorkPreview } from "./WorkPreview";
import { FavoriteVersions, useWorkFavorites } from "./WorkFavorites";
import { WorkVersionComparison } from "./WorkVersionComparison";
import { WorkMergeReview } from "./WorkMergeReview";
import { RoomGoalEditor } from "./RoomGoalEditor";
import { TaskBoard, TaskDetail, TaskLinkPicker, taskStatusLabels } from "./RoomTasks";
import { toast } from "./toast/toast";

export type RoomSurface =
  | { view: "notes" | "favorites" | "progress" | "goal" | "tasks" | "candidates" }
  | { view: "source" | "work" | "task"; id: string }
  | { view: "start"; text: string; sourceId?: string; discussionThroughId?: string; baseId?: string; baseTitle?: string }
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
  feedback: "反馈",
  rename: "重命名",
};
const statusLabels = { streaming: "进行中", done: "已完成", stopped: "已停止", failed: "失败" };

export function RoomContent({ roomId, memberId, operationsOpen, surface, open, onOperationStarted, onPrivateWork, onReferenceWork, onSource, onUndoAuto, onStageRefresh, onUnconfirmed, canWrite, isOwner, revision,
  tasks, works, activeRuns, creationEnabled }:{
  roomId: string; memberId: string; operationsOpen: boolean; surface: RoomSurface; open: (surface: RoomSurface) => void;
  onOperationStarted: () => void; onSource: (id: string) => void;
  onPrivateWork: (id: string) => void;
  onReferenceWork: (work: Pick<RoomWork, "id" | "title">) => void;
  onUndoAuto?: (versionId: string) => Promise<UndoAutoResult>;
  onStageRefresh?: () => void; onUnconfirmed?: (id: string) => void;
  canWrite: boolean; isOwner: boolean; revision: number;
  creationEnabled: boolean;
  tasks?: BuildTask[]; works: StageWork[]; activeRuns: (RunTask & { question?: string })[];
}) {
  const [operations, setOperations] = useState<RoomOperation[]>();
  const [notes, setNotes] = useState<RoomNotes>();
  const [progress, setProgress] = useState<RoomProgress>();
  const [work, setWork] = useState<RoomWork>();
  const [source, setSource] = useState<string>();
  const [directTask, setDirectTask] = useState<BuildTask>();
  const [readError, setReadError] = useState("");
  const [notice, setNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [confirmUndoAuto, setConfirmUndoAuto] = useState(false);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [compareOpen, setCompareOpen] = useState(false);
  const [renamingWork, setRenamingWork] = useState(false);
  const [renameTitle, setRenameTitle] = useState("");
  const [publicShareUrl, setPublicShareUrl] = useState<string>();
  const { ids: favorites, setFavorite } = useWorkFavorites(roomId, memberId);
  const [refresh, setRefresh] = useState(0);
  const adoptionRequest = useRef<{ versionId: string; head: string | null; clientId: string } | null>(null);
  const noteRequest = useRef<string | undefined>(undefined);
  const view = surface?.view;
  const id = surface && "id" in surface ? surface.id : undefined;
  const readsOperations = operationsOpen || view === "start";
  const listedTask = view === "task" && tasks?.find(task => task.id === id);
  const readTask = view === "task" && Boolean(tasks) && !listedTask;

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
    if (readTask && id) read(api.getTask(roomId, id, signal), data => setDirectTask(data.task));
    return () => controller.abort();
  }, [roomId, readsOperations, readTask, view, id, revision, refresh]);

  useEffect(() => {
    if (work && work.id === id) setRenameTitle(work.title);
  }, [id, work?.id, work?.title]);

  function switchSurface(next: RoomSurface) {
    setNotice("");
    setRenamingWork(false);
    setSource(undefined);
    setConfirmUndoAuto(false);
    setConfirmReplace(false);
    setCompareOpen(false);
    setPublicShareUrl(undefined);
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

  async function adopt(version: RoomWork, replaceStale = false) {
    const { id, headId } = version;
    let request = adoptionRequest.current;
    if (request?.versionId !== id || request.head !== headId) {
      request = { versionId: id, head: headId, clientId: generateClientId() };
      adoptionRequest.current = request;
    }
    setNotice("");
    setBusy(true);
    try {
      await api.adoptWork(roomId, id, headId, request.clientId, replaceStale);
      adoptionRequest.current = null;
      setConfirmReplace(false);
      onStageRefresh?.();
      setRefresh(value => value + 1);
    } catch (cause) {
      setNotice(isApiError(cause) && cause.code === "head_changed"
        ? "共同版本刚刚更新。请查看当前采用版本后再决定。"
        : formatErrorMessage(cause, "采用结果未确认，请重试。"));
      if (isApiError(cause) && cause.status === 409) {
        setConfirmReplace(false);
        setRefresh(value => value + 1);
      }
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
          {item.aiAssisted && item.kind !== "auto" && <span>AI 协助</span>}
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

    {surface?.view === "start" && <Dialog key="start" title={tasks ? "发起共创" : "发起操作"} onClose={close}>
      <OperationForm roomId={roomId} initial={surface} operations={operations ?? []}
        works={works} contributionsEnabled={Boolean(tasks)} fileCreationEnabled={creationEnabled} onPrivateWork={onPrivateWork} onStarted={versionId => {
          setRefresh(value => value + 1);
          switchSurface(versionId ? { view: "work", id: versionId } : null);
          onOperationStarted();
        }} />
      {error}
    </Dialog>}

    {view === "goal" && <Dialog key={roomId} title="共同目标" onClose={close}>
      <RoomGoalEditor roomId={roomId} canEdit={isOwner} onSaved={() => onStageRefresh?.()} />
    </Dialog>}

    {view === "tasks" && tasks && <Dialog key="tasks" title="任务" onClose={close}>
      <TaskBoard roomId={roomId} tasks={tasks} works={works} canWrite={canWrite} open={switchSurface}
        onChanged={() => onStageRefresh?.()} />
    </Dialog>}

    {view === "task" && tasks && <Dialog key="task" title="任务" onClose={close}>
      {error ?? (listedTask || directTask?.id === id
        ? <TaskDetail key={id} roomId={roomId} task={listedTask || directTask} meId={memberId} isOwner={isOwner}
            canWrite={canWrite} activeRuns={activeRuns} open={switchSurface}
            onChanged={() => { setRefresh(value => value + 1); onStageRefresh?.(); }} />
        : <p className="loading-line" role="status">读取任务…</p>)}
    </Dialog>}

    {view === "progress" && <Dialog key="progress" title="房间进展" onClose={close}>
      {error}
      {progress?.roomId !== roomId ? !error && <p className="loading-line" role="status">读取进展…</p> :
        <div>
          {progress.sharedGoal && <section><h3>共同目标</h3><p className="room-goal-text">{progress.sharedGoal.text}</p></section>}
          {progress.goals.length > 0 && <section><h3>已确认事项</h3><ul className="notes-confirmed-list">{progress.goals.map(goal =>
            <li key={goal.id}><button type="button" className="btn-link notes-confirmed-item__link" onClick={() => onSource(goal.id)}>{goal.text}</button></li>)}</ul></section>}
          {progress.adopted.length > 0 && <section><h3>已采用</h3><ul className="notes-confirmed-list">{progress.adopted.map(work =>
            <li key={work.versionId}><button type="button" className="btn-link notes-confirmed-item__link"
              onClick={() => switchSurface({ view: "work", id: work.versionId })}>{work.title}</button></li>)}</ul></section>}
          {progress.tasks.length > 0 && <section><h3>进行中</h3><ul className="notes-confirmed-list">{progress.tasks.map(task =>
            <li key={task.id}>{task.text}</li>)}</ul></section>}
          {progress.pendingCandidates.length > 0 && <section><h3>待采用</h3><ul className="notes-confirmed-list">{progress.pendingCandidates.map(work =>
            <li key={work.id}><button type="button" className="btn-link notes-confirmed-item__link"
              onClick={() => switchSurface({ view: "work", id: work.id })}>{work.title}</button></li>)}</ul></section>}
          {Boolean(progress.buildTasks?.length) && <section className="room-progress-list"><h3>开放任务</h3><ul className="notes-confirmed-list">
            {progress.buildTasks?.map(task => <li key={task.id}><button type="button" className="btn-link notes-confirmed-item__link"
              onClick={() => switchSurface({ view: "task", id: task.id })}>{task.title}</button>
              <span className="notes-confirmed-item__meta">{taskStatusLabels[task.status]}</span></li>)}</ul></section>}
          {Boolean(progress.contributions?.length) && <section className="room-progress-list"><h3>最近贡献</h3><ol className="notes-confirmed-list">
            {progress.contributions?.map(item => <li key={item.id}>
              <button type="button" className="btn-link notes-confirmed-item__link"
                onClick={() => switchSurface({ view: "work", id: item.versionId })}>{item.author} · {operationLabels[item.kind]} · {item.title}</button>
              <span className="notes-confirmed-item__meta">{formatConfirmTime(item.createdAt)}{item.aiAssisted && " · AI 协助"}</span>
              {item.change && <span className="notes-confirmed-item__meta">基于 {item.change.baseTitle} · 新增 {item.change.added} 行 · 删除 {item.change.removed} 行</span>}
              {item.text && <p className="room-goal-text">{item.text}</p>}
            </li>)}</ol></section>}
          {!progress.sharedGoal && !progress.goals.length && !progress.adopted.length && !progress.tasks.length && !progress.pendingCandidates.length &&
            !progress.buildTasks?.length && !progress.contributions?.length &&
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
            {(item.work ? isOwner : canWrite) && <button type="button" className="notes-confirmed-item__cancel" disabled={busy}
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
        <div className="work-title-heading">
          <h3>{workNow.title}</h3>
          {canWrite && <button type="button" className="btn-link btn-link--compact" disabled={busy}
            onClick={() => { setRenameTitle(workNow.title); setRenamingWork(value => !value); }}>
            {renamingWork ? "取消重命名" : "重命名"}
          </button>}
        </div>
        {renamingWork && <form className="room-content-form work-title-form" onSubmit={event => {
          event.preventDefault();
          void run(async () => {
            await api.renameWork(roomId, workNow.id, { clientId: generateClientId(), title: renameTitle.trim() });
            setRenamingWork(false);
            onStageRefresh?.();
          });
        }}>
          <label htmlFor={`work-title-${workNow.id}`}>作品名称
            <input className="input" id={`work-title-${workNow.id}`} value={renameTitle} maxLength={80} required
              onChange={event => setRenameTitle(event.target.value)} />
          </label>
          <div className="room-content-dialog__actions">
            <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
              onClick={() => { setRenameTitle(workNow.title); setRenamingWork(false); }}>取消</button>
            <button type="submit" className="btn btn--primary btn--compact" disabled={busy || !renameTitle.trim()}>
              {busy ? "保存中…" : "保存名称"}
            </button>
          </div>
        </form>}
        {workNow.staleBase && <p className="status-banner status-banner--warn" role="status">采用版本已更新，这个候选沿用原基线。</p>}
        <div className="work-dialog-meta">
          <span className={`work-dialog-meta__badge ${workNow.adopted ? "work-dialog-meta__badge--adopted" : "work-dialog-meta__badge--pending"}`}>
            {workNow.adopted ? "当前采用" : candidateLabels[workNow.candidateStatus ?? "pending"]}
          </span>
          {(workNow.origin === "auto" || workNow.author === "CoCraft AI") ? (
            <span className="work-dialog-meta__badge work-dialog-meta__badge--auto">AI 总结</span>
          ) : workNow.aiAssisted && <span className="work-dialog-meta__badge work-dialog-meta__badge--auto">AI 协助</span>}
          {workNow.author ? <span>{workNow.author}</span> : null}
          {workNow.createdAt ? <span className="tabular">{formatDividerTime(workNow.createdAt)}</span> : null}
          {(!workNow.adopted || isFavorite) && <button type="button" className="btn-link btn-link--compact"
            onClick={() => saveFavorite(workNow.id, !isFavorite)}>{isFavorite ? "取消收藏" : "收藏候选"}</button>}
        </div>
        {workNow.change && <p className="notes-confirmed-item__meta">基于 {workNow.change.baseTitle} · 新增 {workNow.change.added} 行 · 删除 {workNow.change.removed} 行</p>}
        {!!workNow.referenceVersions?.length && <section className="work-references" aria-label="固定版本引用">
          <h4>引用的作品版本</h4>
          <p>引用保持此版，其他作品更新采用版时不会跟随变化。</p>
          <ul>{workNow.referenceVersions.map(ref => <li key={ref.id}>
            <button type="button" className="btn-link" onClick={() => switchSurface({ view: "work", id: ref.id })}>
              {ref.title} · {ref.author} · {formatConfirmTime(ref.createdAt)}
            </button>
          </li>)}</ul>
        </section>}
        {workNow.mergeSources && <section className="work-references" aria-label="合并来源">
          <h4>合并来源</h4>
          <div className="room-content-dialog__actions">{([
            ["原候选", workNow.mergeSources.candidateVersionId], ["当时的共同版", workNow.mergeSources.headVersionId],
            ["共同来源版", workNow.mergeSources.baseVersionId],
          ] as const).map(([label, id]) => <button key={label} type="button" className="btn-link"
            onClick={() => switchSurface({ view: "work", id })}>{label}</button>)}</div>
        </section>}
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
                      <span className="tabular">v{versionNumber}</span>
                      <span>{labelAuthor}</span>
                      {timeText ? <span className="tabular">{timeText}</span> : null}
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
          : <WorkPreview text={stripLeadingTitle(workNow.text, workNow.title)} mimeType={workNow.artifact?.mimeType} />}
        {!comparing && workNow.quality && <details className="work-quality">
          <summary>{workNow.quality.status === "passed" ? "文件检查通过" : "文件检查有提醒"}</summary>
          {workNow.quality.warnings.length ? <ul>{workNow.quality.warnings.map(item => <li key={item}>{item}</li>)}</ul>
            : <p>文件可读取，结构检查通过。未调用模型自动修复。</p>}
        </details>}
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
        {!comparing && confirmReplace && workNow.staleBase && !workNow.adopted && (
          <div className="work-dialog-undo-confirm" role="region" aria-label="确认替换共同版本">
            <p>这个候选基于较早的版本。采用后会替换当前共同版本，当前版本仍保留在历史里。</p>
            <div className="work-dialog-undo-confirm__actions">
              {workNow.headId && <button type="button" className="btn btn--ghost btn--compact"
                onClick={() => switchSurface({ view: "work", id: workNow.headId! })}>查看当前版本</button>}
              <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
                onClick={() => setConfirmReplace(false)}>取消</button>
              <button type="button" className="btn btn--primary btn--compact" disabled={busy}
                onClick={() => void adopt(workNow, true)}>{busy ? "处理中…" : "确认替换"}</button>
            </div>
          </div>
        )}
        {!comparing && canWrite && tasks && <TaskLinkPicker key={workNow.id} roomId={roomId} tasks={tasks}
          versionId={workNow.id} onChanged={() => onStageRefresh?.()} />}
        {!comparing && workNow.feedback && <WorkFeedback key={workNow.id} roomId={roomId} work={workNow} canWrite={canWrite}
          onSaved={() => setRefresh(value => value + 1)} />}
        {!comparing && <div className="room-content-dialog__actions">
          {workNow.staleBase && workNow.headId && <button type="button" className="btn btn--ghost btn--compact"
            onClick={() => switchSurface({ view: "work", id: workNow.headId! })}>查看当前采用版本</button>}
          {workNow.baseId && <button type="button" className="btn btn--ghost btn--compact"
            onClick={() => switchSurface({ view: "work", id: workNow.baseId! })}>查看基于版本</button>}
          {isOwner && workNow.autoUndo && onUndoAuto && !confirmUndoAuto && (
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
          {workNow.artifact && <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
            onClick={() => void run(async () => {
              const file = await api.downloadWork(roomId, workNow.id);
              const mime = workNow.artifact!.mimeType;
              downloadBlob(file, `cocraft-${workNow.id}.${mime.startsWith("text/html") ? "html" : mime.startsWith("image/") ? mime.split("/")[1] : "md"}`);
            })}>下载作品</button>}
          {canWrite && workNow.artifact && <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
            onClick={() => void run(async () => {
              const result = await api.shareWork(roomId, workNow.id);
              const url = new URL(result.url, window.location.href).href;
              setPublicShareUrl(url);
              await navigator.clipboard.writeText(url);
              toast.success("公开链接已复制", { body: "之前的链接已失效" });
            })}>{workNow.artifact.publiclyShared ? "生成新公开链接" : "创建公开链接"}</button>}
          {canWrite && workNow.artifact?.publiclyShared && <button type="button" className="btn btn--danger-outline btn--compact" disabled={busy}
            onClick={() => void run(async () => {
              await api.revokeWorkShare(roomId, workNow.id);
              setPublicShareUrl(undefined);
              toast.success("公开链接已撤销");
            })}>撤销公开链接</button>}
          {publicShareUrl && <a href={publicShareUrl} target="_blank" rel="noreferrer">打开公开链接</a>}
          <button type="button" className="btn btn--ghost btn--compact" disabled={busy}
            onClick={() => void run(async () => {
              await navigator.clipboard.writeText(workNow.text);
              toast.success("已复制作品内容");
            })}>复制内容</button>
          {canWrite && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => { close(); onPrivateWork(workNow.id); }}>从这版私下继续</button>}
          {canWrite && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => switchSurface({ view: "start", text: "", baseId: workNow.id, baseTitle: workNow.title })}>{workNow.staleBase ? "从旧版本继续" : "试一个新方案"}</button>}
          {canWrite && tasks && <button type="button" className="btn btn--secondary btn--compact"
            onClick={() => { close(); onReferenceWork({ id: workNow.id, title: workNow.title }); }}>在聊天里请 AI 看这版</button>}
          {isOwner && workNow.candidateStatus !== "declined" && workNow.candidateStatus !== "withdrawn" && (workNow.adopted ? (
            <button type="button" className="btn btn--danger-outline btn--compact" disabled={busy}
              onClick={() => void run(async () => {
                await api.unconfirm(roomId, workNow.id);
                onStageRefresh?.();
              })}>取消采用</button>
          ) : workNow.staleBase ? (
            !confirmReplace && <button type="button" className="btn btn--primary btn--compact" disabled={busy}
              onClick={() => { setNotice(""); setConfirmReplace(true); }}>替换为这个版本</button>
          ) : (
            <button type="button" className="btn btn--primary btn--compact" disabled={busy}
              onClick={() => void adopt(workNow)}>用这个版本</button>
          ))}
        </div>}
        {canWrite && tasks && creationEnabled && workNow.artifact && workNow.headId && !workNow.adopted && <WorkMergeReview
          key={`merge-${workNow.id}`} roomId={roomId} versionId={workNow.id} onSaved={id => {
            onStageRefresh?.(); switchSurface({ view: "work", id });
          }} />}
      </>}
    </Dialog>}

    {view === "source" && <Dialog key={id} title="原消息" onClose={close}>
      {error}{source === undefined && !error ? <p className="loading-line">读取原消息…</p> : <p className="chat-original">{source}</p>}
    </Dialog>}
  </>;
}

function WorkFeedback({ roomId, work, canWrite, onSaved }: {
  roomId: string; work: RoomWork; canWrite: boolean; onSaved: () => void;
}) {
  const [text, setText] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const requestId = useRef<string | undefined>(undefined);
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      await api.leaveVersionFeedback(roomId, work.id, { clientId: requestId.current ??= generateClientId(), text });
      requestId.current = undefined;
      setText("");
      onSaved();
    } catch (cause) { setError(formatErrorMessage(cause)); }
    finally { setBusy(false); }
  }
  return <section className="room-task-form" aria-label="版本反馈">
    <h4>版本反馈</h4>
    {work.feedback?.length ? <ul className="notes-confirmed-list">{work.feedback.map(item => <li key={item.id}>
      <span className="notes-confirmed-item__meta">{item.author} · {formatConfirmTime(item.createdAt)}</span>
      <p className="room-goal-text">{item.text}</p>
    </li>)}</ul> : <p className="empty-list-copy">还没有反馈。</p>}
    {canWrite && <form className="room-content-form" onSubmit={submit}>
      <label>给这个版本留言<textarea className="input" rows={2} maxLength={1500} required value={text} disabled={busy}
        onChange={event => { setText(event.target.value); requestId.current = undefined; }} /></label>
      {error && <p role="alert" className="room-create__err">{error}</p>}
      <div className="room-content-dialog__actions"><button type="submit" className="btn btn--secondary btn--compact"
        disabled={busy || !text.trim()}>发送反馈</button></div>
    </form>}
  </section>;
}

function OperationForm({ roomId, initial, operations, works, contributionsEnabled, fileCreationEnabled, onPrivateWork, onStarted }:{
  roomId: string; initial: Extract<RoomSurface, { view: "start" }>; operations: RoomOperation[];
  works: StageWork[]; contributionsEnabled: boolean; onPrivateWork: (id: string) => void; onStarted: (versionId?: string) => void;
  fileCreationEnabled: boolean;
}) {
  const [text, setText] = useState(initial.text);
  const [base, setBase] = useState(initial.baseId ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [manual, setManual] = useState(false);
  const [format, setFormat] = useState<"" | "html" | "markdown">(initial.baseId ? "" : "markdown");
  const [discussionRange, setDiscussionRange] = useState(false);
  const [referenceIds, setReferenceIds] = useState<string[]>();
  const [baseReferences, setBaseReferences] = useState<{ baseId: string; items: NonNullable<RoomWork["referenceVersions"]> }>();
  const requestId = useRef<string | undefined>(undefined);
  const versions = new Map(operations.filter(item => item.resultId && ["generate", "revise", "submit", "auto"].includes(item.kind))
    .map(item => [item.resultId!, item.text]));
  for (const work of works) versions.set(work.id, work.title + (work.adopted ? "（当前采用）" : "（候选）"));
  if (initial.baseId && !versions.has(initial.baseId)) versions.set(initial.baseId, initial.baseTitle ?? "已选作品版本");

  useEffect(() => {
    setReferenceIds(undefined); setBaseReferences(undefined);
    if (!base || !fileCreationEnabled) return;
    const controller = new AbortController();
    api.getWork(roomId, base, controller.signal).then(work => {
      if (!controller.signal.aborted) setBaseReferences({ baseId: base, items: work.referenceVersions ?? [] });
    }).catch(error => { if (!controller.signal.aborted) setError(formatErrorMessage(error)); });
    return () => controller.abort();
  }, [roomId, base, fileCreationEnabled]);
  const inherited = baseReferences?.baseId === base ? baseReferences.items : [];
  const selectedRefs = referenceIds ?? inherited.map(item => item.id);
  const referenceChoices = new Map(inherited.map(item => [item.id, `${item.title}（沿用引用）`]));
  for (const work of works.filter(work => work.adopted && work.id !== base)) referenceChoices.set(work.id, `${work.title}（当前采用）`);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !text.trim()) return;
    setBusy(true);
    setError("");
    try {
      const input = { clientId: requestId.current ??= generateClientId(), text, baseId: base || undefined,
        ...(fileCreationEnabled && referenceIds !== undefined && { referenceVersionIds: referenceIds }) };
      if (manual) {
        const version = await api.contributeVersion(roomId, input);
        onStarted(version.id);
      } else {
        await api.startOperation(roomId, { ...input, sourceId: initial.sourceId,
          ...(fileCreationEnabled && { format: format || undefined,
            discussionThroughId: discussionRange ? initial.discussionThroughId : undefined }) });
        onStarted();
      }
    } catch (error) { setError(formatErrorMessage(error)); }
    finally { setBusy(false); }
  }

  return <form className="room-content-form" onSubmit={submit}>
    <label>作品版本<select className="input" disabled={busy} value={base}
      onChange={event => { requestId.current = undefined;setBase(event.target.value); }}>
      <option value="">新建作品</option>
      {[...versions].map(([id, label]) => <option key={id} value={id}>{Array.from(label).slice(0, 50).join("")}</option>)}
    </select></label>
    {contributionsEnabled && <label>贡献方式<select className="input" value={manual ? "manual" : "ai"} disabled={busy}
      onChange={event => { requestId.current = undefined; setManual(event.target.value === "manual"); }}>
      <option value="ai">请 CoCraft AI 起草</option>
      <option value="manual">填写我的作品内容</option>
    </select></label>}
    {fileCreationEnabled && !manual && <label>文件格式<select className="input" disabled={busy} value={format}
      onChange={event => { requestId.current = undefined; setFormat(event.target.value as typeof format); }}>
      <option value="">按要求或沿用原版</option><option value="markdown">Markdown 文档</option><option value="html">HTML 网页</option>
    </select></label>}
    {initial.sourceId && !manual && <label>讨论范围<select className="input" disabled={busy} value={discussionRange ? "range" : "single"}
      onChange={event => { requestId.current = undefined; setDiscussionRange(event.target.value === "range"); }}>
      <option value="single">仅这条消息</option>
      {fileCreationEnabled && initial.discussionThroughId && initial.discussionThroughId !== initial.sourceId
        && <option value="range">从这条到打开窗口时的最新讨论</option>}
    </select></label>}
    {fileCreationEnabled && (!base || baseReferences?.baseId === base) && referenceChoices.size > 0 && <fieldset className="work-reference-picker">
      <legend>引用其他作品（可选，最多 8 个）</legend>
      <p>固定到勾选的版本，后续更新不会自动替换引用。</p>
      {[...referenceChoices].map(([id, title]) => <label key={id} className="work-reference-option">
        <input type="checkbox" name="referenceVersionIds" value={id} checked={selectedRefs.includes(id)}
          disabled={busy || (!selectedRefs.includes(id) && selectedRefs.length >= 8)} onChange={event => {
            requestId.current = undefined;
            setReferenceIds(event.target.checked ? [...selectedRefs, id] : selectedRefs.filter(value => value !== id));
          }} />{title}
      </label>)}
    </fieldset>}
    <label>{manual ? "作品内容" : "要做什么"}<textarea autoFocus className="input" rows={4}
      maxLength={manual ? 30_000 : 4000} required disabled={busy} value={text}
      onChange={event => { requestId.current = undefined;setText(event.target.value); }} /></label>
    {error && <p role="alert" className="room-create__err">{error}</p>}
    <div className="room-content-dialog__actions">
      {contributionsEnabled && base && <button type="button" className="btn btn--secondary btn--compact" disabled={busy}
        onClick={() => onPrivateWork(base)}>私下试做</button>}
      <button type="submit" className="btn btn--primary btn--compact" disabled={busy || !text.trim()}>
        {busy ? "正在提交…" : manual ? "贡献到房间" : base ? "发起改版" : "发起生成"}
      </button>
    </div>
  </form>;
}

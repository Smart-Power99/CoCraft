import { useRef, useState, type FormEvent } from "react";
import { api } from "../api/client";
import { isApiError, type BuildTask, type BuildTaskAction, type BuildTaskStatus, type RunTask, type StageWork } from "../api/types";
import { generateClientId } from "../lib/id";
import { formatConfirmTime } from "../lib/time";
import { formatErrorMessage } from "../lib/validation";

type OpenSurface = (surface: { view: "tasks" } | { view: "task"; id: string } | { view: "work"; id: string }) => void;
type ActiveRun = RunTask & { question?: string };

export const taskStatusLabels: Record<BuildTaskStatus, string> = {
  open: "待开始", in_progress: "进行中", needs_feedback: "待反馈", done: "已完成", cancelled: "已取消",
};
const runStatusLabels: Record<string, string> = {
  CREATED: "排队中", QUEUED: "排队中", RUNNING: "进行中", SUSPENDED: "等待继续", CANCELLING: "停止中",
  COMPLETED: "已完成", FAILED: "失败", CANCELLED: "已停止",
};
const actionLabels: Record<BuildTaskAction, string> = {
  claim: "我来做", release: "交还", join: "一起参与", leave: "退出参与", feedback: "请大家看看",
  resume: "继续推进", complete: "标记完成", cancel: "取消任务", reopen: "重新打开",
};
export const isActiveTask = (task: BuildTask) => task.status !== "done" && task.status !== "cancelled";
const clip = (text: string, limit: number) => Array.from(text).length > limit ? Array.from(text).slice(0, limit).join("") + "…" : text;

function StatusBadge({ status }: { status: BuildTaskStatus }) {
  const tone = status === "done" ? "adopted" : status === "needs_feedback" || status === "in_progress" ? "auto" : "pending";
  return <span className={`work-dialog-meta__badge work-dialog-meta__badge--${tone}`}>{taskStatusLabels[status]}</span>;
}

// 冲突时刷新舞台拿到最新 revision，保留提示让成员核对后再操作。
function useTaskAction(onChanged: () => void) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function perform(request: () => Promise<unknown>) {
    if (busy) return false;
    setBusy(true);
    setError("");
    try {
      await request();
      onChanged();
      return true;
    } catch (cause) {
      setError(formatErrorMessage(cause));
      if (isApiError(cause) && ["task_changed", "task_taken", "task_state"].includes(cause.code ?? "")) onChanged();
      return false;
    } finally { setBusy(false); }
  }
  return { busy, error, perform };
}

function TaskRow({ task, open }: { task: BuildTask; open: OpenSurface }) {
  return <li className="room-task-row">
    <button type="button" className="btn-link notes-confirmed-item__link" onClick={() => open({ view: "task", id: task.id })}>
      {task.title}
    </button>
    <span className="notes-confirmed-item__meta">
      {taskStatusLabels[task.status]}{task.assignee ? ` · ${task.assignee.name}` : ""}
      {task.links.length > 0 ? ` · ${task.links.length} 项贡献` : ""}
    </span>
  </li>;
}

export function TaskSummary({ tasks, open }: { tasks: BuildTask[]; open: OpenSurface }) {
  const active = tasks.filter(isActiveTask);
  if (!active.length) return null;
  return <section className="room-task-summary" aria-label="进行中的任务">
    <h3>任务</h3>
    <ul className="notes-confirmed-list">{active.slice(0, 3).map(task => <TaskRow key={task.id} task={task} open={open} />)}</ul>
    {active.length > 3 && <p className="notes-confirmed-item__meta">还有 {active.length - 3} 项</p>}
  </section>;
}

export function TaskBoard({ roomId, tasks, works, canWrite, open, onChanged }: {
  roomId: string; tasks: BuildTask[]; works: StageWork[]; canWrite: boolean; open: OpenSurface; onChanged: () => void;
}) {
  const [title, setTitle] = useState("");
  const [base, setBase] = useState("");
  const [claim, setClaim] = useState(false);
  const requestId = useRef<string | undefined>(undefined);
  const { busy, error, perform } = useTaskAction(onChanged);
  const active = tasks.filter(isActiveTask);
  const finished = tasks.filter(task => !isActiveTask(task));

  async function submit(event: FormEvent) {
    event.preventDefault();
    const text = title.trim();
    if (!text) return;
    requestId.current ??= generateClientId();
    const clientId = requestId.current;
    const created = await perform(async () => {
      const { task } = await api.createTask(roomId, { clientId, title: text, ...(base && { baseVersionId: base }), ...(claim && { claim }) });
      open({ view: "task", id: task.id });
    });
    if (created) {
      requestId.current = undefined;
      setTitle("");
      setBase("");
      setClaim(false);
    }
  }

  return <div className="room-task-board">
    {canWrite && <form className="room-task-form" onSubmit={event => void submit(event)}>
      <label className="field">
        <span className="field__label">要做什么</span>
        <input className="input" value={title} maxLength={120} disabled={busy} placeholder="例如：补一条夜间路线"
          onChange={event => { requestId.current = undefined; setTitle(event.target.value); }} />
      </label>
      {works.length > 0 && <label className="field">
        <span className="field__label">基于作品（可选）</span>
        <select className="input" value={base} disabled={busy} onChange={event => { requestId.current = undefined; setBase(event.target.value); }}>
          <option value="">不指定</option>
          {works.map(work => <option key={work.id} value={work.id}>{clip(work.title, 40)}{work.adopted ? "（当前采用）" : "（候选）"}</option>)}
        </select>
      </label>}
      <label className="room-task-form__check">
        <input type="checkbox" checked={claim} disabled={busy} onChange={event => { requestId.current = undefined; setClaim(event.target.checked); }} />
        由我来开始
      </label>
      {error && <p className="room-create__err" role="alert">{error}</p>}
      <div className="room-content-dialog__actions">
        <button type="submit" className="btn btn--primary btn--compact" disabled={busy || !title.trim()}>
          {busy ? "处理中…" : "创建任务"}
        </button>
      </div>
    </form>}
    {active.length > 0 && <section><h3>进行中</h3>
      <ul className="notes-confirmed-list">{active.map(task => <TaskRow key={task.id} task={task} open={open} />)}</ul></section>}
    {finished.length > 0 && <section><h3>已结束</h3>
      <ul className="notes-confirmed-list">{finished.map(task => <TaskRow key={task.id} task={task} open={open} />)}</ul></section>}
    {!tasks.length && <p className="empty-list-copy">
      {canWrite ? "还没有任务。想分头推进时再建，直接创作也可以。" : "还没有任务。"}
    </p>}
  </div>;
}

export function TaskDetail({ roomId, task, meId, isOwner, canWrite, activeRuns, open, onChanged }: {
  roomId: string; task: BuildTask | undefined; meId: string; isOwner: boolean; canWrite: boolean;
  activeRuns: ActiveRun[]; open: OpenSurface; onChanged: () => void;
}) {
  const { busy, error, perform } = useTaskAction(onChanged);
  if (!task) return <p className="empty-list-copy">这项任务已不在列表里。<button type="button" className="btn-link"
    onClick={() => open({ view: "tasks" })}>查看全部任务</button></p>;
  const active = isActiveTask(task);
  const mine = task.assignee?.id === meId;
  const participating = task.participants.some(person => person.id === meId);
  const manages = isOwner || mine || task.createdBy.id === meId;
  const actions: BuildTaskAction[] = !canWrite ? [] : [
    ...(active && !task.assignee ? ["claim" as const] : []),
    ...(manages && task.status === "in_progress" ? ["feedback" as const] : []),
    ...((manages || participating) && task.status === "needs_feedback" ? ["resume" as const] : []),
    ...(task.assignee && (mine || isOwner) && task.status !== "open" && active ? ["release" as const] : []),
    ...(active && !mine ? [participating ? "leave" as const : "join" as const] : []),
    ...(manages && active ? ["complete" as const, "cancel" as const] : []),
    ...(manages && !active ? ["reopen" as const] : []),
  ];
  const linkedRuns = new Set(task.links.filter(link => link.kind === "run").map(link => link.id));
  const linkableRuns = canWrite && task.status !== "cancelled" ? activeRuns.filter(run => !linkedRuns.has(run.runId)) : [];

  return <div className="room-task">
    <div className="work-dialog-meta">
      <StatusBadge status={task.status} />
      <span>{task.createdBy.name} 发起 · {formatConfirmTime(task.createdAt)}</span>
    </div>
    <h3 className="room-task__title">{task.title}</h3>
    <dl className="room-task__facts">
      <dt>负责</dt><dd>{task.assignee ? (mine ? "我" : task.assignee.name) : "暂无，任何编辑成员都可以领取"}</dd>
      {task.participants.length > 0 && <><dt>参与</dt><dd>{task.participants.map(person => person.name).join("、")}</dd></>}
      {task.base && <><dt>基于</dt><dd><button type="button" className="btn-link"
        onClick={() => open({ view: "work", id: task.base!.versionId })}>{task.base.title}</button></dd></>}
    </dl>
    <section>
      <h4>贡献</h4>
      {task.links.length ? <ul className="notes-confirmed-list">{task.links.map(link => <li key={`${link.kind}-${link.id}`}>
        {link.kind === "version"
          ? <button type="button" className="btn-link notes-confirmed-item__link" onClick={() => open({ view: "work", id: link.id })}>
              {link.title}</button>
          : <span>{link.author} 的 AI 请求</span>}
        <span className="notes-confirmed-item__meta">
          {link.kind === "version"
            ? `${link.origin === "auto" ? "AI 总结" : link.author} 提交${link.adopted ? " · 当前采用" : ""}`
            : link.status ? runStatusLabels[link.status] ?? link.status : "不可查看"}
          {` · ${link.linkedBy} 关联`}
        </span>
      </li>)}</ul> : <p className="empty-list-copy">还没有关联成果。在作品版本里可以把人工修改或 AI 结果关联到这里。</p>}
    </section>
    {linkableRuns.length > 0 && <section>
      <h4>正在进行的 AI 请求</h4>
      <ul className="notes-confirmed-list">{linkableRuns.map(run => <li key={run.runId} className="room-task-row">
        <span>{run.question ? clip(run.question, 40) : "AI 请求"}</span>
        <button type="button" className="btn btn--ghost btn--compact" disabled={busy}
          onClick={() => void perform(() => api.linkTask(roomId, task, "run", run.runId))}>关联</button>
      </li>)}</ul>
    </section>}
    {error && <p className="room-create__err" role="alert">{error}</p>}
    <div className="room-content-dialog__actions">
      <button type="button" className="btn btn--ghost btn--compact" onClick={() => open({ view: "tasks" })}>全部任务</button>
      {actions.map(action => <button key={action} type="button" disabled={busy}
        className={`btn btn--compact ${action === "cancel" ? "btn--danger-outline" : action === "claim" || action === "complete" ? "btn--primary" : "btn--secondary"}`}
        onClick={() => void perform(() => api.taskCommand(roomId, task, action))}>{actionLabels[action]}</button>)}
    </div>
  </div>;
}

export function TaskLinkPicker({ roomId, tasks, versionId, onChanged }: {
  roomId: string; tasks: BuildTask[]; versionId: string; onChanged: () => void;
}) {
  const candidates = tasks.filter(task => task.status !== "cancelled"
    && !task.links.some(link => link.kind === "version" && link.id === versionId));
  const linked = tasks.filter(task => task.links.some(link => link.kind === "version" && link.id === versionId));
  const [selected, setSelected] = useState("");
  const { busy, error, perform } = useTaskAction(onChanged);
  const target = candidates.find(task => task.id === selected);
  if (!candidates.length && !linked.length) return null;
  return <div className="room-task-link">
    {linked.length > 0 && <p className="notes-confirmed-item__meta">已关联：{linked.map(task => task.title).join("、")}</p>}
    {candidates.length > 0 && <div className="room-task-link__row">
      <label className="field">
        <span className="field__label">关联到任务</span>
        <select className="input" value={selected} disabled={busy} onChange={event => setSelected(event.target.value)}>
          <option value="">选择任务</option>
          {candidates.map(task => <option key={task.id} value={task.id}>{clip(task.title, 40)}（{taskStatusLabels[task.status]}）</option>)}
        </select>
      </label>
      <button type="button" className="btn btn--secondary btn--compact" disabled={busy || !target}
        onClick={() => target && void perform(async () => {
          await api.linkTask(roomId, target, "version", versionId);
          setSelected("");
        })}>关联</button>
    </div>}
    {error && <p className="room-create__err" role="alert">{error}</p>}
  </div>;
}

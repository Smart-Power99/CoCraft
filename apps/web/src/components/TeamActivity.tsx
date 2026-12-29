import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { DocumentContent } from "./MessageAttachments.tsx";
import { api, describeError, sessionFileUrl } from "../api.ts";
import { Markdown } from "./Markdown.tsx";
import { Dialog } from "@base-ui/react/dialog";
import {
  FileText,
  X,
  Workflow,
  Download,
  CornerDownRight,
  Wrench,
  CircleCheck,
} from "lucide-react";
import { ApprovalCard } from "./ApprovalCard.tsx";
import { useState } from "react";
import { ChevronRight, Check, Clock3, CircleAlert, ArrowUpRight } from "lucide-react";
import { isLive, type AssistantTurn } from "../conversation.ts";
import { cx, downloadText } from "../ui.tsx";
import { TeamFace, faceName } from "./TeamFace.tsx";
import { presetFor } from "@cocraft/protocol";
import { returned, type Assignment } from "../team.ts";

export function Draft({ job }: { job: Assignment }) {
  const draft = job.progress?.draft;
  if (!draft || job.progress?.status !== "succeeded") return null;
  return (
    <button
      type="button"
      onClick={() => downloadText(job.label + ".md", draft)}
      className="inline-flex cursor-pointer items-center gap-1 text-xs text-muted hover:text-fg hover:underline"
    >
      <Download size={14} />
      {job.label}的草稿
    </button>
  );
}
function MemberProcess({ job, sessionId }: { job: Assignment; sessionId?: string }) {
  const [selected, setSelected] = useState<string>();
  const p = job.progress;
  if (!p) return null;
  const actions = (p.actions ?? p.used).filter((a) => a !== "已接收任务");
  const complete = p.status === "succeeded";
  const hasOutput = complete && !!job.result.trim();
  const handoff = job.deliveredTo.map(faceName).join("、");
  return (
    <div className="ml-[46px] space-y-1 pb-1.5 pr-2 text-[13px] leading-5 text-muted empty:hidden">
      {job.assignedSkills.length > 0 && (
        <p className="wrap-anywhere">
          分配的 Skills {job.assignedSkills.map((id) => id.replace(/^user-/, "")).join("、")}
        </p>
      )}
      {actions.map((action, i) => {
        const source = p.sources?.find(
          (s) => action === "读取 " + s.name + " · " + s.id.slice(0, 8),
        );
        if (source && sessionId) {
          const open = selected === source.id;
          return (
            <div key={source.id}>
              <button
                type="button"
                className="process-row flex max-w-full cursor-pointer items-center gap-2 text-left hover:text-fg"
                aria-expanded={open}
                onClick={() => setSelected(open ? undefined : source.id)}
              >
                <FileText size={14} className="shrink-0" />
                <span className="min-w-0 wrap-anywhere">{source.name}</span>
                <span className="shrink-0 text-xs">核对原文</span>
                <ChevronRight size={13} className={cx("shrink-0", open && "rotate-90")} />
              </button>
              {open && (
                <div className="my-2 max-h-64 overflow-auto rounded-xl bg-chip text-fg">
                  <DocumentContent
                    key={sessionId + source.digest}
                    url={sessionFileUrl(sessionId, source.id)}
                    digest={source.digest}
                  />
                </div>
              )}
            </div>
          );
        }
        const failed = action.endsWith("失败");
        const Icon = failed ? CircleAlert : action.startsWith("已收到") ? CornerDownRight : Wrench;
        return (
          <div key={i} className="flex items-start gap-2 wrap-anywhere">
            <Icon
              size={13}
              className={cx(
                "mt-1 shrink-0",
                failed ? "text-danger" : "text-emerald-600 dark:text-emerald-400",
              )}
            />
            {action}
          </div>
        );
      })}
      {hasOutput && (
        <div className="flex items-start gap-2 wrap-anywhere">
          <CircleCheck
            size={14}
            className="mt-0.5 shrink-0 text-emerald-600 dark:text-emerald-400"
          />
          <span>
            已完成 · {job.title}
            {handoff ? " · 已交给" + handoff : ""}
          </span>
        </div>
      )}
    </div>
  );
}
export function MemberRow({
  sessionId,
  job,
  inspect,
  expanded = false,
  current = false,
}: {
  sessionId?: string;
  job: Assignment;
  inspect?: () => void;
  expanded?: boolean;
  current?: boolean;
}) {
  const [open, setOpen] = useState(expanded);
  const { title, flow, state, label, result, progress: p } = job;
  const active = state === "执行中" || state === "处理中";
  const issue = ["失败", "已中断", "未完成", "需修订", "待核对"].includes(state);
  const Icon = issue ? CircleAlert : returned(job) ? Check : Clock3;
  const status =
    state === "已交回"
      ? "已交付"
      : state === "已取消"
        ? "已停止"
        : state.startsWith("前序失败")
          ? "未启动"
          : active && p?.phase
            ? p.phase
            : state;
  const completed = p?.status === "succeeded" && !!result.trim();
  const context = state === "已取消" ? "" : flow;
  const summary = active ? "" : context;
  return (
    <div className="group min-w-0 text-sm">
      <div className="flex items-center gap-1">
        <button
          type="button"
          className="process-row flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 rounded-xl px-2 py-2 text-left hover:bg-chip/70"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
        >
          <TeamFace label={label} size={28} />
          <span className="min-w-0 flex-1">
            <span className="flex min-h-7 items-center gap-2">
              <strong className="max-w-[42%] truncate font-medium" title={label}>
                {faceName(label)}
              </strong>
              {!completed && (
                <span
                  className="hidden min-w-0 flex-1 truncate text-[13px] text-muted sm:block"
                  title={title}
                >
                  {title}
                </span>
              )}
              <span
                className={cx(
                  "ml-auto inline-flex shrink-0 items-center gap-1 text-xs",
                  issue ? "text-danger" : active ? "text-accent" : "text-muted",
                )}
              >
                {!active && (
                  <Icon size={13} className={returned(job) && !issue ? "text-emerald-600" : ""} />
                )}
                {!current && status}
              </span>
              <ChevronRight
                size={13}
                className={cx("shrink-0 text-muted transition-transform", open && "rotate-90")}
              />
            </span>
            {!completed && (
              <span className="block truncate text-[13px] text-muted sm:hidden" title={title}>
                {title}
              </span>
            )}
            {!open &&
              (active ||
                state === "等待前序" ||
                state === "排队中" ||
                issue ||
                state.startsWith("前序失败")) &&
              (summary || issue) && (
                <span className="mt-0.5 block text-xs leading-5 wrap-anywhere text-muted">
                  {[
                    summary,

                    issue && result
                      ? result.includes("超时")
                        ? "模型响应超时"
                        : result.includes("长度上限")
                          ? "输出达到长度上限"
                          : "展开查看原因"
                      : "",
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              )}
          </span>
        </button>
        {inspect && (
          <button
            type="button"
            aria-label={"打开" + label + "的交付"}
            className="hidden cursor-pointer rounded-md p-2 text-muted hover:bg-chip sm:block"
            onClick={inspect}
          >
            <ArrowUpRight size={15} />
          </button>
        )}
      </div>
      <MemberProcess sessionId={sessionId} job={job} />
      {active && !open && p?.status === "running" && p.phase === "正在撰写" && result && (
        <div className="ml-[46px] flex max-h-[4.5rem] flex-col justify-end overflow-hidden pr-2 text-sm leading-6 wrap-anywhere text-muted">
          <p className="shrink-0 whitespace-pre-wrap">{result}</p>
        </div>
      )}
      {open && (
        <div className="ml-[21px] space-y-2 border-l border-line py-1 pl-5 pr-2 text-[13px] leading-6 wrap-anywhere text-muted">
          <p>{String(job.task ?? title)}</p>
          {context && (
            <p className="flex items-center gap-1">
              <CornerDownRight size={13} />
              {context}
            </p>
          )}
          {job.version && <p>版本 {job.version}</p>}
          {job.focus && <p>{job.focus}</p>}
          {completed && p.draft && (
            <details>
              <summary className="cursor-pointer">查看草稿</summary>
              <p className="whitespace-pre-wrap wrap-anywhere">{p.draft}</p>
            </details>
          )}
          {result && (
            <div className="text-fg">
              {completed ? (
                <Markdown text={result} />
              ) : (
                <p className="whitespace-pre-wrap">{result}</p>
              )}
            </div>
          )}
          <div className="flex flex-wrap items-center gap-3 text-xs">
            <Draft job={job} />
            {p?.model}
          </div>
        </div>
      )}
    </div>
  );
}
export function TeamActivity({
  sessionId,
  turn,
  lead,
  answer,
  jobs,
  latest,
}: {
  jobs: Assignment[];
  latest?: Assignment;
  sessionId?: string;
  turn: AssistantTurn;
  lead?: string;
  answer: string;
}) {
  const [detail, showDetail] = useState(false);
  const [unfold, fold] = useState<boolean>();
  const [filter, select] = useState<string | null>(null);
  const [finishing, finish] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState("");
  async function cancel() {
    setStopping(true);
    try {
      await api.cancelRun(turn.runId);
    } catch (e) {
      setError(describeError(e));
      setStopping(false);
    }
  }

  if (!jobs.length) return null;
  const finished = jobs.filter(returned).length;
  const people = [...new Set(jobs.map((j) => j.label))];
  const active = jobs.filter((j) => j.state === "执行中" || j.state === "处理中");
  const waiting = jobs.some((j) => j.state === "待确认");
  const attention = jobs.some((j) =>
    ["失败", "需修订", "待核对", "未完成", "已中断"].includes(j.state),
  );
  const live = isLive(turn);
  const stopped = jobs.some((j) => j.state === "已取消");
  const visible = unfold ?? true;
  const leader = presetFor(lead) ? "队长" : (lead ?? "队长");
  const batchId = active.find((j) => j.progress?.batchId)?.progress?.batchId;
  const solo = !lead && jobs.length === 1;
  const status = turn.stopping
    ? "正在停止"
    : turn.state === "cancelled"
      ? "已停止"
      : waiting
        ? "等待确认"
        : !live
          ? attention
            ? "部分任务未完成"
            : stopped
              ? "已提前收尾"
              : solo
                ? jobs[0]?.tool.name === "review_file"
                  ? "文件复核记录"
                  : "子代理记录"
                : "协作记录"
          : finishing || stopped
            ? "正在收尾"
            : active.length > 1
              ? active.length + " 人并行"
              : active.length
                ? solo
                  ? "成员进度"
                  : "协作中"
                : attention
                  ? "正在处理缺口"
                  : answer
                    ? "正在交付"
                    : "正在整合";
  async function wrapUp() {
    if (!batchId || finishing) return;
    finish(true);
    setError("");
    try {
      await api.finishTeam(turn.runId, batchId);
    } catch (e) {
      setError(describeError(e));
      finish(false);
    }
  }
  const control = live && batchId && !finishing && !waiting && !turn.stopping && (
    <button
      type="button"
      className="shrink-0 cursor-pointer rounded-full border border-line px-2.5 py-1 text-xs text-muted hover:bg-chip hover:text-fg disabled:opacity-60"
      title="停止未完成的成员任务，保留已交付内容，由队长直接完成本轮"
      disabled={finishing}
      onClick={() => void wrapUp()}
    >
      {solo ? "交回对话" : "让队长收尾"}
    </button>
  );
  return (
    <Dialog.Root open={detail} onOpenChange={showDetail}>
      <div className="w-full min-w-0 space-y-2">
        <div className="flex flex-wrap items-center gap-x-1.5 gap-y-1 text-sm sm:gap-x-2">
          {!solo && (
            <>
              <TeamFace label={leader} size={30} />
              <strong className="max-w-[26%] shrink-0 truncate font-medium">
                {faceName(leader)}
              </strong>
            </>
          )}
          <button
            type="button"
            aria-expanded={visible}
            className="process-row flex min-w-0 cursor-pointer items-center gap-1.5 text-[13px] text-muted hover:text-fg"
            onClick={() => fold(!visible)}
          >
            <span className="truncate">{status}</span>
            {!solo && (
              <span className="shrink-0 tabular-nums">
                {finished}/{jobs.length}
              </span>
            )}
            <ChevronRight size={14} className={cx("shrink-0", visible && "rotate-90")} />
          </button>
          <div className="ml-auto flex shrink-0 items-center gap-1">
            {control}
            <Dialog.Trigger
              aria-label="团队运行"
              title="全部交付"
              className="ml-auto cursor-pointer rounded-md p-1.5 text-muted hover:bg-hover"
              onClick={() => select(null)}
            >
              <Workflow size={16} />
            </Dialog.Trigger>
          </div>
        </div>
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        {visible && (
          <div className={cx("space-y-0.5 border-l border-line pl-1.5 sm:pl-3", !solo && "ml-3.5")}>
            {jobs
              .filter((j) => j.state !== "待确认")
              .map((j, i) => (
                <MemberRow
                  current={j === latest}
                  sessionId={sessionId}
                  key={j.tool.id + i}
                  job={j}
                  inspect={() => {
                    select(j.label);
                    showDetail(true);
                  }}
                />
              ))}
          </div>
        )}
      </div>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/30 backdrop-blur-sm" />
        <Dialog.Popup className="fixed inset-0 z-50 m-auto flex max-h-dvh w-full max-w-4xl flex-col overflow-hidden bg-bg text-fg shadow-xl sm:h-[82dvh] sm:w-[92vw] sm:rounded-3xl">
          <div className="flex items-center justify-between border-b border-line px-5 py-4">
            <Dialog.Title className="flex items-center gap-2 font-semibold">
              <Workflow size={20} className="text-accent" />
              团队运行
            </Dialog.Title>
            <div className="ml-auto mr-2">{control}</div>
            {isLive(turn) && (
              <button
                type="button"
                disabled={stopping || turn.stopping}
                className="mr-1 cursor-pointer rounded-full border border-line px-3 py-1.5 text-sm hover:bg-hover disabled:opacity-50"
                onClick={cancel}
              >
                {stopping || turn.stopping ? "正在停止" : "停止本轮"}
              </button>
            )}
            <Dialog.Close
              aria-label="返回对话"
              className="cursor-pointer rounded-full p-2 hover:bg-hover"
            >
              <X size={18} />
            </Dialog.Close>
          </div>
          <div className="flex min-h-0 flex-1 flex-col sm:flex-row">
            <div className="shrink-0 overflow-auto border-b border-line p-3 max-sm:max-h-[36dvh] sm:w-48 sm:border-r sm:border-b-0">
              <ChoiceStrip
                label="查看成员"
                className="team-views"
                wrap
                value={filter ?? ""}
                onSelect={(label) => select(label || null)}
                items={["", ...people].map((id) => ({
                  id,
                  label: id ? faceName(id) : "队长总览",
                  icon: <TeamFace label={id || leader} />,
                }))}
              />
            </div>
            <div
              key={filter ?? "all"}
              className="min-h-0 min-w-0 flex-1 space-y-4 overflow-y-auto p-4 sm:p-6 [&>section]:max-w-none"
            >
              <Dialog.Description className="text-sm text-muted" aria-live="polite">
                {filter
                  ? faceName(filter) + " · 成员交付"
                  : status + " · " + finished + " / " + jobs.length}
              </Dialog.Description>
              {error && (
                <p role="alert" className="text-danger">
                  {error}
                </p>
              )}
              {answer && !filter && (
                <div className="pb-3">
                  <Markdown text={answer} />
                </div>
              )}
              {jobs.map((j, i) =>
                !filter || filter === j.label ? (
                  <MemberRow
                    sessionId={sessionId}
                    key={j.tool.id + i}
                    job={j}
                    expanded={!!filter}
                    inspect={!filter ? () => select(j.label) : undefined}
                  />
                ) : null,
              )}
              {!turn.stopping &&
                turn.approvals
                  ?.filter((a) => jobs.some((j) => j.tool.id === a.toolCallId))
                  .map((a) => <ApprovalCard key={a.approvalId} runId={turn.runId} approval={a} />)}
            </div>
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

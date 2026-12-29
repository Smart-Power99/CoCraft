import { teamJobs, type TeamPlan } from "@cocraft/protocol";
import { isLive, type AssistantTurn, type ToolStep } from "./conversation.ts";
const members = { planner: "策划", writer: "撰稿", reviewer: "复核" };
export function isTeamTool(tool: ToolStep) {
  return tool.name === "delegate_task" || tool.name === "review_file";
}
export type Assignment = ReturnType<typeof schedule>[number];
export function returned(job: Assignment) {
  return ["已交回", "通过", "需修订"].includes(job.state);
}
export function memberRole(args: unknown) {
  const role = (args as { role?: unknown } | null)?.role;
  return role === "planner" || role === "writer" ? role : "reviewer";
}
export function memberName(args: unknown) {
  const member = (args as { member?: unknown } | null)?.member;
  return typeof member === "string" ? member : members[memberRole(args)];
}

function assignment(turn: AssistantTurn, tool: ToolStep) {
  const file = tool.name === "review_file";
  const args = tool.args as Record<string, unknown> | null;
  const role: keyof typeof members = file ? "reviewer" : memberRole(args);
  const task = String(args?.task ?? "独立分析");
  const title = file
    ? String(args?.filename ?? "文件复核")
    : String(args?.title ?? task.split(/[。；\n]/)[0]).slice(0, 36);
  const focus = file ? String(args?.focus ?? "") : "";
  const version = file && typeof args?.fileId === "string" ? args.fileId.slice(0, 8) : "";
  let result = tool.result ?? "";
  let state = tool.isError ? "未完成" : "已交回";
  if (!tool.done) {
    state = !isLive(turn)
      ? "已中断"
      : turn.stopping
        ? "正在停止"
        : turn.approvals?.some((a) => a.toolCallId === tool.id)
          ? "待确认"
          : "处理中";
  } else if (file && !tool.isError) {
    try {
      const verdict = JSON.parse(result);
      state = verdict.passed === true ? "通过" : verdict.passed === false ? "需修订" : "待核对";
      if (typeof verdict.reason === "string") result = verdict.reason;
    } catch {
      state = "待核对";
    }
  }
  return {
    label: file ? members.reviewer : memberName(args),
    role,
    title,
    focus,
    version,
    result,
    state,
    tool,
  };
}

const states = {
  queued: "排队中",
  waiting: "等待前序",
  running: "执行中",
  succeeded: "已交回",
  failed: "失败",
  blocked: "前序失败，已阻止",
  cancelled: "已取消",
};
type Result = {
  sources?: { id: string; name: string; digest: string }[];
  batchId?: string;
  phase?: string;
  actions?: string[];
  startedAt?: number;
  lastActivityAt?: number;
  finishedAt?: number;
  status: keyof typeof states;
  model: string;
  result?: string;
  draft?: string;
  used: string[];
};
export function schedule(turn: AssistantTurn, tool: ToolStep) {
  if (tool.name === "delegate_task" && tool.isError) return [];
  const partner =
    tool.name === "delegate_task"
      ? (tool.args as { partner?: { afterFirst: boolean } } | null)?.partner
      : undefined;
  const first = assignment(turn, tool);
  if (
    tool.name === "delegate_task" &&
    !tool.done &&
    !tool.result &&
    !turn.approvals?.some((a) => a.toolCallId === tool.id) &&
    !turn.stopping
  )
    return [];
  const raw = teamJobs((tool.args as { jobs?: unknown } | null)?.jobs) as
    TeamPlan["jobs"] | undefined;
  const steps =
    tool.name === "delegate_task" &&
    Array.isArray(raw) &&
    raw.length &&
    raw.every(
      (s) =>
        typeof s?.member === "string" &&
        Array.isArray(s.needs) &&
        s.needs.every((n) => typeof n === "string"),
    )
      ? raw
      : undefined;
  if (raw !== undefined && !steps) return [];
  const work = steps
    ? steps.map((step) => assignment(turn, { ...tool, args: step }))
    : partner
      ? [first, assignment(turn, { ...tool, args: partner })]
      : [first];
  let jobs: Result[] = [];
  if (tool.name === "delegate_task" && !tool.isError && tool.result) {
    try {
      const data = JSON.parse(tool.result);
      if (
        Array.isArray(data?.jobs) &&
        data.jobs.length === work.length &&
        data.jobs.every(
          (j: Result) =>
            (j.sources === undefined ||
              (Array.isArray(j.sources) &&
                j.sources.every(
                  (s) =>
                    typeof s?.name === "string" &&
                    typeof s.id === "string" &&
                    /^[a-f0-9]{32}$/.test(s.id) &&
                    typeof s.digest === "string" &&
                    /^[a-f0-9]{64}$/.test(s.digest),
                ))) &&
            typeof j.model === "string" &&
            typeof (j.phase ?? "") === "string" &&
            (j.actions === undefined ||
              (Array.isArray(j.actions) && j.actions.every((s) => typeof s === "string"))) &&
            Object.hasOwn(states, j.status) &&
            Array.isArray(j.used) &&
            j.used.every((t) => typeof t === "string") &&
            typeof (j.result ?? "") === "string" &&
            typeof (j.draft ?? "") === "string",
        )
      )
        jobs = data.jobs;
    } catch {
      /* Earlier delegations returned plain text. */
    }
  }
  return work.map((job, i) => {
    const progress = jobs[i];
    const active =
      progress?.status === "running" ||
      progress?.status === "waiting" ||
      progress?.status === "queued";
    const deps = steps?.[i]?.needs ?? (i && partner?.afterFirst ? [first.label] : []);
    const waiting = deps.filter(
      (name) => jobs[work.findIndex((w) => w.label === name)]?.status !== "succeeded",
    );
    const parallel = work
      .filter((_, k) => {
        const other = jobs[k];
        return (
          i !== k &&
          progress?.startedAt &&
          other?.startedAt &&
          (progress.status !== "running" || other.status === "running") &&
          Math.max(progress.startedAt, other.startedAt) <
            Math.min(progress.finishedAt ?? Infinity, other.finishedAt ?? Infinity)
        );
      })
      .map((w) => w.label);
    const flow =
      progress?.status === "blocked"
        ? "未取得 " + waiting.join("、") + " 的成果"
        : progress?.status === "waiting" && waiting.length && isLive(turn) && !turn.stopping
          ? "等待 " + waiting.join("、") + " 完成"
          : progress?.status === "queued" && isLive(turn) && !turn.stopping
            ? "等待执行位"
            : [
                deps.length ? "接收 " + deps.join("、") + " 的成果" : "",
                parallel.length
                  ? (progress?.finishedAt ? "曾与 " : "与 ") + parallel.join("、") + " 并行"
                  : "",
                !deps.length &&
                !parallel.length &&
                work.length === 2 &&
                work.some(
                  (_, k) =>
                    steps?.[k]?.needs.includes(job.label) || (partner?.afterFirst && i === 0),
                )
                  ? "先执行"
                  : "",
              ]
                .filter(Boolean)
                .join(" · ");
    return {
      ...job,
      assignedSkills: Array.isArray(steps?.[i]?.skillIds)
        ? steps[i]!.skillIds!.filter((id) => typeof id === "string")
        : [],
      task: steps?.[i]?.task ?? (job.tool.args as { task?: string } | null)?.task,
      flow,
      deliveredTo:
        progress?.status === "succeeded"
          ? work.flatMap((receiver, k) =>
              jobs[k]?.startedAt &&
              (steps?.[k]?.needs.includes(job.label) || (partner?.afterFirst && i === 0 && k === 1))
                ? [receiver.label]
                : [],
            )
          : [],
      progress,
      state: progress
        ? active && !isLive(turn)
          ? "已中断"
          : active && turn.stopping
            ? "正在停止"
            : states[progress.status]
        : job.state,
      result: progress ? (progress.result ?? "") : job.result,
    };
  });
}
export function assignments(turn: AssistantTurn) {
  return turn.steps.flatMap((s) =>
    s.blocks.flatMap((b) =>
      b.kind === "tool" && isTeamTool(b.tool) ? schedule(turn, b.tool) : [],
    ),
  );
}

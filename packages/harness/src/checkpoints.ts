import { TaskPlan, type Checkpoint } from "@cocraft/protocol";
import Type from "typebox";
import type { AgentTool } from "@earendil-works/pi-agent-core";

function validate(snapshot: TaskPlan) {
  const { tasks, criteria } = snapshot;
  if (criteria && new Set(criteria.map((c) => c.filename)).size !== criteria.length)
    throw new Error("请合并同一文件的验收标准。");
  if (
    tasks.filter((t) => t.status === "active").length > 1 ||
    new Set(tasks.map((t) => t.title.trim())).size !== tasks.length
  )
    throw new Error("任务名称不能重复，最多一项进行中。");
  if (tasks.some((t) => t.status === "blocked" && !t.note?.trim()))
    throw new Error("请说明阻塞原因。");
}

// Revision instructions are tool input only. Persist the resulting checkpoint, never a second plan.
const planUpdate = Type.Object(
  {
    ...TaskPlan.properties,
    revision: Type.Optional(
      Type.Object(
        {
          reason: Type.String({ minLength: 1, maxLength: 200, pattern: "\\S" }),
          replace: Type.Array(Type.String({ minLength: 1, maxLength: 120, pattern: "\\S" }), {
            maxItems: 12,
            uniqueItems: true,
            description: "明确被替换的未完成步骤原名，单纯重排填空数组",
          }),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

function revise(current: Checkpoint | undefined, update: Type.Static<typeof planUpdate>) {
  const revision = update.revision!;
  if (!current || !current.tasks.some((t) => t.status !== "done"))
    throw new Error("没有可调整的未完成计划。");
  if (current.goal.trim() !== update.goal.trim()) throw new Error("调整计划不能改变原目标。");
  const done = current.tasks.filter((t) => t.status === "done");
  const open = current.tasks.filter((t) => t.status !== "done");
  const remove = new Set(revision.replace.map((t) => t.trim()));
  const next = update.tasks.filter((t) => !done.some((d) => d.title.trim() === t.title.trim()));
  const names = new Set(next.map((t) => t.title.trim()));
  if (
    revision.replace.some(
      (title) => !open.some((t) => t.title.trim() === title.trim()) || names.has(title.trim()),
    )
  )
    throw new Error("只能替换已有的未完成步骤，被替换步骤不能再次列入。");
  if (open.some((t) => !remove.has(t.title.trim()) && !names.has(t.title.trim())))
    throw new Error("请保留其余未完成步骤，或在 revision.replace 中明确列出被替换项。");
  if (
    !next.length ||
    next.some((t) => t.status === "done") ||
    update.tasks.some(
      (t) => done.some((d) => d.title.trim() === t.title.trim()) && t.status !== "done",
    )
  )
    throw new Error("调整计划时不能重做或勾选完成步骤，请先单独记录真实进度。");
  if (remove.size && !next.some((t) => !open.some((o) => o.title.trim() === t.title.trim())))
    throw new Error("请补充替代步骤，不能直接删除未完成工作。");
  const active =
    next.find((t) => t.status === "active") ?? next.find((t) => t.status === "pending");
  return [
    ...done,
    ...next.map((t) => (t === active && !t.note ? { ...t, note: revision.reason } : t)),
  ];
}

// A continuation may report only the remaining steps. Keep prior results and decisions.
export function continuationTool(
  previous?: Checkpoint,
  inspect?: (
    criteria: Checkpoint["criteria"],
    signal?: AbortSignal,
  ) => Promise<NonNullable<Checkpoint["review"]>>,
): AgentTool<typeof planUpdate> {
  let current = previous;
  let revisions = 0;
  return {
    name: "update_tasks",
    label: "更新任务清单",
    parameters: planUpdate,
    executionMode: "sequential",
    description:
      "单独保存任务清单，常规更新可只传变化项。实际情况改变时用 revision 说明原因，按新顺序列出所有剩余步骤，replace 指明被拆分或替换的原步骤。不要把调整当作完成。首次声明文件验收标准 criteria，后续不可降低。仅一项 active，blocked 在 note 说明原因。全部 done 后读取 review，未通过时修订同名副本再验收。",
    async execute(_id, snapshot, signal) {
      validate(snapshot);
      if (snapshot.revision && revisions >= 3)
        throw new Error("计划已经多次调整，请完成具体步骤再调整。");
      const reported = new Map(snapshot.tasks.map((t) => [t.title.trim(), t]));
      const tasks = snapshot.revision
        ? revise(current, snapshot)
        : (current?.tasks ?? []).map((t) => {
            const next = reported.get(t.title.trim());
            if (!next) return t;
            if (t.status === "done" && next.status !== "done")
              throw new Error("已完成步骤不能重新执行，请新增修订步骤。");
            return t.note?.startsWith("验收未通过：") ||
              (t.status === "blocked" && next.status !== "blocked")
              ? next
              : { ...t, ...next };
          });
      const known = new Set((current?.tasks ?? []).map((t) => t.title.trim()));
      if (!snapshot.revision)
        tasks.push(...snapshot.tasks.filter((t) => !known.has(t.title.trim())));
      if (tasks.length > 12 || reported.size !== snapshot.tasks.length)
        throw new Error("请保留原步骤名称，最多 12 项且不能重复。");
      // Pinned criteria cannot be removed or weakened by a later completion claim.
      const merged: Checkpoint = {
        goal: current?.goal ?? snapshot.goal,
        tasks,
        criteria: current?.criteria ?? snapshot.criteria,
        agreements: snapshot.revision
          ? current?.agreements
          : (snapshot.agreements ?? current?.agreements),
      };
      validate(merged);
      if (inspect && tasks.every((t) => t.status === "done")) {
        const review = await inspect(merged.criteria, signal);
        if (review.length) merged.review = review;
        const failed = review.find((r) => !r.passed);
        if (failed) {
          const active = current?.tasks.find((t) => t.status === "active");
          const retry = tasks.find((t) => t.title === active?.title) ?? tasks[tasks.length - 1]!;
          const repeated = current?.review?.some(
            (r) => !r.passed && r.filename === failed.filename && r.detail === failed.detail,
          );
          const note = ("验收未通过：" + failed.filename + " · " + failed.detail).slice(0, 240);
          merged.tasks = tasks.map((t) =>
            t === retry ? { ...t, status: repeated ? "blocked" : "active", note } : t,
          );
        }
      } else if (current?.review) merged.review = current.review;
      signal?.throwIfAborted();
      if (snapshot.revision) revisions++;
      else if (
        merged.tasks.filter((t) => t.status === "done").length >
        (current?.tasks.filter((t) => t.status === "done").length ?? 0)
      )
        revisions = 0;
      current = merged;
      return { content: [{ type: "text", text: JSON.stringify(merged) }], details: undefined };
    },
  };
}

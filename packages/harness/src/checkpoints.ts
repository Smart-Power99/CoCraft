import { TaskPlan, type Checkpoint } from "@cocraft/protocol";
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

// A continuation may report only the remaining steps. Keep prior results and decisions.
export function continuationTool(
  previous?: Checkpoint,
  inspect?: (
    criteria: Checkpoint["criteria"],
    signal?: AbortSignal,
  ) => Promise<NonNullable<Checkpoint["review"]>>,
): AgentTool<typeof TaskPlan> {
  let current = previous;
  return {
    name: "update_tasks",
    label: "更新任务清单",
    parameters: TaskPlan,
    description:
      "单独保存任务清单。首次声明文件验收标准 criteria，后续不可降低。仅一项 active，blocked 在 note 说明原因。全部 done 后读取 review，未通过时修订同名副本再验收。",
    async execute(_id, snapshot, signal) {
      validate(snapshot);
      const reported = new Map(snapshot.tasks.map((t) => [t.title.trim(), t]));
      const tasks = (current?.tasks ?? []).map((t) => {
        const next = reported.get(t.title.trim());
        if (!next) return t;
        if (t.status === "done" && next.status !== "done")
          throw new Error("已完成步骤不能重新执行，请新增修订步骤。");
        return t.note?.startsWith("验收未通过：") ? next : { ...t, ...next };
      });
      const known = new Set((current?.tasks ?? []).map((t) => t.title.trim()));
      tasks.push(...snapshot.tasks.filter((t) => !known.has(t.title.trim())));
      if (tasks.length > 12 || reported.size !== snapshot.tasks.length)
        throw new Error("请保留原步骤名称，最多 12 项且不能重复。");
      // Pinned criteria cannot be removed or weakened by a later completion claim.
      const merged: Checkpoint = {
        goal: snapshot.goal,
        tasks,
        criteria: current?.criteria ?? snapshot.criteria,
        agreements: snapshot.agreements ?? current?.agreements,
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
      current = merged;
      return { content: [{ type: "text", text: JSON.stringify(merged) }], details: undefined };
    },
  };
}

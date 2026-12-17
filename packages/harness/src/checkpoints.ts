import { Checkpoint } from "@cocraft/protocol";
import type { AgentTool } from "@earendil-works/pi-agent-core";

export const taskTool: AgentTool<typeof Checkpoint> = {
  name: "update_tasks",
  label: "更新任务清单",
  description:
    "保存完整任务进度。仅一项可 active。done 必须有实际结果，blocked 在 note 说明原因。note 可记录成果文件名。请单独调用，不与其他工具并行。",
  parameters: Checkpoint,
  async execute(_id, snapshot) {
    const { tasks } = snapshot;
    if (
      tasks.filter((t) => t.status === "active").length > 1 ||
      new Set(tasks.map((t) => t.title.trim())).size !== tasks.length
    )
      throw new Error("任务名称不能重复，最多一项进行中。");
    if (tasks.some((t) => t.status === "blocked" && !t.note?.trim()))
      throw new Error("请说明阻塞原因。");
    return { content: [{ type: "text", text: JSON.stringify(snapshot) }], details: undefined };
  },
};

// A continuation may report only the remaining steps. Keep prior results and decisions.
export function continuationTool(previous?: Checkpoint): typeof taskTool {
  let current = previous;
  return {
    ...taskTool,
    async execute(id, snapshot, signal, update) {
      if (!current) {
        const result = await taskTool.execute(id, snapshot, signal, update);
        current = snapshot;
        return result;
      }
      const reported = new Map(snapshot.tasks.map((t) => [t.title.trim(), t]));
      const tasks = current.tasks.map((t) => {
        const next = reported.get(t.title.trim());
        if (!next) return t;
        if (t.status === "done" && next.status !== "done")
          throw new Error("已完成步骤不能重新执行，请新增修订步骤。");
        return { ...t, ...next };
      });
      const known = new Set(current.tasks.map((t) => t.title.trim()));
      tasks.push(...snapshot.tasks.filter((t) => !known.has(t.title.trim())));
      if (tasks.length > 12 || reported.size !== snapshot.tasks.length)
        throw new Error("请保留原步骤名称，最多 12 项且不能重复。");
      const merged = { ...snapshot, tasks, agreements: snapshot.agreements ?? current.agreements };
      const result = await taskTool.execute(id, merged, signal, update);
      current = merged;
      return result;
    },
  };
}

import { Checkpoint } from "@cocraft/protocol";
import type { AgentTool } from "@earendil-works/pi-agent-core";
import Value from "typebox/value";
import { textOf } from "./projection.ts";
import type { StoredMessage } from "./store.ts";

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

// Only successful tool results persisted by Pi count. Never trust a proposed call.
export function lastCheckpoint(rows: StoredMessage[], runId: string) {
  const row = rows.findLast(
    ({ runId: id, message: m }) =>
      id === runId && m.role === "toolResult" && m.toolName === "update_tasks" && !m.isError,
  );
  if (row?.message.role !== "toolResult") return;
  const data: unknown = JSON.parse(textOf(row.message.content));
  if (Value.Check(Checkpoint, data) && data.tasks.some((t) => t.status !== "done")) return data;
}

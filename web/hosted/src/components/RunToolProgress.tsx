import type { RunSnapshot } from "../api/types";

const labels = { PENDING: "等待执行", RUNNING: "正在执行", COMPLETED: "已完成", FAILED: "执行失败",
  DENIED: "未获批准", CANCELLED: "已取消", UNKNOWN: "结果待核实" };

export function RunToolProgress({ tools }: { tools: NonNullable<RunSnapshot["toolProgress"]> }) {
  if (!tools.length) return null;
  const completed = tools.filter(tool => tool.status === "COMPLETED").length;
  return <details className="run-tool-progress">
    <summary>工具进度：已完成 {completed}/{tools.length}</summary>
    <ol>{tools.map((tool, index) => <li key={tool.id}>工具 {index + 1} · {labels[tool.status]}</li>)}</ol>
  </details>;
}

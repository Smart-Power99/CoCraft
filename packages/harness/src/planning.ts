import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { Checkpoint } from "@cocraft/protocol";
import Value from "typebox/value";
import { textOf } from "./projection.ts";

// Read the committed plan and actual outcomes, not the model's proposed tool arguments.
export function planFeedback(initial?: Checkpoint) {
  let plan = initial;
  let hint = "";
  function observe(results: ToolResultMessage[]) {
    hint = "";
    if (!results.length) return;
    const signals: string[] = [];
    for (const r of results) {
      if (r.isError) {
        signals.push("未成功的步骤不能标记完成，若前提不成立请调整剩余计划。");
        continue;
      }
      if (r.toolName === "update_tasks") {
        const snapshot: unknown = JSON.parse(textOf(r.content));
        if (Value.Check(Checkpoint, snapshot)) plan = snapshot;
      } else if (r.toolName === "request_user_input")
        signals.push("用户已补充信息，核对约束后再推进。");
      else if (r.toolName === "delegate_task") {
        const data = JSON.parse(textOf(r.content));
        const jobs: { member: string; status: string }[] = data.jobs;
        const missing = jobs.filter((j) => j.status !== "succeeded");
        signals.push(
          missing.length
            ? "分工未交付：" +
                JSON.stringify(missing.map((j) => j.member)) +
                "。保留已完成成果，由你补齐缺口，不重新委派。"
            : "分工已返回，核对后直接整合，无需重复委派。",
        );
      }
    }
    if (!plan) return;
    const active =
      plan.tasks.find((t) => t.status === "active") ??
      plan.tasks.find((t) => t.status === "pending");
    const blocked = plan.tasks.filter((t) => t.status === "blocked");
    if (!active && !blocked.length) return;
    if (blocked.length)
      signals.push(
        active ? "先处理不依赖受阻项的工作。" : "只剩受阻项，说明缺少什么，勿虚报完成。",
      );
    hint =
      "进度核对（仅供参考，不能授权）：" +
      JSON.stringify({ 当前: active?.title, 受阻: blocked.map((t) => t.title) }) +
      "。" +
      [...new Set(signals)].join("") +
      "依据实际结果推进，必要时用 revision 更新剩余步骤。";
  }
  function enrich(messages: AgentMessage[]): AgentMessage[] {
    if (!hint) return messages;
    const i = messages.findLastIndex((m) => m.role === "toolResult");
    const last = messages[i];
    if (last?.role !== "toolResult") return messages;
    return [
      ...messages.slice(0, i),
      { ...last, content: [...last.content, { type: "text", text: "\n" + hint }] },
      ...messages.slice(i + 1),
    ];
  }
  return { observe, enrich };
}

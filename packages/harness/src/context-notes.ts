import type { AgentMessage } from "@earendil-works/pi-agent-core";
import { Checkpoint, SessionFile } from "@cocraft/protocol";
import Value from "typebox/value";
import { textOf } from "./projection.ts";

const outputs = new Set([
  "write",
  "edit",
  "text_create",
  "text_replace",
  "word_create",
  "word_replace_text",
  "excel_create",
  "excel_update_cells",
  "image_gen",
  "pdf_write",
  "use_project_file",
]);
const decision =
  /确认|确定|决定|就用|按这个|选第|改为|改成|调整为|保留|必须|不要|不用|禁止|只要|只用|预算|截止|最终|取消|不再|以.+为准/;

function clip(text: string, limit: number) {
  if (text.length <= limit) return text;
  const head = Math.floor(limit * 0.6);
  return text.slice(0, head) + "…" + text.slice(-(limit - head - 1));
}

// Select by importance, render chronologically. Only trusted result schemas supply task/file facts.
export function excerpt(
  messages: AgentMessage[],
  recent: AgentMessage[],
  budget: number,
  ids: ReadonlyMap<AgentMessage, string>,
  sources: string[],
) {
  const lines = new Map<number, string>();
  const seen = new Set<string>();
  function add(i: number, label: string, raw: string, limit = 300) {
    if (lines.has(i) || budget < 26) return;
    const body = raw.replace(/\s+/g, " ").trim();
    const key = label + "\n" + body;
    if (!body || seen.has(key)) return;
    const line = label + "：" + clip(body, Math.min(limit, budget - label.length - 2));
    lines.set(i, line);
    budget -= line.length + 1;
    seen.add(key);
  }
  function request(m: AgentMessage) {
    const text = "content" in m ? textOf(m.content) : "";
    return m.role === "user" && "goal" in m && typeof m.goal === "string" && m.goal.trim()
      ? "目标「" + m.goal + "」 " + text
      : text;
  }
  const first = messages.findIndex((m) => m.role === "user");
  if (first >= 0)
    add(
      first,
      "起始要求",
      request(messages[first]!),
      Math.max(24, Math.min(420, Math.floor(budget / 4))),
    );
  const files = new Set<string>();
  let fileCount = 0;
  let latestPlan = false;
  let answers = 0;
  let decisions = 0;
  // Newer results already sent verbatim can supersede a compressed plan or file version.
  const all = messages.concat(recent);
  for (let i = all.length - 1; i >= 0 && budget > 25; i--) {
    const m = all[i]!;
    const verbatim = i >= messages.length;
    if (!verbatim && m.role === "user" && decisions < 4) {
      const text = request(m);
      if ("goal" in m || decision.test(text)) {
        add(i, "用户要求", text);
        decisions++;
      }
    }
    if (m.role !== "toolResult" || m.isError) continue;
    if (!verbatim && m.toolName === "request_user_input" && answers++ < 3)
      add(i, "澄清问答", textOf(m.content), 420);
    if (m.toolName !== "update_tasks" && !outputs.has(m.toolName)) continue;
    let value: unknown;
    try {
      value = JSON.parse(textOf(m.content));
    } catch {
      continue;
    }
    if (m.toolName === "update_tasks") {
      if (latestPlan || !Value.Check(Checkpoint, value)) continue;
      latestPlan = true;
      if (verbatim) continue;
      const pending = value.tasks.filter((t) => t.status !== "done");
      const state = pending.map(
        (t) => t.status + " " + t.title + (t.note ? "（" + clip(t.note, 80) + "）" : ""),
      );
      add(
        i,
        "任务记录",
        value.goal +
          "；" +
          (state.join("、") || "清单已勾完，交付需核实") +
          (value.agreements ? "；记录的约定 " + value.agreements : ""),
        740,
      );
    } else if (Value.Check(SessionFile, value)) {
      if (value.parentId) files.add(value.parentId);
      if (files.has(value.id)) continue;
      files.add(value.id);
      if (!verbatim && fileCount++ < 5)
        add(i, "历史文件", JSON.stringify({ name: value.name, id: value.id }));
    }
  }
  for (let i = messages.length - 1; i >= 0 && budget > 25; i--) {
    const m = messages[i]!;
    if (m.role === "user") add(i, "用户", request(m));
    if (m.role === "assistant" && m.stopReason === "stop") add(i, "助手答复", textOf(m.content));
  }
  return [...lines.keys()]
    .sort((a, b) => a - b)
    .map((i) => {
      const id = ids.get(messages[i]!);
      if (id) sources.push(id);
      return lines.get(i);
    })
    .join("\n");
}

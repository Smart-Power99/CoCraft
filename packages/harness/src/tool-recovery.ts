import { isDeepStrictEqual } from "node:util";
import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { ToolResultMessage } from "@earendil-works/pi-ai";
import { textOf, toolCallsOf } from "./projection.ts";

const aliases = new Map([
  ["write", "text_create"],
  ["edit", "text_replace"],
  ["read", "read_attachment"],
  ["ls", "list_attachments"],
]);
const edits = new Set([
  "text_create",
  "text_replace",
  "word_create",
  "word_replace_text",
  "excel_create",
  "excel_update_cells",
  "pdf_write",
]);
const local = new Set([
  "read_attachment",
  "view_attachment",
  "list_attachments",
  "word_read",
  "excel_read",
  "find",
  "grep",
  "bash",
  "load_skill",
  "update_tasks",
  "use_project_file",
  ...edits,
]);
const external = (name: string) =>
  name.startsWith("mcp__") || ["image_gen", "delegate_task", "review_file"].includes(name);
const blocked =
  /拒绝|禁止|权限|无权|已停用|已停止|已取消|已变化|已变更|已跳过|未授权|不允许|重复操作|只允许|已断开/;
type Attempt = { name: string; args: unknown };
function operation(raw: string, args: unknown): Attempt {
  return { name: aliases.get(raw) ?? raw, args };
}
function failedCommand(r: ToolResultMessage) {
  if (r.toolName !== "bash" || r.isError) return false;
  try {
    const code = JSON.parse(textOf(r.content))?.exitCode;
    return typeof code === "number" && code !== 0;
  } catch {
    return false;
  }
}
function emptySearch(r: ToolResultMessage) {
  if (r.isError || !["find", "grep", "web_search", "read", "read_attachment"].includes(r.toolName))
    return false;
  try {
    const data = JSON.parse(textOf(r.content));
    const items =
      r.toolName === "find" ? data : r.toolName === "web_search" ? data?.results : data?.matches;
    return Array.isArray(items) && items.length === 0;
  } catch {
    return false;
  }
}
function advice(r: ToolResultMessage) {
  if (emptySearch(r))
    return "本次检索没有匹配项。按原目标决定是否调整关键词、核对范围或直接说明未找到，不要编造结果。";
  const name = aliases.get(r.toolName) ?? r.toolName;
  const text = textOf(r.content);
  if (blocked.test(text))
    return "尊重当前限制，不再发起该操作或绕过限制，使用已有资料说明能完成的部分。";
  if (/validation failed|invalid arguments|must have required|参数校验/i.test(text))
    return "核对工具定义、必填字段和类型，仅修正参数后再调用。";
  if (/tool .+ not found/i.test(text) || name === "load_skill")
    return "核对当前可用工具和已加载的技能，改用实际可用的工具，不猜测工具名称。";
  if (name === "skill_resource")
    return "先检查已加载的技能 ID，传路径 . 或目录名加 / 核对实际文件名。不要重复执行脚本。";
  if (name === "update_tasks")
    return "保留原目标、已完成项和验收条件。核对未完成步骤，调整时填写 revision.reason 和 revision.replace。";
  if (external(name)) return "外部操作可能已执行，先核实结果，勿重放或改写参数重复提交。";
  if (name === "bash")
    return "检查退出码、错误输出和沙箱内实际可见的文件。不要原样重跑，必要时改用文档工具。";
  if (edits.has(name) || name.endsWith("_read") || name.endsWith("_attachment"))
    return "先核对可用文件和最新版本，按 ID 回读原文，校正位置或参数。不要另建无关文件，也不要覆盖原件。";
  return "核对失败原因，调整参数或换用已授权的方法，不能核实时说明缺口。";
}

// One run only. Reserve synchronously before approvals, including concurrent siblings.
export function toolRecovery() {
  const reserved: Attempt[] = [];
  let failed: Attempt[] = [];
  let streak = 0;
  let hint = "";
  let closing = false;
  function reserve(raw: string, args: unknown) {
    const next = operation(raw, args);
    if (closing) throw new Error("已停止工具调用，请直接答复。");
    if (reserved.some((x) => isDeepStrictEqual(x, next)))
      throw new Error("重复操作已拦截，请核对已有结果，勿重复提交。");
    if (failed.some((x) => isDeepStrictEqual(x, next)))
      throw new Error("上次相同参数未成功，请先核对原因，修正参数或改用其他方法。");
    // Project references revalidate and return the existing copy; they are safe to look up again.
    if (external(next.name) || edits.has(next.name)) reserved.push(structuredClone(next));
  }
  function restore(messages: AgentMessage[]) {
    for (const m of messages)
      for (const c of toolCallsOf(m)) {
        const next = operation(c.name, c.arguments);
        if (external(next.name) || edits.has(next.name)) reserved.push(next);
      }
  }
  function observe(message: AgentMessage, results: ToolResultMessage[]) {
    hint = "";
    const errors = results.filter((r) => r.isError || failedCommand(r));
    const issues = errors.concat(results.filter(emptySearch));
    const calls = toolCallsOf(message);
    failed = issues.flatMap((r) => {
      const c = calls.find((a) => a.id === r.toolCallId);
      return c ? [operation(c.name, c.arguments)] : [];
    });
    streak = errors.length && errors.length === results.length ? streak + 1 : 0;
    if (!issues.length) return;
    closing = streak >= 3;
    hint = closing
      ? "连续尝试未取得进展。本轮不再调用工具。请根据已有证据直接回答，简述尚未完成的部分，不捏造结果。"
      : "围绕用户原目标纠正本次操作。成功的步骤不必重复。" +
        [...new Set(issues.map(advice))].slice(0, 3).join("");
  }
  function canCorrect(results: ToolResultMessage[]) {
    return (
      !closing &&
      results.every(
        (r) =>
          !r.isError ||
          (local.has(aliases.get(r.toolName) ?? r.toolName) && !blocked.test(textOf(r.content))),
      )
    );
  }
  function enrich(messages: AgentMessage[]): AgentMessage[] {
    if (!hint) return messages;
    const index = messages.findLastIndex((m) => m.role === "toolResult");
    const last = messages[index];
    if (last?.role !== "toolResult") return messages;
    return [
      ...messages.slice(0, index),
      { ...last, content: [...last.content, { type: "text", text: "\n调度提示：" + hint }] },
      ...messages.slice(index + 1),
    ];
  }
  return {
    reserve,
    restore,
    observe,
    enrich,
    canCorrect,
    get closing() {
      return closing;
    },
  };
}

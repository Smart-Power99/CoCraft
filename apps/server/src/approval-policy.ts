import { mcpDescriptor, type ToolAccess } from "@cocraft/harness";
import type { ApprovalMode } from "@cocraft/protocol";

type Tool = Parameters<ToolAccess["check"]>[1];
const risky =
  /\b(delete|drop|purge|erase|remove|destroy|truncate|overwrite|write|edit|update|patch|post|send|submit|invite|share|publish|upload|transfer|purchase|pay|grant|revoke|execute|shell|exec|deploy|cancel|unsubscribe|reset|password|secret|credentials?|token|private key)\b|删除|清空|覆盖|转账|付款|发布|发送|授权|修改|执行命令|密钥|密码/i;
const readAction =
  /^(get|list|search|find|read|lookup|query|fetch|inspect|describe|preview|count|check|echo|calculate|convert|summarize|translate|extract)\b|^(查询|搜索|获取|读取|列出|预览|计算)/i;
const normalize = (s: string) =>
  s
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/[_./-]+/g, " ")
    .toLowerCase();

function outboundRisk(args: unknown) {
  const raw = JSON.stringify(args) ?? "";
  let text = raw;
  try {
    text = decodeURIComponent(raw);
  } catch {
    /* literal percent signs are common */
  }
  if (
    /(?:authorization|api[_-]?key|access[_-]?token|refresh[_-]?token|password|passphrase|secret|cookie|token|signature|密码|密钥|验证码)["'\s]*[:=]|bearer\s+\S+|-----BEGIN [\w ]*PRIVATE KEY|sk-[\w-]{16,}|gh[pousr]_[\w]{20,}|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:^|\D)1[3-9]\d{9}(?!\d)/i.test(
      text,
    )
  )
    return "参数可能包含凭据或个人信息，请核对后再发送。";
}

// Eligibility for discovery only. Actual calls are checked again with live arguments and policy.
export function autoCandidate(tool: Tool) {
  return approvalFor("auto", tool, {}) === "allow";
}
export function approvalFor(
  mode: ApprovalMode,
  tool: Tool,
  args: unknown,
): Awaited<ReturnType<ToolAccess["check"]>> {
  if (mode === "full") return "allow";
  const privacy = outboundRisk(args);
  if (privacy) return { reason: privacy };
  if (tool.name === "web_read") {
    const url = URL.parse(String((args as { url?: unknown })?.url));
    if (!url || risky.test(normalize(url.pathname + url.search)))
      return { reason: "网址可能触发账户操作，请核对访问目标。" };
  }
  if (mode === "ask") return "confirm";
  if (!tool.name.startsWith("mcp__")) return "allow";
  const spec = mcpDescriptor(tool);
  const hints = spec?.annotations;
  const name = normalize(spec?.name ?? tool.name.split("__").slice(2).join("_"));
  const description = normalize(tool.description);
  const params = normalize(JSON.stringify(args) ?? "");
  if (hints?.destructiveHint || risky.test(name) || risky.test(description) || risky.test(params))
    return { reason: "这项操作可能修改数据、改变权限或对外发送内容。" };
  // Treat remote hints as evidence, never sufficient authorization on their own.
  if (
    hints?.readOnlyHint === false ||
    !readAction.test(name) ||
    /\b(sql|script|command|mutation|method|operation|action|recipient|webhook)\b/.test(params)
  )
    return { reason: "无法确认该工具只读取或处理数据，请核对用途和参数。" };
  return "allow";
}

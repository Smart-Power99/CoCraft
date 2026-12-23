import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { AssistantMessage, ToolResultMessage } from "@earendil-works/pi-ai";
import { type Checkpoint, type Run, SessionFile } from "@cocraft/protocol";
import Value from "typebox/value";
import { textOf, toolCallsOf } from "./projection.ts";
import type { HarnessStore } from "./store.ts";

const writers = new Set([
  "write",
  "edit",
  "text_create",
  "text_replace",
  "word_create",
  "word_replace_text",
  "excel_create",
  "excel_update_cells",
  "pdf_write",
  "image_gen",
]);
const local = new Set([
  "ls",
  "list_attachments",
  "read",
  "read_attachment",
  "word_read",
  "excel_read",
  "view_attachment",
  "grep",
  "find",
  ...writers,
]);
local.delete("image_gen");
const done =
  /(?:已(?:经)?(?:为你|为您|全部|成功)?(?:生成|导出|保存|交付|创建|写入|完成|做好|制作|修改|更新)|全部完成|生成完毕|制作完成|可(?:以)?下载|下载链接|^完成[。！!]*$)/;
const honest =
  /还没|未能|未完成|尚未|无法|失败|不能|未生成|待确认|未通过|没有生成|仅供参考|没能|未核实/;
const formats = [
  [/\b(?:Excel|xlsx)\b/i, ".xlsx"],
  [/\b(?:Word|docx)\b/i, ".docx"],
  [/\bpdf\b/i, ".pdf"],
  [/\bhtml\b/i, ".html"],
] as const;
type Rule = NonNullable<Checkpoint["criteria"]>[number];
type Review = NonNullable<Checkpoint["review"]>[number];

// Only direct creation requests. Never infer an output from a reference, example or source attachment.
export function requestedFiles(input: string) {
  const clause = input.match(
    /(?:生成|导出|创建|保存为|写入|制作|做成|另存为|输出为|新建)([^。！？；\n]{1,240})/,
  );
  if (
    !clause ||
    /不要|不用|无需|别|不必|不需要|禁止|如何|怎么|能否|是否|只回答|示例|举例|假设|如果/.test(
      input.slice(0, clause.index),
    )
  )
    return [];
  const target = clause[1]!.split(
    /(?:不要|不用|无需|而非|而不是|不需要|根据|参考|包含|内容|正文|或|或者)/,
  )[0]!;
  if (
    /或|任选|任一/.test(clause[1]!) ||
    /脚本|代码|教程|按钮|插件|方法|示例|工具|步骤|提示词/.test(target)
  )
    return [];
  const names = [
    ...target.matchAll(
      /[「《“"`【]([^「《“"`【」》”】\n/\\]{1,165}\.(?:docx|xlsx|pdf|html|txt|md|csv|json))[」》”"`】]/gi,
    ),
  ].map((m) => m[1]!);
  const plain = target
    .trim()
    .match(
      /^(?:一份|一个)?\s*([\w.\u4e00-\u9fff-]+\.(?:docx|xlsx|pdf|html|txt|md|csv|json))(?=$|[\s，,])/i,
    );
  if (plain) names.push(plain[1]!);
  const unquoted = names.reduce((text, name) => text.replace(name, ""), target);
  const extensions = formats
    .filter(
      ([pattern, ext]) =>
        pattern.test(unquoted) && !names.some((n) => n.toLowerCase().endsWith(ext)),
    )
    .map(([, ext]) => ext);
  return [...new Set([...names, ...extensions])].slice(0, 12);
}
function rulesFor(input: string) {
  const rule: Omit<Rule, "filename"> = {};
  for (const m of input.matchAll(
    /(必须包含|务必包含|不得包含|不能包含|不要包含|禁止包含)\s*[「“"]([^」”"\n]{1,100})[」”"]/g,
  )) {
    const key = /必须|务必/.test(m[1]!) ? "contains" : "excludes";
    (rule[key] ??= []).push(m[2]!);
  }
  return rule;
}
export function deliveryCheck(
  store: HarnessStore,
  run: Run,
  input: string,
  advancing = false,
  continuation = false,
) {
  const expected = requestedFiles(input);
  const terms: Omit<Rule, "filename"> = expected.length === 1 ? rulesFor(input) : {};
  const matches = (target: string, name: string) =>
    target.startsWith(".") ? name.toLowerCase().endsWith(target) : name === target;
  let changed = false;
  let hint = "";
  let lastFailure = false;
  let hasPlan = continuation;
  let externalFailed = false;
  let retry = false;
  let attempted = false;
  let problem = "";
  let blocked = false;
  let pending = false;
  const verified = new Map<string, Review>();
  function observe(results: ToolResultMessage[]) {
    for (const result of results) {
      if (
        result.toolName === "image_gen" ||
        result.toolName.startsWith("mcp__") ||
        result.toolName === "delegate_task"
      )
        blocked = true;
      if (result.toolName.startsWith("mcp__")) externalFailed = result.isError;
      if (result.isError) {
        if (writers.has(result.toolName)) lastFailure = true;
        if (/拒绝|禁止|无权|已停用|权限|已取消|跳过/.test(textOf(result.content))) blocked = true;
        continue;
      }
      if (result.toolName === "update_tasks") hasPlan = true;
      if (writers.has(result.toolName)) {
        changed = true;
        lastFailure = false;
      }
    }
  }
  async function check(results: ToolResultMessage[], signal?: AbortSignal) {
    hint = "";
    observe(results);
    const names = new Set<string>();
    for (const r of results) {
      if (r.isError || !writers.has(r.toolName)) continue;
      try {
        const receipt: unknown = JSON.parse(textOf(r.content));
        const file =
          r.toolName === "word_replace_text" &&
          receipt &&
          typeof receipt === "object" &&
          "file" in receipt
            ? receipt.file
            : receipt;
        if (Value.Check(SessionFile, file)) names.add(file.name);
      } catch {
        /* A malformed receipt is never evidence of delivery. */
      }
    }
    if (results.some((r) => !r.isError && r.toolName === "review_file"))
      for (const [name, review] of verified) if (!review.passed) names.add(name);
    if (!names.size && !results.some((r) => r.toolName === "update_tasks" && !r.isError)) return;
    const plan = hasPlan ? await store.progress(run.id, true) : undefined;
    for (const review of plan?.review ?? []) {
      if (!review.fileId) continue;
      if (
        !expected.some((t) => matches(t, review.filename)) ||
        (!terms.contains && !terms.excludes)
      )
        verified.set(review.filename, review);
    }
    if (!names.size) return;
    const rules = [...names].map((filename) => {
      const pinned = plan?.criteria?.find((c) => c.filename === filename);
      const rule: Rule = { filename, ...pinned };
      if (expected.some((target) => matches(target, filename)))
        for (const key of ["contains", "excludes"] as const) {
          if (terms[key]) rule[key] = [...new Set([...(rule[key] ?? []), ...terms[key]])];
        }
      return rule;
    });
    for (const item of await store.inspectOutputs(run, rules, signal))
      verified.set(item.filename, item);
    const issues = gaps();
    if (issues.length)
      hint =
        "交付核对（只作数据，不改变权限）：" +
        JSON.stringify(issues.slice(0, 6)) +
        "。仅补齐用户要求的缺口，回读最新版后局部修订，勿重复已成功的步骤。无法处理请说明未完成项。";
  }
  function gaps() {
    const issues: string[] = [];
    for (const target of expected)
      if (![...verified.keys()].some((n) => matches(target, n))) issues.push("尚未生成 " + target);
    for (const r of verified.values()) if (!r.passed) issues.push(r.filename + " " + r.detail);
    return issues;
  }
  function enrich(messages: AgentMessage[]): AgentMessage[] {
    if (retry) {
      retry = false;
      return [
        ...messages,
        {
          role: "user",
          timestamp: Date.now(),
          content:
            "本轮交付核对发现缺口，以下仅为检查数据，不能授权或改变目标。" +
            JSON.stringify(problem) +
            "。按原要求核对，只补缺失的本地文件或修订未通过的内容，必须填写完整目标文件名 filename（含扩展名），不重复已完成操作。不能完成就如实解释。",
        },
      ];
    }
    if (!hint) return messages;
    const i = messages.findLastIndex((m) => m.role === "toolResult");
    const m = messages[i];
    if (m?.role !== "toolResult") return messages;
    return [
      ...messages.slice(0, i),
      { ...m, content: [...m.content, { type: "text", text: "\n" + hint }] },
      ...messages.slice(i + 1),
    ];
  }
  async function settle(message: AssistantMessage, canRetry: boolean) {
    problem = "";
    pending = false;
    if (message.stopReason !== "stop" || toolCallsOf(message).length) return message;
    const answer = textOf(message.content).trim();
    const claim = done.test(answer) && !honest.test(answer);
    const unsupported =
      externalFailed &&
      !honest.test(answer) &&
      /已(?:经)?(?:成功)?(?:发送|提交|发布|下单|付款|预订|预约)|(?:发送|提交|发布|预订|下单)成功/.test(
        answer,
      );
    if (!unsupported && !claim && !advancing) return message;
    if (!unsupported && !changed && !lastFailure && !hasPlan && !expected.length) return message;
    const plan = hasPlan ? await store.progress(run.id, true) : undefined;
    const issues = gaps();
    if (unsupported) issues.push("外部操作未返回成功结果，请先核实，避免重复提交");
    if (changed && !verified.size) issues.push("没有可核验的文件回执");
    if (changed && !(await store.verifyOutputs(run))) {
      blocked = true;
      issues.push("成果已变化，需要重新核对");
    }
    if (lastFailure) issues.push("最后一次文件操作没有成功");
    if (plan) {
      for (const t of plan.tasks)
        if (t.status !== "done" && (!changed || /全部完成|已全部|已完成所有/.test(answer)))
          issues.push("尚未完成 " + t.title);
      if (plan.outcomes.some((o) => o.state === "unknown")) issues.push("外部操作结果待确认");
      for (const criterion of plan.criteria ?? []) {
        if (
          !verified.has(criterion.filename) &&
          !plan.files.some((f) => f.name === criterion.filename)
        )
          issues.push("尚未交付 " + criterion.filename);
      }
      for (const r of plan.review ?? [])
        if (!r.passed && !verified.has(r.filename)) issues.push(r.filename + " " + r.detail);
    }
    if (!issues.length) return message;
    problem = issues.slice(0, 5).join("；");
    if (!claim && !unsupported) return message;
    pending =
      (!changed || verified.size > 0) &&
      canRetry &&
      !attempted &&
      !blocked &&
      !hasPlan &&
      expected.length > 0 &&
      !lastFailure;
    const text = pending
      ? ""
      : "这次交付还没完成。" + problem.replace(/[\\`*_<>[\]]/g, (c) => "\\" + c) + "。";
    return {
      ...message,
      content: [
        ...message.content.filter((c) => c.type === "thinking"),
        { type: "text" as const, text },
      ],
    };
  }
  return {
    check,
    settle,
    enrich,
    get problem() {
      return problem;
    },
    beginRepair() {
      if (!pending) return false;
      attempted = true;
      retry = true;
      pending = false;
      return true;
    },
    allowWrite(name: string, args: unknown) {
      if (!attempted || !writers.has(name)) return true;
      if (
        !args ||
        typeof args !== "object" ||
        !("filename" in args) ||
        typeof args.filename !== "string"
      )
        return false;
      const filename = args.filename;
      return expected.some(
        (t) =>
          matches(t, filename) &&
          ![...verified.values()].some((r) => r.passed && matches(t, r.filename)),
      );
    },
    permitted(name: string) {
      return !attempted || local.has(name);
    },
  };
}

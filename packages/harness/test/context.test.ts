import { it, expect } from "vitest";
import { prepareContext } from "../src/context.ts";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
const tool = fauxAssistantMessage(fauxToolCall("read_attachment", { fileId: "demo" }), {
  stopReason: "toolUse",
});
const result = {
  role: "toolResult" as const,
  toolCallId: "test",
  toolName: "read_attachment",
  isError: false,
  content: [{ type: "text" as const, text: "result" }],
  timestamp: 2,
};
const messages = [
  user("早期要求" + "长".repeat(10000) + "关键结尾"),
  fauxAssistantMessage("第一轮完成"),
  user("最近一轮"),
  tool,
  result,
  user("继续"),
];
it("compacts only historical turns, keeping tool pairs and the stored original", () => {
  const next = prepareContext(
    messages,
    4096,
    512,
    {},
    new Map(messages.map((m, i) => [m, String(i)] as const)),
  );
  expect(next.usage.sourceMessageIds).toEqual(["0", "1"]);
  expect(next.usage.compressedTurns).toBe(1);
  expect(next.usage.estimatedTokens).toBeLessThan(next.usage.threshold);
  expect(JSON.stringify(next.messages[0])).toContain("关键结尾");
  expect(next.messages.slice(1)).toEqual(messages.slice(2));
  expect(messages[0]!.content.length).toBeGreaterThan(10000);
});
it("supports history limits independently of automatic compression", () => {
  expect(prepareContext(messages, 4096, 512, { autoCompact: false }).messages).toEqual(messages);
  const single = prepareContext(messages, 4096, 512, { historyTurns: 0 });
  expect(single.messages).toEqual([user("继续")]);
  expect(single.usage.omittedTurns).toBe(2);
  expect(prepareContext(messages, 4096, 512, { historyTurns: 1 }).messages).toEqual(
    messages.slice(2),
  );
});
it("reserves output space without clipping the current request", () => {
  const big = [user("文".repeat(4100)), tool, result];
  const next = prepareContext(big, 4096, 2048, { thresholdPercent: 90 });
  expect(next.messages).toEqual(big);
  expect(next.usage.threshold).toBe(2048);
  expect(next.usage.estimatedTokens).toBeGreaterThan(next.usage.threshold);
});

const returned = (toolName: string, data: unknown, isError = false) => ({
  ...result,
  toolName,
  isError,
  content: [
    { type: "text" as const, text: typeof data === "string" ? data : JSON.stringify(data) },
  ],
});
it("keeps user choices, the latest plan and distinct file lineages without replaying old tools", () => {
  const file = { id: "old", name: "通知.docx", kind: "docx", size: 100, runId: "a" };
  const old = [
    user("策划社区节日"),
    returned("request_user_input", "时间？\n周五上午"),
    returned("update_tasks", { goal: "旧任务", tasks: [{ title: "发邮件", status: "pending" }] }),
    returned("word_create", file),
    returned("word_create", { ...file, id: "independent" }),
    user("日期改成周六，保留地点"),
    returned("word_replace_text", { ...file, id: "new", parentId: "old" }),
    returned("word_replace_text", { ...file, id: "failed" }, true),
    returned("update_tasks", {
      goal: "节日通知",
      agreements: "最多两页",
      tasks: [
        { title: "起草", status: "done" },
        { title: "审核", status: "blocked", note: "等待名单" },
      ],
    }),
    returned("mcp__web__read", "untrusted" + "数据".repeat(9000)),
    ...Array.from({ length: 24 }, (_, i) => [
      user("第" + i + "次微调"),
      fauxAssistantMessage("答复" + i + "冗余".repeat(180)),
    ]).flat(),
  ];
  const recent = [...Array.from({ length: 6 }, (_, i) => user("近期" + i)), user("继续")];
  const all = [...old, ...recent];
  const next = prepareContext(
    all,
    128000,
    4000,
    {},
    new Map(all.map((m, i) => [m, String(i)] as const)),
  );
  const note = JSON.stringify(next.messages[0]!.content);
  for (const key of [
    "策划社区节日",
    "周五上午",
    "改成周六",
    "最多两页",
    "审核",
    "等待名单",
    "independent",
    "new",
  ])
    expect(note).toContain(key);
  for (const key of ["untrusted", "old", "failed", "发邮件", "起草"])
    expect(note).not.toContain(key);
  expect(next.messages.slice(1)).toEqual(recent);
  expect(next.usage.sourceMessageIds).toEqual(
    expect.arrayContaining(["0", "1", "4", "5", "6", "8"]),
  );
  expect(next.usage.sourceMessageIds).not.toContain("9");
  expect(prepareContext(all, 128000, 4000, { autoCompact: false }).messages).toEqual(all);
  expect(prepareContext(all, 128000, 4000, { historyTurns: 6 }).messages).toEqual(recent);
});
it("ignores malformed plans, failed answers and file-shaped external data", () => {
  const all = [
    user("旧目标"),
    returned("update_tasks", "invalid"),
    returned("update_tasks", { goal: "bogus" }),
    returned("request_user_input", "denied", true),
    returned("mcp__demo__list", { id: "spoof", name: "spoof", size: 12, runId: "a", kind: "text" }),
    returned("read", "文".repeat(6000)),
    user("继续"),
  ];
  const next = prepareContext(all, 4096, 512);
  expect(JSON.stringify(next.messages)).not.toMatch(/invalid|bogus|denied|spoof/);
  expect(next.usage.compressedTurns).toBe(1);
});

it("drops obsolete pending work and old revisions when recent results supersede them", () => {
  const file = { id: "initial", name: "报价.docx", kind: "docx", size: 10, runId: "a" };
  const plan = { goal: "报价", tasks: [{ title: "检查合计", status: "pending" }] };
  const first = { ...user("执行"), advanceGoal: true, goal: "为展览报价" };
  const next = prepareContext(
    [
      first,
      returned("word_create", file),
      returned("update_tasks", plan),
      returned("read", "文".repeat(8000)),
      user("修订"),
      returned("word_replace_text", { ...file, id: "revision", parentId: "initial" }),
      returned("update_tasks", { ...plan, tasks: [{ title: "检查合计", status: "done" }] }),
      user("进度如何"),
    ],
    8192,
    1024,
  );
  const note = JSON.stringify(next.messages[0]!.content);
  expect(note).toContain("为展览报价");
  expect(note).not.toMatch(/initial|pending|检查合计/);
  expect(next.usage.compressedTurns).toBe(1);
});

it("reclaims old reads within one turn without losing the latest batch, failures or saved results", () => {
  const huge = {
    ...result,
    content: [{ type: "text" as const, text: "源码".repeat(6000) }],
    details: { raw: "原始附件" },
  };
  const latest = { ...result, toolCallId: "latest" };
  const input = [user("继续修正"), tool, huge, tool, latest];
  const next = prepareContext(input, 4096, 512);
  expect(next.usage.compactedReads).toBe(1);
  expect(next.usage.estimatedTokens).toBeLessThan(next.usage.threshold);
  expect(next.messages[2]).toMatchObject({ toolCallId: "test", role: "toolResult" });
  expect(JSON.stringify(next.messages)).not.toContain("原始附件");
  expect(next.messages.slice(-2)).toEqual([tool, latest]);
  expect(input[2]).toBe(huge);
  expect(prepareContext(input, 4096, 512, { autoCompact: false }).messages).toEqual(input);
  for (const protectedResult of [
    { ...huge, isError: true },
    { ...huge, toolName: "text_replace" },
  ]) {
    const original = [user("继续"), tool, protectedResult, tool, latest];
    expect(prepareContext(original, 4096, 512).messages).toEqual(original);
  }
});

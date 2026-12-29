import { it, expect } from "vitest";
import { designHint } from "../src/design-flow.ts";
const user = (content: string) => ({ role: "user" as const, content, timestamp: 1 });
const result = (toolName: string, isError = false) => ({
  role: "toolResult" as const,
  toolName,
  toolCallId: "t",
  content: [],
  timestamp: 2,
  isError,
});
const brief = user("参考 OpenVetta 官网做一份交互网页");
const tools = new Set(["web_read", "web_search", "text_create", "update_tasks"]);
it("separates skill references, search, actual reading and verification", () => {
  const messages = [brief, result("skill_resource")];
  expect(designHint(messages, tools, false)).toContain("web_search");
  messages.push(result("web_search"));
  expect(designHint(messages, tools, false)).toContain("web_read");
  messages.push(result("web_read"));
  expect(designHint(messages, tools, false)).toContain("可迁移");
  messages.push(result("text_create"));
  expect(designHint(messages, tools, false)).toContain("回读");
  messages.push(user("交互更有活力"));
  expect(designHint(messages, tools, false)).toContain("最新补充");
});
it("only suggests available tools, honours offline and does not loop on failed reads", () => {
  const direct = user("参考 https://example.org 设计网页");
  expect(designHint([user("制作 OpenVetta 式的交互网页")], tools, false)).toContain("web_search");
  expect(designHint([direct], tools, false)).toContain("web_read");
  for (const input of [
    [direct, user("不要联网")],
    [direct, result("web_read", true)],
  ]) {
    expect(designHint(input, tools, false)).not.toContain("web_");
  }
  expect(designHint([direct], new Set(["text_create"]), false)).not.toContain("web_");
  expect(designHint([brief], new Set(["web_read"]), false)).toBe("");
  expect(designHint([user("只改标题")], tools, true)).toBe("");
  expect(designHint([user("查询网站状态")], tools, false)).toBe("");
});

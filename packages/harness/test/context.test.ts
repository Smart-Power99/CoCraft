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

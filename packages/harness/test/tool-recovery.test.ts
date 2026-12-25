import { it, expect } from "vitest";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { toolRecovery } from "../src/tool-recovery.ts";

function turn(name: string, args: Record<string, string>, body: unknown, isError = false) {
  const call = fauxToolCall(name, args);
  const message = fauxAssistantMessage(call, { stopReason: "toolUse" });
  const result = {
    role: "toolResult" as const,
    toolName: name,
    toolCallId: call.id,
    isError,
    timestamp: 1,
    content: [{ type: "text" as const, text: JSON.stringify(body) }],
  };
  return { message, result };
}
it("reserves a write before awaiting approval and restores protection after a question", () => {
  const args = { filename: "report.txt", content: "v1" };
  const recovery = toolRecovery();
  recovery.reserve("write", args);
  expect(() => recovery.reserve("text_create", { content: "v1", filename: "report.txt" })).toThrow(
    "重复操作",
  );
  const resumed = toolRecovery();
  resumed.restore([turn("write", args, {}).message]);
  expect(() => resumed.reserve("write", args)).toThrow("重复操作");
  expect(() => resumed.reserve("write", { ...args, content: "v2" })).not.toThrow();
  expect(() => toolRecovery().reserve("write", args)).not.toThrow();
});
it("guides empty searches without marking them failed, clears advice after success and respects access boundaries", () => {
  const guard = toolRecovery();
  const search = turn("grep", { query: "absent" }, { matches: [] });
  guard.observe(search.message, [search.result]);
  expect(JSON.stringify(guard.enrich([search.result]))).toContain("调整关键词");
  expect(search.result.isError).toBe(false);
  expect(() => guard.reserve("grep", { query: "absent" })).toThrow();
  guard.reserve("grep", { query: "different" });
  const ok = turn("grep", { query: "different" }, { matches: [1] });
  guard.observe(ok.message, [ok.result]);
  expect(guard.enrich([ok.result])).toEqual([ok.result]);
  const denied = turn("read", {}, "权限已变化", true);
  expect(guard.canCorrect([denied.result])).toBe(false);
  expect(guard.canCorrect([turn("image_gen", {}, "timeout", true).result])).toBe(false);
});
it("counts failed commands even when the sandbox returned normally, not partial batches", () => {
  const guard = toolRecovery();
  const bad = turn("bash", { command: "false" }, { exitCode: 1 });
  const ok = turn("bash", { command: "true" }, { exitCode: 0 });
  guard.observe(bad.message, [bad.result, ok.result]);
  expect(JSON.stringify(guard.enrich([bad.result, ok.result]))).toContain("退出码");
  for (let i = 0; i < 2; i++) guard.observe(bad.message, [bad.result]);
  expect(guard.closing).toBe(false);
  guard.observe(bad.message, [bad.result]);
  expect(guard.closing).toBe(true);
  expect(() => guard.reserve("write", {})).toThrow("已停止");
});

it("guides source searches and missing skill resources without changing the tool result", () => {
  const guard = toolRecovery();
  const miss = turn("read_attachment", { search: "missing" }, { matches: [], nextOffset: null });
  guard.observe(miss.message, [miss.result]);
  expect(JSON.stringify(guard.enrich([miss.result]))).toContain("调整关键词");
  const resource = turn("skill_resource", { path: "missing.md" }, "没有这个资源", true);
  guard.observe(resource.message, [resource.result]);
  expect(JSON.stringify(guard.enrich([resource.result]))).toContain("目录名");
  expect(guard.canCorrect([turn("skill_resource", {}, "没有权限", true).result])).toBe(false);
});

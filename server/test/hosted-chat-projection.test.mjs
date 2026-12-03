import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

async function load(path) {
  const compiled = await build({ entryPoints: [new URL(path, import.meta.url).pathname], bundle: true, write: false, format: "esm", platform: "node" });
  return import("data:text/javascript;base64," + Buffer.from(compiled.outputFiles[0].text).toString("base64"));
}
const { toAssistantMessage, replyState, replyRecovery } = await load("../../web/hosted/src/state/chat-projection.ts");
const { upsertMessage } = await load("../../web/hosted/src/state/message-projection.ts");
const base = { id: "reply", roomId: "private", kind: "ai", text: "已提交正文", status: "streaming", seq: 2, rev: 2,
  attachments: [], reasoning: "", reasoningMs: null, createdAt: "2026-12-03T00:00:00.000Z", data: { execution: "harness" } };

test("M1-16 assistant-ui只投影旧协议正文/真实状态，不包含工具参数或原始推理", () => {
  const projected = toAssistantMessage({ ...base, reasoning: "PRIVATE-RAW-REASONING", data: { ...base.data,
    runStatus: "RUNNING", toolArguments: "PRIVATE-TOOL", prompt: "PRIVATE-PROMPT" } });
  assert.equal(projected.id, base.id);
  assert.deepEqual(projected.content, [{ type: "text", text: base.text }]);
  assert.deepEqual(projected.status, { type: "running" });
  assert.doesNotMatch(JSON.stringify(projected), /PRIVATE-/);
  assert.equal(toAssistantMessage({ ...base, kind: "user" }).role, "user");
  assert.equal(toAssistantMessage({ ...base, kind: "system" }).role, "system");
});

test("M1-18 排队/生成/停止状态取真实服务端字段，终态优先于待收敛Run", () => {
  for (const [status, expected] of [[undefined, "submitting"], ["CREATED", "submitting"], ["QUEUED", "queued"], ["RUNNING", "generating"], ["CANCELLING", "stopping"]]) {
    assert.equal(replyState({ ...base, data: { execution: "harness", runStatus: status } }), expected);
  }
  for (const [status, expected, sdk] of [["done", "completed", "complete"], ["stopped", "stopped", "incomplete"], ["failed", "failed", "incomplete"]]) {
    const source = { ...base, status, data: { execution: "harness", runStatus: "RUNNING" } };
    assert.equal(replyState(source), expected);
    assert.equal(toAssistantMessage(source).status.type, sdk);
  }
  assert.equal(replyState({ ...base, data: null }), "generating", "旧协议不猜测排队态");
});

test("M1-16 更高业务rev的状态更新不能抹掉SSE已提交前缀，终态正文仍以服务器为准", () => {
  const progressing = upsertMessage([base], { ...base, rev: 3, text: "", data: { execution: "harness", runStatus: "CANCELLING" } });
  assert.equal(progressing[0].text, base.text);
  assert.equal(progressing[0].data.runStatus, "CANCELLING");
  const stopped = upsertMessage(progressing, { ...base, rev: 4, text: "已提交", status: "stopped" });
  assert.equal(stopped[0].text, "已提交");
  assert.equal(upsertMessage(stopped, base)[0].status, "stopped");
  assert.equal(upsertMessage(stopped, base).length, 1);
});

test("M1-18 错误提供重试/改问题/设置/权限恢复提示，认证与预算不伪装普通重试", () => {
  assert.equal(replyRecovery("model_authentication").settings, true);
  assert.equal(replyRecovery("budget_exceeded").settings, true);
  assert.match(replyRecovery("forbidden").text, /权限/);
  assert.match(replyRecovery("sensitive_data").text, /移除敏感信息/);
  assert.match(replyRecovery("model_context_limit").text, /缩小范围/);
  assert.match(replyRecovery("model_network").text, /重试/);
});

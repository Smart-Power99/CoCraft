import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { build } from "esbuild";
import { HarnessEvent } from "../src/harness/events/contracts.mjs";
import { ModelChunk, ModelRequest } from "../src/harness/models/executor.mjs";
import { CheckpointQuery, EventQuery, RunQuery } from "../src/harness/persistence/contracts.mjs";
import { CancelCommand, Principal, ResumeCommand, Submission } from "../src/harness/core/runtime.mjs";
import { createRun } from "../src/harness/core/run.mjs";

const actorId = randomUUID();
const sessionId = randomUUID();
const agent = {
  id: "cocraft-room", version: 2, kind: "room", systemPrompt: "共同建造",
  model: { connectionId: "room-agent", modelId: "studio-chat" }, tools: [], skills: [],
};
const input = {
  clientRequestId: "ports-request", scope: { sessionId, roomId: randomUUID(), visibility: "room", roomContextRevision: 10 },
  message: { text: "设计星空展厅" },
};
const run = createRun(input, agent, { actorId, trigger: { kind: "room-mention", messageId: randomUUID() } });
const event = (type = "run.created", payload = { status: "CREATED" }) => ({
  schemaVersion: 1, id: randomUUID(), runId: run.id, actorId, scope: run.input.scope,
  seq: 1, timestamp: run.createdAt, traceId: run.traceId, type, payload,
});

test("M0-09 内部事件封装绑定主体、可见性、trace 和独立 Run seq，状态与事件类型一致", () => {
  const value = HarnessEvent.parse(event());
  assert.deepEqual(HarnessEvent.parse(JSON.parse(JSON.stringify(value))), value);
  assert.equal(HarnessEvent.safeParse({ ...event(), seq: 0 }).success, false);
  assert.equal(HarnessEvent.safeParse({ ...event(), schemaVersion: 2 }).success, false);
  assert.equal(HarnessEvent.safeParse(event("run.completed", { status: "FAILED" })).success, false);
  assert.equal(HarnessEvent.safeParse(event("tool.unknown", { toolCallId: randomUUID(), status: "UNKNOWN" })).success, true);
  assert.equal(HarnessEvent.safeParse(event("tool.completed", { toolCallId: randomUUID(), status: "UNKNOWN" })).success, false);
  const stepId = randomUUID();
  assert.equal(HarnessEvent.safeParse({ ...event("step.started", { stepId }), stepId }).success, true);
  assert.equal(HarnessEvent.safeParse({ ...event("step.started", { stepId }), stepId: randomUUID() }).success, false);
  assert.equal(HarnessEvent.safeParse({ ...event(), scope: { ...run.input.scope, roomId: undefined } }).success, false);
});

test("M0-09/13 事件接受正文与公开摘要、引用型作品/审批，拒绝未定义载荷和原始推理", () => {
  const messageId = randomUUID();
  for (const value of [
    event("message.started", { messageId }),
    event("message.delta", { messageId, field: "text", text: "增量" }),
    event("message.completed", { messageId, message: { text: "结果" } }),
    event("approval.requested", { approvalId: randomUUID(), toolCallId: randomUUID() }),
    event("artifact.created", { artifactId: randomUUID(), versionId: randomUUID() }),
    event("context.built", { messageCount: 2 }),
    event("checkpoint.saved", { version: 1, lastEventSeq: 4 }),
    event("usage.updated", { usage: { estimated: false, inputTokens: 123 } }),
  ]) assert.equal(HarnessEvent.safeParse(value).success, true, value.type);
  assert.equal(HarnessEvent.safeParse(event("message.delta", { messageId, field: "reasoning", text: "private" })).success, false);
  assert.equal(HarnessEvent.safeParse(event("message.started", { messageId, apiKey: "private-secret" })).success, false);
  assert.equal(HarnessEvent.safeParse(event("made.up", {})).success, false);
});

test("M0-10 命令和查询分离，取消/恢复必须带版本，输入不能授权预算或审批", () => {
  assert.deepEqual(Principal.parse({ actorId }), { actorId });
  const submission = Submission.parse({ input, definition: agent, trigger: run.trigger });
  assert.equal(submission.input.scope.roomId, run.input.scope.roomId);
  assert.equal(Submission.safeParse({ ...submission, actorId: randomUUID() }).success, false);
  assert.equal(CancelCommand.safeParse({ runId: run.id }).success, false);
  assert.equal(CancelCommand.safeParse({ runId: run.id, expectedVersion: -1 }).success, false);
  const resume = { runId: run.id, expectedVersion: 3, checkpointVersion: 1, input: { text: "补充信息" } };
  assert.equal(ResumeCommand.safeParse(resume).success, true);
  for (const field of ["approve", "increaseBudget", "actorId", "status"]) {
    assert.equal(ResumeCommand.safeParse({ ...resume, [field]: true }).success, false);
  }
});

test("M0-11 存储查询严格限定 Run 和水位，缺省 checkpoint 版本读最新提交值", () => {
  assert.deepEqual(RunQuery.parse({ runId: run.id }), { runId: run.id });
  assert.deepEqual(EventQuery.parse({ runId: run.id, afterSeq: 0, limit: 500 }), { runId: run.id, afterSeq: 0, limit: 500 });
  for (const value of [-1, 1.1, "2"]) {
    assert.equal(EventQuery.safeParse({ runId: run.id, afterSeq: value, limit: 10 }).success, false);
  }
  assert.equal(EventQuery.safeParse({ runId: run.id, afterSeq: 0, limit: 501 }).success, false);
  assert.equal(EventQuery.safeParse({ runId: run.id, afterSeq: 0, limit: 10, roomSeq: 10 }).success, false);
  assert.deepEqual(CheckpointQuery.parse({ runId: run.id }), { runId: run.id });
  assert.equal(CheckpointQuery.safeParse({ runId: run.id, version: -1 }).success, false);
});

test("M0-11 模型请求引用配置，连接凭据独立注入，模型边界拒绝 UI 审批与未知输出", () => {
  const request = {
    runId: run.id, stepId: randomUUID(), model: run.definition.model,
    messages: [{ role: "user", parts: [{ type: "text", text: "模型输入" }] }],
  };
  assert.deepEqual(ModelRequest.parse(request), request);
  assert.equal(ModelRequest.safeParse({ ...request, apiKey: "private-secret" }).success, false);
  assert.equal(ModelRequest.safeParse({ ...request, model: { ...request.model, apiKey: "private-secret" } }).success, false);
  assert.equal(ModelRequest.safeParse({ ...request, messages: [{ role: "user", parts: [{ type: "approval", approvalId: randomUUID(), status: "approved" }] }] }).success, false);
  for (const chunk of [
    { type: "text-delta", text: "正文" },
    { type: "reasoning-summary", text: "允许公开的摘要", visibility: "public" },
    { type: "usage", usage: { estimated: true, cost: 0.02, currency: "USD" } },
    { type: "finish", reason: "stop" },
  ]) assert.deepEqual(ModelChunk.parse(chunk), chunk);
  assert.equal(ModelChunk.safeParse({ type: "reasoning", text: "private-thought" }).success, false);
  assert.equal(ModelChunk.safeParse({ type: "finish", reason: "error" }).success, false);
});

test("M0-08 核心模块依赖不包含 Hosted/Local 数据库或模型 SDK", async () => {
  const result = await build({
    entryPoints: ["src/harness/core/run.mjs", "src/harness/core/runtime.mjs", "src/harness/core/errors.mjs", "src/harness/core/state-machine.mjs", "src/harness/core/run-manager.mjs", "src/harness/core/run-execution.mjs"],
    bundle: true, platform: "node", format: "esm", outdir: "unused", write: false, metafile: true,
  });
  for (const path of Object.keys(result.metafile.inputs)) {
    assert.doesNotMatch(path, /src\/(hosted|local)\/|node_modules\/.*(?:@ai-sdk|\/ai\/)/, path);
  }
  const external = Object.values(result.metafile.outputs).flatMap(output => output.imports);
  assert.ok(!external.some(item => item.path === "node:sqlite"));
});

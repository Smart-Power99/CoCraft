import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { AgentDefinition, Checkpoint, Message, MessagePart, Run, RunInput, Step, ToolCall, Usage } from "../src/harness/schemas/contracts.mjs";
import { HarnessError, publicError } from "../src/harness/core/errors.mjs";
import { createRun } from "../src/harness/core/run.mjs";

const actorId = randomUUID();
const sessionId = randomUUID();
const definition = () => ({
  id: "cocraft-chat", version: 1, kind: "chat", systemPrompt: "共同建造，遵守成员权限",
  model: { connectionId: "platform-default", modelId: "studio-chat", reasoningEffort: "medium" },
  tools: [], skills: ["compose"],
});
const input = () => ({
  clientRequestId: "contract-request", scope: { sessionId, visibility: "private" }, message: { text: "建造博物馆" },
});
const context = () => ({ actorId, trigger: { kind: "chat" } });

test("M0-09/12 Run 绑定可信主体和 Agent 版本，保留输入，定义快照与原配置解耦", () => {
  const agent = definition();
  const request = input();
  const run = createRun(request, agent, context());
  assert.equal(run.actorId, actorId);
  assert.equal(run.status, "CREATED");
  assert.equal(run.rootRunId, run.id);
  assert.equal(run.parentRunId, null);
  assert.equal(run.version, 0);
  assert.equal(run.lastEventSeq, 0);
  assert.equal(run.agentId, agent.id);
  assert.equal(run.agentVersion, agent.version);
  agent.model.modelId = "changed-model";
  request.message.text = "修改原输入";
  assert.equal(run.definition.model.modelId, "studio-chat");
  assert.equal(run.input.message.text, "建造博物馆");
  assert.equal(Run.safeParse({ ...run, agentVersion: 2 }).success, false);
  assert.equal(Run.safeParse({ ...run, rootRunId: randomUUID() }).success, false);
  assert.equal(Run.safeParse({ ...run, createdAt: "2026-12-02T12:00:00Z", updatedAt: "2026-12-02T12:00:00.1Z" }).success, true);
  assert.equal(Run.safeParse({ ...run, createdAt: "2026-12-02T12:00:00.1Z", updatedAt: "2026-12-02T12:00:00Z" }).success, false);
});

test("M0-12 配置严格拒绝明文密钥及未知扩展，客户端不能伪造 actor/trigger/Run 状态", () => {
  for (const field of ["apiKey", "gateway_key_enc", "headers", "credentials", "metadata"]) {
    assert.equal(AgentDefinition.safeParse({ ...definition(), [field]: "private-secret-fixture" }).success, false);
    const agent = definition();
    agent.model[field] = "private-secret-fixture";
    assert.equal(AgentDefinition.safeParse(agent).success, false);
    assert.throws(() => createRun(input(), agent, context()), error => {
      assert.equal(error.code, "invalid_input");
      assert.doesNotMatch(JSON.stringify(error), /private-secret-fixture|unrecognized_keys|stack/);
      return true;
    });
  }
  for (const field of ["actorId", "trigger", "status", "parentRunId", "definition"]) {
    assert.equal(RunInput.safeParse({ ...input(), [field]: "forged" }).success, false);
  }
});

test("M0-12 公共运行需要房间及上下文水位，版本需要作品，子运行不能扩大私有范围或更换主体", () => {
  const request = input();
  const roomId = randomUUID();
  request.scope = { sessionId, visibility: "room", roomId, roomContextRevision: 12 };
  assert.equal(RunInput.safeParse(request).success, true);
  for (const field of ["roomId", "roomContextRevision"]) {
    const broken = structuredClone(request);
    delete broken.scope[field];
    assert.equal(RunInput.safeParse(broken).success, false);
  }
  assert.equal(RunInput.safeParse({ ...request, baseVersionId: randomUUID() }).success, false);
  assert.equal(RunInput.safeParse({ ...request, artifactId: randomUUID(), baseVersionId: randomUUID() }).success, true);
  const parent = createRun(input(), definition(), context());
  const child = createRun(input(), definition(), { ...context(), parent, trigger: { kind: "subagent" } });
  assert.equal(child.rootRunId, parent.id);
  assert.equal(child.parentRunId, parent.id);
  for (const overrides of [
    { actorId: randomUUID() },
    { request },
    { request: { ...input(), scope: { sessionId: randomUUID(), visibility: "private" } } },
  ]) {
    assert.throws(() => createRun(overrides.request ?? input(), definition(), {
      ...context(), actorId: overrides.actorId ?? actorId, parent,
    }), error => error.code === "forbidden");
  }
});

test("M0-13 旧 text 可投影为 parts，结构化输出保留，禁止 raw reasoning 和不一致的双重正文", () => {
  assert.deepEqual(Message.parse({ text: "旧消息" }), { text: "旧消息", parts: [{ type: "text", text: "旧消息" }] });
  const parts = [
    { type: "text", text: "正文" },
    { type: "reasoning-summary", text: "可公开的摘要", visibility: "public" },
    { type: "tool-call", toolCallId: randomUUID() },
    { type: "file", fileId: randomUUID(), mediaType: "text/plain", filename: "draft.txt" },
    { type: "image", fileId: randomUUID(), mediaType: "image/png" },
    { type: "citation", sourceId: "room-source-1", title: "原始讨论" },
    { type: "approval", approvalId: randomUUID(), status: "pending" },
    { type: "data", schemaId: "build-progress", value: { completed: 2 } },
  ];
  assert.deepEqual(Message.parse({ text: "正文", parts }).parts, parts);
  assert.equal(Message.safeParse({ text: "不匹配", parts }).success, false);
  assert.equal(MessagePart.safeParse({ type: "reasoning", text: "private-thought" }).success, false);
  assert.equal(MessagePart.safeParse({ type: "reasoning-summary", text: "summary", visibility: "private" }).success, false);
  assert.equal(MessagePart.safeParse({ type: "image", fileId: randomUUID(), mediaType: "image/svg+xml" }).success, false);
  assert.equal(MessagePart.safeParse({ type: "data", schemaId: "bad-json", value: { undefinedValue: undefined } }).success, false);
  assert.equal(RunInput.safeParse({ ...input(), message: { text: "   " } }).success, false);
  for (const part of parts.filter(part => ["tool-call", "approval", "reasoning-summary"].includes(part.type))) {
    assert.equal(RunInput.safeParse({ ...input(), message: { text: "", parts: [part] } }).success, false);
  }
});

test("M0-09 Step、ToolCall、Checkpoint 和 Usage 可序列化，未知结果与失败不混同", () => {
  const run = createRun(input(), definition(), context());
  const step = Step.parse({ schemaVersion: 1, id: randomUUID(), runId: run.id, index: 0, version: 0,
    phase: "model", attempt: 1, status: "PENDING", createdAt: run.createdAt, updatedAt: run.updatedAt });
  const call = ToolCall.parse({ schemaVersion: 1, id: randomUUID(), runId: run.id, stepId: step.id, version: 0,
    callId: "provider-call-1", toolName: "read_artifact", arguments: { artifactId: randomUUID() },
    status: "UNKNOWN", createdAt: run.createdAt, updatedAt: run.updatedAt });
  const checkpoint = Checkpoint.parse({ schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: 0,
    phase: "before-tool", messages: [run.input.message], pendingToolCallIds: [call.id], createdAt: run.createdAt });
  assert.deepEqual(Checkpoint.parse(JSON.parse(JSON.stringify(checkpoint))), checkpoint);
  assert.equal(ToolCall.safeParse({ ...call, arguments: { invalid: () => {} } }).success, false);
  assert.equal(Step.safeParse({ ...step, index: -1 }).success, false);
  assert.equal(Usage.safeParse({ estimated: false, inputTokens: -1 }).success, false);
  assert.equal(Usage.safeParse({ estimated: true, cost: 1.5 }).success, false);
  assert.deepEqual(Usage.parse({ estimated: false }), { estimated: false });
});

test("M0-14 错误投影只包含安全文案，内部 trace 和敏感 cause 不进入客户端 JSON", () => {
  const error = new HarnessError("model_error", { cause: new Error("Bearer private-upstream-key") });
  assert.equal(error.cause.message, "Bearer private-upstream-key");
  assert.ok(error.traceId);
  assert.equal(error.retryable, true);
  assert.deepEqual(publicError(error), { code: "model_error", retryable: true, userMessage: "模型未能完成请求，请稍后重试" });
  assert.doesNotMatch(JSON.stringify(error), /Bearer|traceId|cause|stack/);
  assert.doesNotMatch(JSON.stringify(publicError(new Error("private-upstream-key"))), /private-upstream-key|stack/);
  error.userMessage = "mutated-private-key";
  assert.doesNotMatch(JSON.stringify(publicError(error)), /mutated-private-key/);
  assert.equal(new HarnessError("unknown-upstream-code").code, "internal_error");
});

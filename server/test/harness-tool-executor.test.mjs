import assert from "node:assert/strict";
import { test } from "node:test";
import { z } from "zod";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { createToolRegistry } from "../src/harness/tools/registry.mjs";
import { createToolExecutor } from "../src/harness/tools/executor.mjs";
import { createToolPolicy } from "../src/harness/tools/policy.mjs";
import { toolResultForModel, toolResultForStorage } from "../src/harness/tools/results.mjs";

const definition = {
  id: "cocraft.read_note", version: 1, description: "读取授权笔记",
  inputSchema: z.strictObject({ id: z.uuid() }), outputSchema: z.strictObject({ text: z.string() }),
  source: { kind: "builtin", id: "cocraft.test" }, risk: "read", permissions: ["notes.read"],
  timeoutMs: 500, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: true,
};
const grant = { agentToolIds: new Set([definition.id]), permissions: new Set(["notes.read"]) };
const name = "cocraft_read_note";
const errorCode = code => ({ code });

test("M3-01/02 版本快照、模型名称及 Agent 与用户授权交集", () => {
  const registry = createToolRegistry();
  const read = () => ({ text: "笔记" });
  const v1 = registry.register(definition, read);
  const snapshot = registry.discover(grant);
  assert.equal(v1.definition.name, name);
  assert.equal(snapshot.get(name), v1);
  assert.equal(registry.discover({ ...grant, agentToolIds: new Set(["unknown"]) }).size, 0);
  assert.equal(registry.discover({ ...grant, permissions: new Set() }).size, 0);
  assert.throws(() => registry.register(definition, read), errorCode("conflict"));
  assert.throws(() => registry.register({ ...definition, id: "cocraft_read_note" }, read), errorCode("conflict"));
  assert.throws(() => registry.register({ ...definition, name: "invalid.name" }, read), errorCode("invalid_input"));
  assert.throws(() => registry.register({ ...definition, risk: "write" }, read), errorCode("invalid_input"));
  const v2 = registry.register({ ...definition, version: 2, permissions: ["notes.read", "notes.review"] }, read);
  assert.equal(registry.discover(grant).size, 0);
  assert.equal(registry.discover({ ...grant, permissions: new Set(["notes.read", "notes.review"]) }).get(name), v2);
  assert.equal(registry.discover({ ...grant, pinnedVersions: new Map([[definition.id, 1]]) }).get(name), v1);
  assert.equal(registry.discover({ ...grant, pinnedVersions: new Map([[definition.id, 99]]) }).size, 0);
  assert.equal(snapshot.get(name), v1);
});

test("M3-03 校验、授权、审批、意图、实际读取、结果提交按序发生", async () => {
  const registry = createToolRegistry();
  const observed = [];
  const run = { runId: crypto.randomUUID(), stepId: crypto.randomUUID(), toolCallId: crypto.randomUUID(),
    signal: new AbortController().signal };
  const input = { id: crypto.randomUUID() };
  let output = { text: "私有笔记" };
  registry.register(definition, (args, context) => {
    assert.deepEqual(args, input);
    assert.equal(context.toolCallId, run.toolCallId);
    assert.equal(context.runId, run.runId);
    assert.ok(context.signal instanceof AbortSignal);
    observed.push("execute");
    return { status: "completed", modelContent: output, artifactRefs: [], error: null, usage: null,
      displayData: { title: "已读取笔记" } };
  });
  const executor = createToolExecutor(registry.discover(grant));
  const hooks = {
    async decide() { observed.push("authorize", "approval"); return { type: "allow" }; },
    async persistIntent() { observed.push("intent"); },
    async persistResult(value) {
      const record = toolResultForStorage(value);
      if (value.status === "completed") {
        assert.deepEqual(toolResultForModel(value), { type: "json", value: output });
        assert.equal(record.view.displayData.title, "已读取笔记");
        assert.deepEqual(record.audit, { status: "completed", artifactCount: 0, code: null, usage: null });
      } else {
        assert.deepEqual(toolResultForModel(value), { type: "error-json", value: { code: "tool_invalid_output", message: "工具返回了无法读取的结果" } });
        assert.equal(record.audit.code, "tool_invalid_output");
      }
      assert.doesNotMatch(JSON.stringify(record), /私有笔记|modelContent/);
      observed.push("result");
    },
  };
  assert.equal((await executor.execute(name, input, run, hooks)).status, "completed");
  assert.deepEqual(observed.splice(0), ["authorize", "approval", "intent", "execute", "result"]);
  await assert.rejects(executor.execute(name, { ...input, approval: true }, run, hooks), errorCode("invalid_input"));
  await assert.rejects(executor.execute("unregistered", input, run, hooks), errorCode("forbidden"));
  await assert.rejects(executor.execute(name, input, run, { ...hooks, decide: async () => ({ type: "deny", reason: "subject" }) }), errorCode("forbidden"));
  await assert.rejects(executor.execute(name, input, run, { ...hooks, persistResult: undefined }), errorCode("invalid_input"));
  assert.deepEqual(observed, []);
  const pending = await executor.execute(name, input, run, { ...hooks, decide: async () => { observed.push("authorize"); return { type: "require-approval" }; } });
  assert.equal(pending, "require-approval");
  assert.deepEqual(observed.splice(0), ["authorize"]);
  const storageFailure = new Error("提交失败");
  await assert.rejects(executor.execute(name, input, run, {
    ...hooks, persistIntent: async () => { throw storageFailure; },
  }), storageFailure);
  assert.deepEqual(observed.splice(0), ["authorize", "approval"]);
  output = { text: 42 };
  const invalid = await executor.execute(name, input, run, hooks);
  assert.equal(invalid.status, "failed");
  assert.equal(invalid.modelContent, null);
  assert.deepEqual(observed, ["authorize", "approval", "intent", "execute", "result"]);
});

test("M3-07/09 只重试明确失败的幂等读取，每次重查权限并只提交一次结果", async () => {
  const registry = createToolRegistry();
  const calls = [];
  registry.register({ ...definition, timeoutMs: 20, retry: { maxAttempts: 2, backoffMs: 10 } }, async (_args, { signal }) => {
    calls.push("call");
    if (calls.filter(call => call === "call").length === 1) {
      await new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason), { once: true }));
    }
    return { status: "completed", modelContent: { text: "已读取" }, artifactRefs: [], error: null, usage: null, displayData: null };
  });
  const executor = createToolExecutor(registry.discover(grant));
  const id = crypto.randomUUID();
  const result = await executor.execute(name, { id }, { runId: id, stepId: id, toolCallId: id, signal: new AbortController().signal }, {
    decide: () => { calls.push("auth"); return { type: "allow" }; },
    persistIntent: async () => { calls.push("intent"); }, persistResult: async () => { calls.push("result"); },
  });
  assert.equal(result.status, "completed");
  assert.deepEqual(calls, ["auth", "intent", "call", "auth", "call", "result"]);
});

test("M3-07/09 写入超时后结果待核实，不重复调用；取消阻止迟到提交", async () => {
  const registry = createToolRegistry();
  let calls = 0;
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  registry.register({ ...definition, risk: "write", idempotent: true, parallel: false,
    timeoutMs: 25, retry: { maxAttempts: 2, backoffMs: 1 } }, async () => {
    calls++;
    if (calls === 2) entered.resolve();
    await release.promise;
    throw new Error("fixture-private-upstream-message");
  });
  const executor = createToolExecutor(registry.discover(grant));
  const id = crypto.randomUUID();
  const committed = [];
  const hooks = { decide: () => ({ type: "allow" }), persistIntent: async () => {},
    persistResult: async result => { committed.push(result); } };
  const first = await executor.execute(name, { id }, { runId: id, stepId: id, toolCallId: id, signal: new AbortController().signal }, hooks);
  assert.deepEqual([first.status, first.error.code, calls], ["unknown", "tool_result_unknown", 1]);
  const controller = new AbortController();
  const stopped = executor.execute(name, { id }, { runId: id, stepId: id, toolCallId: crypto.randomUUID(), signal: controller.signal }, hooks);
  await entered.promise;
  controller.abort(new HarnessError("cancelled"));
  release.resolve();
  await assert.rejects(stopped, errorCode("cancelled"));
  assert.deepEqual(committed, [first]);
  assert.doesNotMatch(JSON.stringify(committed), /fixture-private-upstream-message/);
});

test("M3-10/11 策略取 Agent、主体、资源和预算交集，对未知授予默认拒绝", async () => {
  const registry = createToolRegistry();
  const read = registry.register(definition, () => {});
  const write = registry.register({ ...definition, id: "cocraft.write_note", permissions: ["notes.write"],
    risk: "write", parallel: false }, () => {});
  const allowed = registry.discover({ agentToolIds: new Set([definition.id, write.definition.id]), permissions: new Set(["notes.read", "notes.write"]) });
  let subject = true, resource = true, budget = true;
  const calls = [];
  const decide = createToolPolicy({ tools: allowed,
    checkSubject: () => { calls.push("subject"); return subject; },
    checkResource: () => { calls.push("resource"); return resource; },
    checkBudget: () => { calls.push("budget"); return budget; },
  });
  const id = crypto.randomUUID();
  const context = { runId: id, stepId: id, toolCallId: id, signal: new AbortController().signal };
  assert.deepEqual(await decide({ ...read.definition }, { id }, context), { type: "deny", reason: "subject" });
  assert.deepEqual(calls, []);
  assert.deepEqual(await decide(read.definition, { id }, context), { type: "allow" });
  assert.deepEqual(calls.splice(0), ["subject", "resource", "budget"]);
  assert.deepEqual(await decide(write.definition, { id }, context), { type: "require-approval" });
  budget = false;
  assert.deepEqual(await decide(write.definition, { id }, context), { type: "deny", reason: "budget" });
  resource = false;
  assert.deepEqual(await decide(read.definition, { id }, context), { type: "deny", reason: "resource" });
  subject = false;
  assert.deepEqual(await decide(read.definition, { id }, context), { type: "deny", reason: "subject" });
});

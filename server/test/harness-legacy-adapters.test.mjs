import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { createUIMessageStream, readUIMessageStream } from "ai";
import { createHostedRunAdapter, createUIMessageRunAdapter, writeUIMessageBatch } from "../src/harness/events/legacy-adapters.mjs";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { transitionStep } from "../src/harness/core/state-machine.mjs";
import { bounded } from "./hosted-helpers.mjs";
import { deferred, outputFixture } from "./harness-output-fixtures.mjs";

function hostedAdapter(f, { purpose, revoke } = {}) {
  const messageId = randomUUID(); let writes = 0;
  let record = { id: messageId, roomId: f.run.input.scope.sessionId, kind: "ai", rev: 40, text: "", reasoning: "",
    status: "streaming", stoppedBy: null, error: null, ...(purpose && { purpose }) };
  const adapter = createHostedRunAdapter({ reader: f.reader, runId: f.run.id, messageId,
    projectMessage: async ({ projection }) => {
      if (revoke) f.setAllowed(false);
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(projection.status) && record.status === "streaming") {
        writes++;
        record = { ...record, rev: 41, text: projection.messages[0]?.body.text ?? "", reasoning: projection.messages[0]?.reasoningSummary ?? "",
          status: { COMPLETED: "done", FAILED: "failed", CANCELLED: "stopped" }[projection.status],
          error: projection.error ? { code: projection.error.code, message: projection.error.userMessage } : null,
          stoppedBy: projection.cancelledBy ? { id: projection.cancelledBy, name: "真实停止者" } : null };
      }
      return record;
    },
  });
  return { adapter, messageId, get writes() { return writes; }, get record() { return record; } };
}

async function parseUI(chunks, operationOutcome) {
  let outcome;
  const stream = createUIMessageStream({ execute: ({ writer }) => { writeUIMessageBatch(writer, { chunks, outcome: operationOutcome }); },
    onEnd: event => { outcome = event.outcome.status; }, onError: () => "safe-failure",
  });
  const snapshots = [];
  for await (const value of readUIMessageStream({ stream, onError: () => {} })) snapshots.push(value);
  return { text: snapshots.at(-1)?.parts.filter(part => part.type === "text").map(part => part.text).join(""), outcome };
}

test("M1-11 Hosted真实协议形状：初次snapshot、后续delta、终态message；业务rev独立于Run seq", async t => {
  const second = deferred(), secondReady = deferred(), finish = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "第一段" }; await second.promise;
    yield { type: "text-delta", text: "第二段" }; secondReady.resolve(); await finish.promise;
    yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { maxBytes: 1 } });
  const task = f.start(); await bounded(f.changed.promise, "首段未提交");
  const host = hostedAdapter(f);
  const first = await host.adapter.read(f.principal);
  assert.equal(first.frames[0].event, "message"); assert.equal(first.frames[0].id, 40);
  assert.deepEqual(first.frames[1], { event: "snapshot", data: { id: host.messageId, text: "第一段", reasoning: "" } });
  assert.deepEqual((await host.adapter.read(f.principal)).frames, []);
  second.resolve(); await secondReady.promise;
  const [next, repeated] = await Promise.all([host.adapter.read(f.principal), host.adapter.read(f.principal)]);
  assert.deepEqual(next.frames, [{ event: "delta", data: { id: host.messageId, text: "第二段" } }]);
  assert.deepEqual(repeated.frames, []);
  finish.resolve(); await task;
  const final = await host.adapter.read(f.principal);
  assert.equal(final.frames[0].id, 41);
  assert.equal(final.frames[0].data.text, "第一段第二段"); assert.equal(final.frames[0].data.status, "done");
  assert.equal(host.writes, 1);
  assert.deepEqual((await host.adapter.read(f.principal)).frames, []);
});

test("M1-11 Local UIMessage增量/终态通过实际锁定SDK parser，重连前缀不重复", async t => {
  const second = deferred(), ready = deferred(), finish = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "甲" }; await second.promise;
    yield { type: "text-delta", text: "乙" }; ready.resolve(); await finish.promise;
    yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { maxBytes: 1 } });
  const task = f.start(); await f.changed.promise;
  const ui = createUIMessageRunAdapter({ reader: f.reader, runId: f.run.id });
  const chunks = (await ui.read(f.principal)).chunks;
  assert.deepEqual(chunks.map(chunk => chunk.type), ["start", "text-start", "text-delta"]);
  second.resolve(); await ready.promise;
  chunks.push(...(await ui.read(f.principal)).chunks);
  const reconnect = createUIMessageRunAdapter({ reader: f.reader, runId: f.run.id });
  const fresh = (await reconnect.read(f.principal)).chunks;
  assert.equal(fresh.find(chunk => chunk.type === "text-delta").delta, "甲乙");
  finish.resolve(); await task;
  const terminal = await ui.read(f.principal), terminalFresh = await reconnect.read(f.principal);
  chunks.push(...terminal.chunks);
  fresh.push(...terminalFresh.chunks);
  assert.deepEqual(await parseUI(chunks, terminal.outcome), { text: "甲乙", outcome: "completed" });
  assert.deepEqual(await parseUI(fresh, terminalFresh.outcome), { text: "甲乙", outcome: "completed" });
  assert.deepEqual((await ui.read(f.principal)).chunks, []);
});

for (const cancel of [true, false]) {
  test(`M1-11 ${cancel ? "停止" : "错误"}保留部分内容，SDK不报告completed，Hosted错误沿用code/message`, async t => {
    const ready = deferred(), release = deferred();
    const f = await outputFixture(t, async function* (_, c) {
      await c.beforeModel(0); yield { type: "text-delta", text: "部分结果" }; ready.resolve();
      if (cancel) await new Promise((_, reject) => c.signal.addEventListener("abort", () => reject(c.signal.reason), { once: true }));
      else { await release.promise; throw new HarnessError("model_network"); }
    }, { outputBuffer: { maxBytes: 1 } });
    const task = f.start(); await ready.promise;
    const ui = createUIMessageRunAdapter({ reader: f.reader, runId: f.run.id });
    const chunks = (await ui.read(f.principal)).chunks;
    const current = await f.repos.runs.get({ runId: f.run.id });
    if (cancel) await f.service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
    else release.resolve();
    await task; const terminal = await ui.read(f.principal); chunks.push(...terminal.chunks);
    const parsed = await parseUI(chunks, terminal.outcome);
    assert.equal(parsed.text, "部分结果"); assert.equal(parsed.outcome, cancel ? "aborted" : "failed");
    assert.ok(!chunks.some(chunk => chunk.type === "finish"));
    const host = hostedAdapter(f);
    const frame = (await host.adapter.read(f.principal)).frames[0];
    assert.equal(frame.data.status, cancel ? "stopped" : "failed");
    if (cancel) assert.equal(frame.data.stoppedBy.id, f.principal.actorId);
    else assert.deepEqual(frame.data.error, { code: "model_network", message: "模型网关连接失败，请稍后重试" });
  });
}

test("M1-11 明确可公开摘要映射reasoning，Local不暴露推理或工具参数；operation不发正文delta", async t => {
  const release = deferred(), ready = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "公开" }; ready.resolve(); await release.promise;
    yield { type: "reasoning-summary", text: "可公开摘要", visibility: "public" };
    yield { type: "tool-call", toolCallId: "private-call", toolName: "load_skill", input: { secretText: "PRIVATE-ARG" }, visibility: "private" };
    yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { maxBytes: 1 } });
  const task = f.start(); await ready.promise;
  const operation = hostedAdapter(f, { purpose: "operation" });
  assert.deepEqual((await operation.adapter.read(f.principal)).frames.map(frame => frame.event), ["message"]);
  release.resolve(); await task;
  const frame = (await operation.adapter.read(f.principal)).frames[0];
  assert.equal(frame.data.reasoning, "可公开摘要");
  const ui = createUIMessageRunAdapter({ reader: f.reader, runId: f.run.id });
  const batch = await ui.read(f.principal), chunks = batch.chunks;
  assert.doesNotMatch(JSON.stringify(chunks), /PRIVATE-ARG|可公开摘要|tool-call/);
  assert.equal((await parseUI(chunks, batch.outcome)).text, "公开");
});

test("M1-11 每次读取与投影后重查权限；拒绝换主体、跨Room DTO及撤权后的帧", async t => {
  const f = await outputFixture(t, async function* (_, c) { await c.beforeModel(0); yield { type: "text-delta", text: "结果" }; yield { type: "finish", reason: "stop" }; });
  await f.start(); const host = hostedAdapter(f);
  await host.adapter.read(f.principal);
  await assert.rejects(host.adapter.read({ actorId: randomUUID() }), error => error.code === "forbidden");
  f.setAllowed(false);
  await assert.rejects(host.adapter.read(f.principal), error => error.code === "forbidden");
  f.setAllowed(true);
  const revoked = hostedAdapter(f, { revoke: true });
  await assert.rejects(revoked.adapter.read(f.principal), error => error.code === "forbidden");
  f.setAllowed(true);
  const invalid = createHostedRunAdapter({ reader: f.reader, runId: f.run.id, messageId: "bound", projectMessage: async () => ({ id: "bound", roomId: randomUUID(), kind: "ai", status: "done", rev: 1 }) });
  await assert.rejects(invalid.read(f.principal), error => error.code === "invalid_input");
});

test("M1-11 终态后UNKNOWN核验审计不重新打开UI流或重复发终态", async t => {
  const ready = deferred(), release = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "部分" }; ready.resolve(); await release.promise;
  }, { limits: { cancellationTimeoutMs: 10 }, outputBuffer: { maxBytes: 1 } });
  const task = f.start(); await ready.promise;
  const current = await f.repos.runs.get({ runId: f.run.id });
  await f.service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
  const failed = await task;
  const ui = createUIMessageRunAdapter({ reader: f.reader, runId: f.run.id });
  await ui.read(f.principal);
  const step = JSON.parse(f.db.prepare("SELECT data FROM agent_steps WHERE run_id=?").get(failed.id).data);
  const time = new Date().toISOString();
  const resolved = transitionStep(step, { type: "resolve", expectedVersion: step.version, outcome: "FAILED" }, {
    now: time, outcome: { entityId: step.id, runId: failed.id, outcome: "FAILED", evidenceId: randomUUID() },
  });
  await f.repos.runs.commit({ ...failed, version: failed.version + 1, updatedAt: time }, failed.version, {
    schemaVersion: 1, id: randomUUID(), runId: failed.id, actorId: failed.actorId, scope: failed.input.scope, traceId: failed.traceId,
    seq: failed.lastEventSeq + 1, timestamp: time, type: "step.failed", stepId: step.id, payload: { stepId: step.id },
  }, undefined, { step: { record: resolved, expectedVersion: step.version } });
  assert.deepEqual((await ui.read(f.principal)).chunks, []);
  release.resolve();
});

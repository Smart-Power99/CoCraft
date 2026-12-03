import assert from "node:assert/strict";
import { test } from "node:test";
import { randomUUID } from "node:crypto";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { connect, eventFor, newRun } from "./harness-storage-fixtures.mjs";
import { bounded } from "./hosted-helpers.mjs";

function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
function aborted(signal) { return new Promise((_, reject) => {
  if (signal.aborted) reject(signal.reason);
  else signal.addEventListener("abort", () => reject(signal.reason), { once: true });
}); }

async function fixture(t, execute, options = {}) {
  const db = connect(); t.after(() => db.close());
  const source = newRun(); const principal = { actorId: source.actorId };
  const repos = createSQLiteRepositories(db, { authorize: access => access.actorId === principal.actorId });
  let allowed = true;
  const manager = createRunManager({ runs: repos.runs, authorize: async () => {}, readDefinition: async () => source.definition });
  const run = await manager.submit({ input: source.input, definition: source.definition, trigger: source.trigger }, principal);
  const authorize = async actor => { if (!allowed || actor.actorId !== principal.actorId) throw new HarnessError("forbidden"); };
  const dependencies = { runs: repos.runs, checkpoints: repos.checkpoints, authorize,
    readBudget: async () => ({ modelCalls: 2, outputTokens: 8192 }), execute,
    limits: { cancellationTimeoutMs: 30, ...options.limits }, ...options,
  };
  const service = createRunExecution(dependencies);
  return { db, principal, repos, run, service, dependencies, setAllowed: value => { allowed = value; },
    current: () => repos.runs.get({ runId: run.id }),
    snapshot: () => repos.checkpoints.get({ runId: run.id }),
  };
}
async function* success(_, { beforeModel }) {
  await beforeModel(0);
  yield { type: "text-delta", text: "共同建造" };
  yield { type: "usage", usage: { estimated: false, inputTokens: 2, outputTokens: 3 } };
  yield { type: "finish", reason: "stop" };
}

test("M1-07/08 真实SQLite领取、完成与最终正文/用量原子保存，重复领取拒绝", async t => {
  const f = await fixture(t, success);
  const result = await f.service.executeRun({ runId: f.run.id }, f.principal);
  assert.equal(result.status, "COMPLETED");
  assert.deepEqual(result.usage, { estimated: false, inputTokens: 2, outputTokens: 3 });
  const checkpoint = await f.snapshot();
  assert.equal(checkpoint.messages[0].text, "共同建造");
  assert.equal(checkpoint.lastEventSeq, result.lastEventSeq);
  assert.equal(f.db.prepare("SELECT status FROM agent_steps").get().status, "COMPLETED");
  await assert.rejects(f.service.executeRun({ runId: f.run.id }, f.principal), error => error.code === "conflict");
  const events = await f.repos.events.read({ runId: f.run.id, afterSeq: 0, limit: 50 });
  assert.equal(events.filter(event => ["run.completed", "run.failed", "run.cancelled"].includes(event.type)).length, 1);
});

test("M1-08 QUEUED取消无需模型，完成先提交后取消不得改写终态", async t => {
  let called = false;
  const f = await fixture(t, async function* () { called = true; });
  const cancelled = await f.service.cancel({ runId: f.run.id, expectedVersion: f.run.version }, f.principal);
  assert.equal(cancelled.status, "CANCELLED");
  await assert.rejects(f.service.executeRun({ runId: f.run.id }, f.principal), error => error.code === "conflict");
  assert.equal(called, false);
  const g = await fixture(t, success);
  const done = await g.service.executeRun({ runId: g.run.id }, g.principal);
  await assert.rejects(g.service.cancel({ runId: done.id, expectedVersion: done.version }, g.principal), error => error.code === "invalid_transition");
  assert.equal((await g.current()).status, "COMPLETED");
});

test("M1-08 取消已接受后错误/迟到完成不能覆盖，部分正文与Step停止一致", async t => {
  const ready = deferred();
  const f = await fixture(t, async function* (_, controls) {
    await controls.beforeModel(0);
    yield { type: "text-delta", text: "已生成部分" };
    ready.resolve();
    await aborted(controls.signal);
    yield { type: "finish", reason: "stop" };
  });
  const running = f.service.executeRun({ runId: f.run.id }, f.principal);
  await ready.promise;
  const current = await f.current();
  const accepted = await f.service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
  assert.equal(accepted.status, "CANCELLING");
  const stopped = await bounded(running, "运行取消未收敛");
  assert.equal(stopped.status, "CANCELLED");
  assert.equal((await f.snapshot()).messages[0].text, "已生成部分");
  assert.equal(f.db.prepare("SELECT status FROM agent_steps").get().status, "CANCELLED");
});

test("M1-08 无权或旧版本取消不触发Abort，另一实例不能假称控制在途Run", async t => {
  const ready = deferred(); const release = deferred(); let signal;
  const f = await fixture(t, async function* (_, controls) {
    signal = controls.signal; await controls.beforeModel(0); ready.resolve(); await release.promise;
    yield { type: "text-delta", text: "正常结果" }; yield { type: "finish", reason: "stop" };
  });
  const task = f.service.executeRun({ runId: f.run.id }, f.principal);
  await ready.promise;
  const run = await f.current();
  await assert.rejects(f.service.executeRun({ runId: run.id }, { actorId: randomUUID() }), error => error.code === "forbidden");
  await assert.rejects(f.service.cancel({ runId: run.id, expectedVersion: run.version }, { actorId: randomUUID() }), error => error.code === "forbidden");
  await assert.rejects(f.service.cancel({ runId: run.id, expectedVersion: run.version - 1 }, f.principal), error => error.code === "conflict");
  const elsewhere = createRunExecution(f.dependencies);
  await assert.rejects(elsewhere.cancel({ runId: run.id, expectedVersion: run.version }, f.principal), error => error.code === "conflict");
  assert.equal(signal.aborted, false);
  release.resolve(); assert.equal((await task).status, "COMPLETED");
});

test("M1-08 取消未确认记录Step UNKNOWN和失败，迟到结果不再写库", async t => {
  const ready = deferred(); const release = deferred(); const late = deferred();
  const f = await fixture(t, async function* (_, controls) {
    await controls.beforeModel(0); yield { type: "text-delta", text: "取消前内容" }; ready.resolve();
    await release.promise;
    try { yield { type: "text-delta", text: "迟到结果" }; } finally { late.resolve(); }
  });
  const task = f.service.executeRun({ runId: f.run.id }, f.principal);
  await ready.promise;
  const current = await f.current();
  await f.service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
  const failed = await task;
  assert.equal(failed.status, "FAILED"); assert.equal(failed.error.code, "cancellation_failed");
  assert.equal(f.db.prepare("SELECT status FROM agent_steps").get().status, "UNKNOWN");
  assert.equal((await f.snapshot()).messages[0].text, "取消前内容");
  const eventCount = failed.lastEventSeq;
  release.resolve(); await late.promise;
  assert.equal((await f.current()).lastEventSeq, eventCount);
  assert.equal((await f.snapshot()).messages[0].text, "取消前内容");
});

test("M1-07 Run执行期限终止已响应的调用，部分内容保留且不标成功", async t => {
  const f = await fixture(t, async function* (_, controls) {
    await controls.beforeModel(0); yield { type: "text-delta", text: "截止前内容" }; await aborted(controls.signal);
  }, { limits: { runTimeoutMs: 40, cancellationTimeoutMs: 100 } });
  const result = await f.service.executeRun({ runId: f.run.id }, f.principal);
  assert.equal(result.status, "FAILED"); assert.equal(result.error.code, "run_timeout");
  assert.equal((await f.snapshot()).messages[0].text, "截止前内容");
  assert.equal(f.db.prepare("SELECT status FROM agent_steps").get().status, "FAILED");
});

test("M1-07 输出达到硬限制保存有限前缀并失败，长度/过滤结束各有明确分类", async t => {
  for (const [reason, code] of [["stop", "model_output_limit"], ["length", "model_output_limit"], ["content-filter", "model_content_filtered"]]) {
    const f = await fixture(t, async function* (_, controls) {
      await controls.beforeModel(0);
      yield { type: "text-delta", text: reason === "stop" ? "超出四字的内容" : "部分" };
      yield { type: "finish", reason };
    }, { limits: { maxOutputChars: 4 } });
    const result = await f.service.executeRun({ runId: f.run.id }, f.principal);
    assert.equal(result.error.code, code);
    assert.ok((await f.snapshot()).messages[0].text.length <= 4);
  }
});

test("M1-07 显式调用/token授权不足阻断，未知用量不伪造0，预算上调不扩大本次授权", async t => {
  for (const grant of [{ modelCalls: 0, outputTokens: 8192 }, { modelCalls: 2, outputTokens: 0 }, null]) {
    const f = await fixture(t, success, { readBudget: async () => grant });
    const result = await f.service.executeRun({ runId: f.run.id }, f.principal);
    assert.equal(result.error.code, "budget_exceeded");
    assert.deepEqual(result.usage, { estimated: false });
  }
  let reads = 0;
  const f = await fixture(t, async function* (_, controls) {
    assert.equal((await controls.beforeModel(0)).maxOutputTokens, 100);
    await controls.beforeModel(1);
  }, { readBudget: async () => (++reads === 1 ? { modelCalls: 1, outputTokens: 100 } : { modelCalls: 2, outputTokens: 8192 }) });
  const result = await f.service.executeRun({ runId: f.run.id }, f.principal);
  assert.equal(result.error.code, "budget_exceeded");
});

test("M1-07 每次调用重新检查授权和步数，不接受绕过beforeModel或空回复的假成功", async t => {
  const ready = deferred(); const resume = deferred();
  const f = await fixture(t, async function* (_, controls) {
    await controls.beforeModel(0); ready.resolve(); await resume.promise; await controls.beforeModel(1);
  });
  const task = f.service.executeRun({ runId: f.run.id }, f.principal);
  await ready.promise; f.setAllowed(false); resume.resolve();
  assert.equal((await task).error.code, "forbidden");
  for (const execute of [
    async function* () { yield { type: "finish", reason: "stop" }; },
    async function* (_, c) { await c.beforeModel(0); yield { type: "finish", reason: "stop" }; },
    async function* (_, c) { await c.beforeModel(0); await c.beforeModel(2); },
  ]) {
    const g = await fixture(t, execute);
    assert.equal((await g.service.executeRun({ runId: g.run.id }, g.principal)).status, "FAILED");
  }
});

test("M1-08 两个实例只能有一个成功领取，终态提交故障不假报已完成", async t => {
  const ready = deferred(); const release = deferred();
  const f = await fixture(t, async function* (_, c) {
    await c.beforeModel(0); ready.resolve(); await release.promise;
    yield { type: "text-delta", text: "完成" }; yield { type: "finish", reason: "stop" };
  });
  const task = f.service.executeRun({ runId: f.run.id }, f.principal);
  await ready.promise;
  await assert.rejects(createRunExecution(f.dependencies).executeRun({ runId: f.run.id }, f.principal), error => error.code === "conflict");
  release.resolve(); await task;
  const g = await fixture(t, success);
  const broken = createRunExecution({ ...g.dependencies, runs: { ...g.repos.runs, commit: async (run, ...args) => {
    if (run.status === "COMPLETED") throw new HarnessError("storage_busy");
    return g.repos.runs.commit(run, ...args);
  } } });
  await assert.rejects(broken.executeRun({ runId: g.run.id }, g.principal), error => error.code === "storage_busy");
  assert.equal((await g.current()).status, "RUNNING");
  assert.equal((await g.snapshot()).phase, "streaming");
  assert.equal((await g.snapshot()).messages[0].text, "共同建造");
});

test("M1-08 领取提交后、模型Step启动前取消，不启动Step或读取额度", async t => {
  const f = await fixture(t, success);
  const claimed = deferred(); const release = deferred();
  let budgets = 0;
  const service = createRunExecution({ ...f.dependencies, readBudget: async () => { budgets++; return { modelCalls: 1, outputTokens: 10 }; },
    runs: { ...f.repos.runs, commit: async (run, version, event, ...rest) => {
      const saved = await f.repos.runs.commit(run, version, event, ...rest);
      if (event.type === "run.started") { claimed.resolve(); await release.promise; }
      return saved;
    } },
  });
  const task = service.executeRun({ runId: f.run.id }, f.principal);
  await claimed.promise;
  const current = await f.current();
  const cancel = service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
  release.resolve();
  assert.equal((await cancel).status, "CANCELLING");
  assert.equal((await task).status, "CANCELLED");
  assert.equal(budgets, 0);
  const events = await f.repos.events.read({ runId: f.run.id, afterSeq: 0, limit: 50 });
  assert.ok(!events.some(event => event.type === "step.started"));
  assert.equal(f.db.prepare("SELECT status FROM agent_steps").get().status, "CANCELLED");
});

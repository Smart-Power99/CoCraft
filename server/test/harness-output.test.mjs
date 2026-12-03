import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { test } from "node:test";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { createCommittedReader } from "../src/harness/events/committed-reader.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { Message } from "../src/harness/schemas/contracts.mjs";
import { connect, eventFor } from "./harness-storage-fixtures.mjs";
import { bounded } from "./hosted-helpers.mjs";
import { deferred, outputFixture } from "./harness-output-fixtures.mjs";

test("M1-10/12 字节阈值合并Unicode增量，提交后事件/Checkpoint/回放一致，终态双事件原子", async t => {
  const release = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "造" }; yield { type: "text-delta", text: "物" };
    await release.promise; yield { type: "text-delta", text: "间" }; yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { intervalMs: 5000, maxBytes: 6 } });
  const task = f.start(); await bounded(f.changed.promise, "UTF8字节阈值未触发");
  const snapshot = await f.read();
  assert.equal(snapshot.projection.messages[0].body.text, "造物");
  assert.equal(snapshot.projection.messages[0].status, "streaming");
  const progress = await f.repos.checkpoints.get({ runId: f.run.id });
  assert.equal(progress.phase, "streaming"); assert.equal(progress.messages[0].text, "造物");
  release.resolve(); const done = await task;
  const final = await f.read();
  assert.equal(final.projection.status, "COMPLETED");
  assert.equal(final.projection.messages[0].body.text, "造物间");
  const events = await f.repos.events.read({ runId: f.run.id, afterSeq: 0, limit: 100 });
  assert.equal(events.filter(event => event.type === "message.delta").length, 2);
  assert.deepEqual(events.slice(-2).map(event => event.type), ["message.completed", "run.completed"]);
  assert.equal(events.at(-1).seq, done.lastEventSeq);
  assert.equal(events.at(-2).timestamp, events.at(-1).timestamp);
  assert.equal((await f.repos.checkpoints.get({ runId: f.run.id })).lastEventSeq, done.lastEventSeq);
});

test("M1-12 无新token时也按短时间flush，终态前强制flush未达字节阈值的尾部", async t => {
  const release = deferred();
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "时间触发" }; await release.promise;
    yield { type: "text-delta", text: "尾部" }; yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { intervalMs: 10, maxBytes: 4096 } });
  const task = f.start(); await bounded(f.changed.promise, "时间阈值未触发");
  assert.equal((await f.read()).projection.messages[0].body.text, "时间触发");
  release.resolve(); await task;
  assert.equal((await f.read()).projection.messages[0].body.text, "时间触发尾部");
});

test("M1-10/12 取消和模型失败保存已接收尾部，回放终态一致，取消人有真实审计", async t => {
  for (const cancel of [true, false]) {
    const ready = deferred(); const release = deferred();
    const f = await outputFixture(t, async function* (_, c) {
      await c.beforeModel(0); yield { type: "text-delta", text: "保留前缀" }; ready.resolve();
      if (cancel) await new Promise((_, reject) => c.signal.addEventListener("abort", () => reject(c.signal.reason), { once: true }));
      else { await release.promise; throw new HarnessError("model_network"); }
    });
    const task = f.start(); await ready.promise;
    const before = await f.read(); assert.equal(before.projection.messages[0].body.text, "");
    if (cancel) {
      await f.service.cancel({ runId: f.run.id, expectedVersion: before.run.version }, f.principal);
    } else release.resolve();
    await task;
    const after = await f.read();
    assert.equal(after.projection.messages[0].body.text, "保留前缀");
    assert.equal(after.projection.messages[0].status, cancel ? "stopped" : "failed");
    assert.equal(after.projection.status, cancel ? "CANCELLED" : "FAILED");
    if (cancel) assert.equal(after.projection.cancelledBy, f.principal.actorId);
  }
});

test("M1-10 只保存正文/公开摘要，不把私人工具参数或原始协议写进公开输出事件", async t => {
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0);
    yield { type: "tool-call", toolCallId: "private-call", toolName: "load_skill", input: { slug: "PRIVATE-ARG-MARKER" }, visibility: "private" };
    yield { type: "text-delta", text: "公开正文" };
    yield { type: "reasoning-summary", text: "允许公开的摘要", visibility: "public" };
    yield { type: "usage", usage: { estimated: false, outputTokens: 7 } };
    yield { type: "finish", reason: "stop" };
  });
  await f.start(); const { projection } = await f.read();
  assert.equal(projection.messages[0].reasoningSummary, "允许公开的摘要");
  assert.deepEqual(projection.usage, { estimated: false, outputTokens: 7 });
  const rows = f.db.prepare("SELECT data FROM agent_events").all();
  assert.doesNotMatch(JSON.stringify(rows), /PRIVATE-ARG-MARKER|providerMetadata|apiKey/);
});

test("M1-12 delta事务失败不发布未提交正文，Run/seq/Checkpoint保留已提交前缀", async t => {
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "甲" }; yield { type: "text-delta", text: "乙" };
    yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { maxBytes: 1 } });
  f.db.exec(`CREATE TEMP TRIGGER reject_delta BEFORE INSERT ON agent_events
    WHEN new.type='message.delta' AND json_extract(new.data,'$.payload.text')='乙'
    BEGIN SELECT RAISE(ABORT,'fixture-delta-failed'); END;`);
  await assert.rejects(f.start(), error => error.code === "conflict");
  const read = await f.read();
  assert.equal(read.projection.status, "RUNNING");
  assert.equal(read.projection.messages[0].body.text, "甲");
  assert.equal((await f.repos.checkpoints.get({ runId: f.run.id })).messages[0].text, "甲");
  assert.ok(!JSON.stringify(f.db.prepare("SELECT data FROM agent_events").all()).includes('"乙"'));
});

test("M1-10 终态pair第二事件失败回滚message.completed，不能出现虚假已完成投影", async t => {
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0); yield { type: "text-delta", text: "已提交正文" }; yield { type: "finish", reason: "stop" };
  });
  f.db.exec("CREATE TEMP TRIGGER reject_terminal BEFORE INSERT ON agent_events WHEN new.type='run.completed' BEGIN SELECT RAISE(ABORT,'fixture-terminal-failed'); END;");
  await assert.rejects(f.start(), error => error.code === "conflict");
  const read = await f.read();
  assert.equal(read.projection.messages[0].status, "streaming");
  assert.equal(read.projection.messages[0].body.text, "已提交正文");
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM agent_events WHERE type='message.completed'").get().n, 0);
  assert.equal(read.run.status, "RUNNING");
});

test("M1-10 原单事件兼容，原子终态pair拒绝错序/多事件/不匹配Checkpoint且无写入", async t => {
  const f = await outputFixture(t, async function* () {});
  const started = transitionRun(f.run, { type: "start", expectedVersion: f.run.version }, { now: new Date().toISOString() });
  const run = await f.repos.runs.commit(started, f.run.version, eventFor(started, "run.started", { status: "RUNNING" }));
  const final = transitionRun(run, { type: "complete", expectedVersion: run.version }, { now: new Date().toISOString() });
  const completed = eventFor(final, "message.completed", { messageId: randomUUID(), message: Message.parse({ text: "A" }) });
  const terminal = { ...eventFor(final, "run.completed", { status: "COMPLETED" }), seq: completed.seq + 1 };
  const cp = { schemaVersion: 1, runId: run.id, version: 1, lastEventSeq: run.lastEventSeq,
    phase: "after-model", messages: [Message.parse({ text: "B" })], pendingToolCallIds: [], createdAt: final.updatedAt };
  for (const pair of [[terminal, completed], [completed, terminal, terminal], [completed, terminal]]) {
    await assert.rejects(f.repos.runs.commit(final, run.version, pair, cp), error => error.code === "invalid_input");
  }
  await assert.rejects(f.repos.runs.commit(final, run.version, [{ ...completed, stepId: randomUUID() }, terminal],
    { ...cp, messages: [Message.parse({ text: "A" })] }), error => error.code === "invalid_input");
  assert.deepEqual(await f.repos.runs.get({ runId: run.id }), run);
});

test("M1-10 读取超过500个事件时分页/授权，撤权后停止而不返回部分结果", async t => {
  const f = await outputFixture(t, async function* (_, c) {
    await c.beforeModel(0);
    for (let i = 0; i < 505; i++) yield { type: "text-delta", text: "字" };
    yield { type: "finish", reason: "stop" };
  }, { outputBuffer: { maxBytes: 1 } });
  await f.start(); let pages = 0;
  const reader = createCommittedReader({ ...f.repos, events: { read: async query => { pages++; return f.repos.events.read(query); } },
    authorize: async actor => { if (actor.actorId !== f.principal.actorId) throw new HarnessError("forbidden"); },
  });
  assert.equal((await reader.read({ runId: f.run.id }, f.principal)).projection.messages[0].body.text.length, 505);
  assert.equal(pages, 2);
  let allowed = true;
  const revoked = createCommittedReader({ ...f.repos, events: { read: async query => { const page = await f.repos.events.read(query); allowed = false; return page; } },
    authorize: async () => { if (!allowed) throw new HarnessError("forbidden"); },
  });
  await assert.rejects(revoked.read({ runId: f.run.id }, f.principal), error => error.code === "forbidden");
});

test("M1-12 强杀流式进程后新连接恢复所有已提交正文，不把streaming快照当续跑能力", { timeout: 12_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-output-crash-")); t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "run.sqlite");
  const child = fork(new URL("./harness-output-worker.mjs", import.meta.url), [filename], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL"); await exited; });
  const [identity] = await bounded(once(child, "message"), "未收到已提交正文屏障");
  child.kill("SIGKILL"); await bounded(exited, "输出进程未退出");
  const db = connect(filename); t.after(() => db.close());
  const repos = createSQLiteRepositories(db, { authorize: access => access.actorId === identity.actorId });
  const reader = createCommittedReader({ ...repos, authorize: async actor => { if (actor.actorId !== identity.actorId) throw new HarnessError("forbidden"); } });
  const { projection } = await reader.read({ runId: identity.runId }, { actorId: identity.actorId });
  assert.equal(projection.status, "RUNNING");
  assert.equal(projection.messages[0].body.text, "已".repeat(1400));
  assert.ok(!projection.messages[0].body.text.includes("未提交"));
  assert.equal((await repos.checkpoints.get({ runId: identity.runId })).phase, "streaming");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

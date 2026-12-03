import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, writeFile, readFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { createSQLiteQueue } from "../src/harness/persistence/queue.mjs";
import { externalEffectKey, settleInterrupted } from "../src/harness/core/recovery.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { bounded, createRoom, hosted } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const root = "/api/agent/runs";
const entry = fileURLToPath(new URL("./m2-recovery-entry.mjs", import.meta.url));
const markerPath = app => join(dirname(app.database), "m2-test-commit-kill");
const skillText = "M2-PRIVATE-SKILL-TEXT".repeat(350);
const readRows = (app, runId) => app.withDatabase(db => db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? ORDER BY version")
  .all(runId).map(row => JSON.parse(row.data)));

async function until(read, message) {
  return bounded((async () => {
    for (let n = 0; n < 190; n++) {
      const value = await read();
      if (value) return value;
      await delay(20);
    }
    throw new Error(message);
  })(), message);
}
async function fixture(t, point) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0",
    COCRAFT_DAILY_LIMIT: "1", COCRAFT_TEST_RECOVERY_POINT: point }, entry);
  const file = join(app.skillsDir, "planning", "SKILL.md");
  await mkdir(dirname(file));
  await writeFile(file, "---\nname: planning\ndescription: 规划\n---\n" + skillText);
  await app.start();
  const owner = await app.setup();
  const sessionId = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  return { upstream, app, owner, file, sessionId };
}
async function killed(app) {
  const id = await until(() => readFile(markerPath(app), "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  }), "未命中事务提交后的进程强杀");
  await app.stop("SIGKILL");
  return id;
}
function expire(app, runId) {
  app.withDatabase(db => db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, runId));
}
async function final(app, runId, owner) {
  return until(async () => {
    const result = await app.call(root + "/" + runId, "GET", undefined, owner.cookie);
    assert.equal(result.status, 200, JSON.stringify(result.data));
    return ["COMPLETED", "FAILED", "CANCELLED"].includes(result.data.run.status) && result.data.run;
  }, "恢复后 Run 未终结");
}
async function connection(app, work) {
  const db = new DatabaseSync(app.database);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  try { return await work(db); } finally { db.close(); }
}
function eventFor(run, type, payload, stepId) {
  return { schemaVersion: 1, id: crypto.randomUUID(), runId: run.id, actorId: run.actorId,
    scope: run.input.scope, traceId: run.traceId, seq: run.lastEventSeq + 1, timestamp: run.updatedAt, type, payload,
    ...(stepId && { stepId }) };
}
async function submitStreaming(app, upstream, owner, sessionId, clientId) {
  const result = await app.call(root, "POST", { sessionId, clientId, text: "输出测试前缀", skill: "none" }, owner.cookie);
  assert.equal(result.status, 202, JSON.stringify(result.data));
  const model = await upstream.next();
  model.write("已提交正文");
  await until(async () => (await app.call(`${root}/${result.data.runId}`, "GET", undefined, owner.cookie))
    .data.run?.text === "已提交正文", "等待流式正文落库");
  return { ...result.data, model };
}
function assertAtomic(app, runId) {
  app.withDatabase(db => {
    const stored = db.prepare(`SELECT q.attempt, r.status, r.last_event_seq, count(e.seq) AS events,
      count(DISTINCT json_extract(e.data,'$.payload.messageId')) FILTER (WHERE e.type='message.started') AS messages
      FROM agent_runs r JOIN agent_run_queue q ON q.run_id=r.id JOIN agent_events e ON e.run_id=r.id WHERE r.id=?`).get(runId);
    assert.equal(stored.last_event_seq, stored.events);
    assert.equal(stored.messages, 1);
    assert.equal(stored.attempt, 2);
    const bad = db.prepare(`SELECT count(*) n FROM agent_checkpoints c JOIN agent_events e ON e.run_id=c.run_id AND e.seq=c.last_event_seq
      WHERE c.run_id=? AND e.type='checkpoint.saved'
      AND (json_extract(e.data,'$.payload.version') != c.version OR json_extract(e.data,'$.payload.lastEventSeq') != c.last_event_seq)`).get(runId);
    assert.equal(bad.n, 0);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
}

for (const point of ["after-model", "tool-before", "partial-tools", "after-tools"]) {
  test(`M2-07～09 真正重启恢复 ${point}，继续同一Run且不再请求首模型`, { timeout: 20_000 }, async t => {
    const { upstream, app, owner, sessionId } = await fixture(t, point);
    const submitted = await app.call(root, "POST", { sessionId, clientId: "m2-checkpoint-skills", text: "规划房间", skill: "auto" }, owner.cookie);
    assert.equal(submitted.status, 202, JSON.stringify(submitted.data));
    const first = await upstream.next();
    first.chunk({ tool_calls: [0, 1].map(index => ({ index, id: `lookup-${index}`, type: "function",
      function: { name: "load_skill", arguments: '{"slug":"planning"}' } })) });
    first.done("tool_calls", { prompt_tokens: 7, completion_tokens: 2 });
    const runId = await killed(app);
    assert.equal(runId, submitted.data.runId);
    const interrupted = readRows(app, runId).at(-1);
    const oldCompleted = interrupted.execution.loop.tools.filter(tool => tool.status === "completed");
    assert.equal(oldCompleted.length, { "after-model": 0, "tool-before": 0, "partial-tools": 1, "after-tools": 2 }[point]);
    assert.doesNotMatch(JSON.stringify(interrupted), /M2-PRIVATE-SKILL-TEXT|fixture-default-gateway-key|http:\/\//);
    if (point === "partial-tools") {
      await app.start();
      await delay(170);
      assert.equal(upstream.requestCount, 1);
      assert.equal(app.withDatabase(db => db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(runId).attempt), 1);
      expire(app, runId);
    } else {
      expire(app, runId);
      await app.start();
    }
    const second = await upstream.next();
    assert.equal(upstream.requestCount, 2);
    assert.equal(second.body.messages.filter(m => m.role === "tool").length, 2);
    assert.ok(!second.body.tools?.length);
    second.write("同一回复恢复完成"); second.done("stop", { prompt_tokens: 10, completion_tokens: 3 });
    const completed = await final(app, runId, owner);
    assert.equal(completed.status, "COMPLETED");
    assert.equal(completed.text, "同一回复恢复完成");
    assert.equal(completed.aiMessageId, submitted.data.aiMessageId);
    const usage = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(runId).data).usage);
    assert.deepEqual(usage, { estimated: false, inputTokens: 17, outputTokens: 5 });
    const progress = readRows(app, runId);
    for (const tool of oldCompleted) {
      assert.ok(progress.filter(c => c.version > interrupted.version).every(c =>
        c.execution.loop.tools.some(item => item.id === tool.id && item.status === "completed" && item.resultRef === tool.resultRef)));
    }
    assertAtomic(app, runId);
    const attempts = app.withDatabase(db => db.prepare("SELECT data FROM agent_events WHERE run_id=? AND type='attempt.interrupted'")
      .all(runId).map(row => JSON.parse(row.data).payload));
    assert.deepEqual(attempts.map(item => [item.attempt, item.disposition]), [[1, "resume"]]);
    const me = (await app.call("/api/me", "GET", undefined, owner.cookie)).data.me;
    assert.equal(me.model.quota.used, 1, "原次数保留一次，续跑不重新预占");
  });
}

test("M2-10 活跃旧进程失约，新持有者接管后迟到正文与同版本写入均不能覆盖", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t);
  const { runId, model } = await submitStreaming(app, upstream, owner, sessionId, "m2-expired-live");
  await connection(app, async db => {
    const queue = createSQLiteQueue(db, { authorize: () => true });
    const old = queue.get(runId);
    const stale = createSQLiteRepositories(db, { authorize: () => true, lease: () => old });
    const run = await stale.runs.get({ runId });
    assert.equal(queue.claimInterrupted({ owner: old.owner, runId, expectedVersion: run.version }), null);
    expire(app, runId);
    assert.equal(queue.claimInterrupted({ owner: old.owner, runId, expectedVersion: run.version - 1 }), null);
    // The same owner string still cannot authenticate an old fencing token.
    const held = queue.claimInterrupted({ owner: old.owner, runId, expectedVersion: run.version });
    assert.equal(held.attempt, old.attempt);
    assert.equal(held.fencingToken, old.fencingToken + 1);
    const stop = transitionRun(run, { type: "fail", expectedVersion: run.version, code: "interrupted" }, { now: new Date().toISOString() });
    await assert.rejects(stale.runs.commit(stop, run.version, eventFor(stop, "run.failed", { status: "FAILED", error: stop.error })), e => e.code === "conflict");
    model.write("过期进程的迟到结果"); model.done();
    await bounded(model.closed, "旧进程未结束HTTP流");
    const winner = createSQLiteRepositories(db, { authorize: () => true, lease: () => held });
    const latest = await winner.runs.get({ runId });
    const checkpoint = await winner.checkpoints.get({ runId });
    assert.equal(checkpoint.messages[0].text, "已提交正文");
    const step = JSON.parse(db.prepare("SELECT data FROM agent_steps WHERE run_id=?").get(runId).data);
    await settleInterrupted(winner.runs, { run: latest, checkpoint, step, attempt: held.attempt });
  });
  const failed = await final(app, runId, owner);
  assert.equal(failed.text, "已提交正文"); assert.equal(failed.error.code, "interrupted");
  assert.equal(upstream.requestCount, 1);
});

test("M2-11 首次模型流强杀后尝试标为中断、前缀可查、未报告用量保持未知", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t);
  const { runId, aiMessageId } = await submitStreaming(app, upstream, owner, sessionId, "m2-kill-inflight");
  await app.stop("SIGKILL"); expire(app, runId); await app.start();
  const failed = await final(app, runId, owner);
  assert.equal(failed.status, "FAILED"); assert.equal(failed.error.code, "interrupted");
  assert.equal(failed.text, "已提交正文"); assert.equal(upstream.requestCount, 1);
  app.withDatabase(db => {
    const attempt = db.prepare("SELECT data FROM agent_events WHERE run_id=? AND type='attempt.interrupted'").all(runId);
    assert.deepEqual(attempt.map(row => JSON.parse(row.data).payload), [{ attempt: 1, phase: "streaming", modelIndex: 0, disposition: "fail" }]);
    assert.equal(db.prepare("SELECT status FROM agent_steps WHERE run_id=?").get(runId).status, "UNKNOWN");
    const run = JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(runId).data);
    assert.deepEqual(run.usage, { estimated: false });
    assert.equal(db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(runId).attempt, 1);
    assert.equal(db.prepare("SELECT status FROM messages WHERE id=?").get(aiMessageId).status, "failed");
  });
});

for (const withReceipt of [false, true]) {
  test(`M2-12 外部任务${withReceipt ? "已回执" : "未回执"}时强杀，未知结果挂起并拒绝无证据恢复`, { timeout: 20_000 }, async t => {
    const { app, upstream, owner, sessionId } = await fixture(t);
    const { runId } = await submitStreaming(app, upstream, owner, sessionId, "m2-pending-effect");
    const id = crypto.randomUUID();
    const receipt = "fixture-private-external-job";
    const stableKey = externalEffectKey(runId, id);
    await connection(app, async db => {
      const held = createSQLiteQueue(db, { authorize: () => true }).get(runId);
      const repo = createSQLiteRepositories(db, { authorize: () => true, lease: () => held });
      let run = await repo.runs.get({ runId });
      const stepId = db.prepare("SELECT id FROM agent_steps WHERE run_id=?").get(runId).id;
      const time = new Date().toISOString();
      let tool = { schemaVersion: 1, id, runId, stepId, callId: "fixture-call", toolName: "test-external-effect", arguments: {},
        status: "PENDING", version: 0, createdAt: time, updatedAt: time, idempotencyKey: stableKey };
      const commit = async (type, expectedVersion) => {
        const next = { ...run, updatedAt: new Date().toISOString(), version: run.version + 1 };
        run = await repo.runs.commit(next, run.version, eventFor(next, type, { toolCallId: id, status: tool.status }, stepId), undefined,
          { toolCall: { record: tool, expectedVersion } });
      };
      await commit("tool.requested", null);
      tool = { ...tool, status: "RUNNING", version: 1 }; await commit("tool.started", 0);
      if (withReceipt) {
        tool = { ...tool, externalJobId: receipt, version: 2 }; await commit("tool.receipt", 1);
      }
    });
    await app.stop("SIGKILL"); expire(app, runId); await app.start();
    const result = await until(async () => {
      const snapshot = (await app.call(`${root}/${runId}`, "GET", undefined, owner.cookie)).data.run;
      return snapshot?.status === "SUSPENDED" && snapshot;
    }, "未知外部任务未挂起");
    assert.equal(result.waitReason, "external");
    assert.doesNotMatch(JSON.stringify(result), /fixture-private-external-job|effect:/);
    assert.equal((await app.call(`${root}/${runId}/cancel`, "POST", {}, owner.cookie)).status, 409);
    assert.equal(upstream.requestCount, 1);
    await connection(app, async db => {
      const repo = createSQLiteRepositories(db, { authorize: () => true });
      const run = await repo.runs.get({ runId });
      const saved = await repo.checkpoints.get({ runId });
      const tool = JSON.parse(db.prepare("SELECT data FROM agent_tool_calls WHERE id=?").get(id).data);
      assert.deepEqual([tool.status, tool.externalJobId, tool.idempotencyKey], ["UNKNOWN", withReceipt ? receipt : undefined, stableKey]);
      assert.equal(run.suspension.jobId, withReceipt ? receipt : stableKey);
      assert.equal(saved.lastEventSeq, run.lastEventSeq);
      assert.deepEqual(saved.pendingToolCallIds, [id]);
      const command = { type: "resume", expectedVersion: run.version, checkpointVersion: saved.version };
      const now = new Date().toISOString();
      assert.throws(() => transitionRun(run, command, { now, checkpoint: saved }), e => e.code === "resume_not_ready");
      assert.throws(() => transitionRun(run, command, { now, checkpoint: saved,
        evidence: { reason: "external", runId, suspensionId: run.suspension.id, jobId: run.suspension.jobId,
          toolCallId: crypto.randomUUID(), outcome: "completed" } }), e => e.code === "resume_not_ready");
    });
  });
}

test("M2-09 before-model已提交但未调用网关，恢复后单次调用且保留原Run", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t, "before-model");
  const posted = app.call(root, "POST", { sessionId, clientId: "m2-before-model", text: "先保存再调用", skill: "none" }, owner.cookie);
  void posted.catch(() => {});
  const runId = await killed(app);
  assert.equal(upstream.requestCount, 0);
  assert.equal(readRows(app, runId).at(-1).execution.calls, 0);
  expire(app, runId); await app.start();
  const request = await upstream.next();
  request.write("恢复后的输出"); request.done();
  assert.equal((await final(app, runId, owner)).text, "恢复后的输出");
  assert.equal(upstream.requestCount, 1);
  assertAtomic(app, runId);
});

test("M2-08 事务拒绝模型结果Checkpoint时不提交恢复状态，不请求续步", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t);
  app.withDatabase(db => db.exec(`CREATE TRIGGER fail_fixture_checkpoint BEFORE INSERT ON agent_checkpoints
    WHEN json_extract(NEW.data,'$.phase')='after-model' AND json_type(NEW.data,'$.execution.completion') IS NULL
    BEGIN SELECT RAISE(ABORT,'test checkpoint rollback'); END;`));
  const submitted = await app.call(root, "POST", { sessionId, clientId: "m2-atomic-checkpoint", text: "规划展厅", skill: "auto" }, owner.cookie);
  assert.equal(submitted.status, 202);
  (await upstream.next()).tools(["load_skill", { slug: "planning" }]);
  const failed = await final(app, submitted.data.runId, owner);
  assert.equal(failed.status, "FAILED");
  assert.equal(upstream.requestCount, 1);
  const progress = readRows(app, failed.runId);
  assert.ok(progress.every(checkpoint => !checkpoint.execution?.loop.responseRef));
  app.withDatabase(db => {
    const unpaired = db.prepare(`SELECT count(*) n FROM agent_events e LEFT JOIN agent_checkpoints c
      ON c.run_id=e.run_id AND c.last_event_seq=e.seq WHERE e.run_id=? AND e.type='checkpoint.saved' AND c.run_id IS NULL`).get(failed.runId);
    assert.equal(unpaired.n, 0);
  });
});

test("M2-09 Step完成后强杀，公共@AI在原Run恢复建议和正文，无模型重发", { timeout: 20_000 }, async t => {
  const { app, upstream, owner } = await fixture(t, "finalize");
  const room = await createRoom(app, owner);
  const submitted = await app.call(root, "POST", { sessionId: room.split("/").at(-1), clientId: "m2-public-finalize",
    text: "@CoCraft AI 整理出一个纪要" }, owner.cookie);
  assert.equal(submitted.status, 202);
  const request = await upstream.next();
  request.write('建议先整理资料\n@@COCRAFT_ACTION {"kind":"notes","text":"整理会议纪要"}');
  request.done("stop", { prompt_tokens: 9, completion_tokens: 2 });
  const runId = await killed(app);
  const saved = readRows(app, runId).at(-1);
  assert.equal(saved.execution.completion.proposal.kind, "notes");
  expire(app, runId); await app.start();
  const completed = await final(app, runId, owner);
  assert.equal(completed.status, "COMPLETED");
  assert.equal(completed.text, "建议先整理资料");
  await until(async () => {
    const message = (await app.call(room + "/messages", "GET", undefined, owner.cookie)).data.messages.find(m => m.id === submitted.data.aiMessageId);
    if (message?.status !== "done") return;
    assert.deepEqual(message.data.proposal, { kind: "notes", text: "整理会议纪要" });
    return message;
  }, "公共业务行没有完成投影");
  assert.equal(upstream.requestCount, 1);
  assertAtomic(app, runId);
});

test("M2-09 技能目录在重启期间变化，旧恢复点明确失败且不发送后续模型请求", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, file, sessionId } = await fixture(t, "after-tools");
  const submitted = await app.call(root, "POST", { sessionId, clientId: "m2-changed-context", text: "规划实验", skill: "auto" }, owner.cookie);
  assert.equal(submitted.status, 202);
  (await upstream.next()).tools(["load_skill", { slug: "planning" }]);
  const runId = await killed(app);
  await writeFile(file, "---\nname: planning\ndescription: 规划\n---\n" + skillText + "新内容");
  expire(app, runId); await app.start();
  const failed = await final(app, runId, owner);
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.code, "resume_not_ready");
  assert.equal(upstream.requestCount, 1);
});

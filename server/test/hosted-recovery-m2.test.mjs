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
import { bounded, createInvite, createRoom, hosted, register } from "./hosted-helpers.mjs";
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
  const references = point === "second-after-model";
  await writeFile(file, "---\nname: planning\ndescription: 规划\n---\n" + skillText
    + (references ? "\n[参考](references/guide.md)" : ""));
  if (references) {
    await mkdir(join(dirname(file), "references"));
    await writeFile(join(dirname(file), "references/guide.md"), "M3-PRIVATE-SKILL-REFERENCE");
  }
  await app.start();
  const owner = await app.setup();
  const sessionId = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  return { upstream, app, owner, file, sessionId };
}

test("M3-20 分三步加载 Skill 正文与引用文件，强杀后原 Run 从第二批工具继续", { timeout: 20_000 }, async t => {
  const { upstream, app, owner, sessionId } = await fixture(t, "second-after-model");
  const submitted = await app.call(root, "POST", { sessionId, clientId: "m3-reference-recovery", text: "规划展厅", skill: "auto" }, owner.cookie);
  assert.equal(submitted.status, 202);
  const first = await upstream.next();
  assert.ok(first.body.tools.some(tool => tool.function.name === "load_skill"));
  assert.ok(!first.body.tools.some(tool => tool.function.name === "read_skill_reference"));
  assert.doesNotMatch(JSON.stringify(first.body), /M2-PRIVATE-SKILL-TEXT|M3-PRIVATE-SKILL-REFERENCE/);
  first.tools(["load_skill", { slug: "planning" }]);
  const second = await upstream.next();
  assert.deepEqual(second.body.tools.map(tool => tool.function.name), ["read_skill_reference"]);
  assert.match(second.body.messages.find(message => message.role === "tool").content, /M2-PRIVATE-SKILL-TEXT/);
  assert.doesNotMatch(JSON.stringify(second.body), /M3-PRIVATE-SKILL-REFERENCE/);
  second.tools(["read_skill_reference", { slug: "planning", path: "references/guide.md" }],
    ["read_skill_reference", { slug: "planning", path: "../SKILL.md" }]);
  const runId = await killed(app);
  assert.equal(runId, submitted.data.runId);
  const checkpoint = readRows(app, runId).at(-1);
  assert.equal(checkpoint.execution.calls, 2);
  assert.deepEqual(checkpoint.execution.loop.tools.map(tool => [tool.batch ?? 0, tool.status]),
    [[0, "completed"], [1, "pending"], [1, "pending"]]);
  assert.doesNotMatch(JSON.stringify(checkpoint), /M3-PRIVATE-SKILL-REFERENCE|M2-PRIVATE-SKILL-TEXT/);
  expire(app, runId);
  await app.start();
  const third = await upstream.next();
  assert.ok(!third.body.tools?.length);
  const results = third.body.messages.filter(message => message.role === "tool").map(message => JSON.parse(message.content));
  assert.deepEqual(results.slice(1), [{ path: "references/guide.md", text: "M3-PRIVATE-SKILL-REFERENCE" },
    { error: { code: "forbidden", message: "没有执行此操作的权限" } }]);
  assert.ok(results[0].instructions.includes("M2-PRIVATE-SKILL-TEXT"));
  third.write("展厅从三个方向验收。"); third.done();
  assert.equal((await final(app, runId, owner)).status, "COMPLETED");
  assert.equal(upstream.requestCount, 3);
  assertAtomic(app, runId);
});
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
    if (point === "after-model") app.withDatabase(db => {
      // Recreate the M2 personal Agent envelope around the unchanged checkpoint payload.
      db.prepare(`UPDATE agent_runs SET data=json_set(data, '$.agentVersion', 1, '$.definition.version', 1,
        '$.definition.tools', json('[]')) WHERE id=?`).run(runId);
    });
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
    assert.equal(completed.toolCalls.length, 2);
    assert.ok(completed.toolCalls.every(call => call.status === "COMPLETED" && call.result.displayData.title === "已读取创作技能"));
    assert.doesNotMatch(JSON.stringify(completed.toolCalls), /arguments|planning|resultRef|M2-PRIVATE-SKILL-TEXT|\"audit\"/);
    const toolEvents = app.withDatabase(db => db.prepare("SELECT type FROM agent_events WHERE run_id=? AND type LIKE 'tool.%' ORDER BY seq").all(runId));
    assert.deepEqual(toolEvents.map(row => row.type), ["tool.requested", "tool.started", "tool.completed", "tool.requested", "tool.started", "tool.completed"]);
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

test("M3-05 执行进程强杀后收到持久取消，工具未知与步骤和 Run 失败原子结算", { timeout: 20_000 }, async t => {
  const { upstream, app, owner, sessionId } = await fixture(t, "tool-before");
  const submitted = await app.call(root, "POST", { sessionId, clientId: "m3-unknown-skill",
    text: "规划房间", skill: "auto" }, owner.cookie);
  assert.equal(submitted.status, 202);
  (await upstream.next()).tools(["load_skill", { slug: "planning" }]);
  const runId = await killed(app);
  await app.start();
  const cancel = await app.call(`${root}/${runId}/cancel`, "POST", {}, owner.cookie);
  assert.equal(cancel.status, 202);
  assert.equal(cancel.data.run.status, "CANCELLING");
  expire(app, runId);
  const failed = await final(app, runId, owner);
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.code, "cancellation_failed");
  assert.deepEqual(failed.toolCalls.map(call => [call.status, call.result.error.code]), [["UNKNOWN", "cancellation_failed"]]);
  assert.equal(upstream.requestCount, 1);
  const events = app.withDatabase(db => db.prepare("SELECT type FROM agent_events WHERE run_id=? ORDER BY seq DESC LIMIT 4").all(runId));
  assert.deepEqual(events.map(row => row.type), ["run.failed", "tool.unknown", "step.unknown", "attempt.interrupted"]);
  assert.doesNotMatch(JSON.stringify(failed), /M2-PRIVATE-SKILL-TEXT/);
});

test("M3-08 作品工具结果已提交后强杀，按同一固定版本恢复且不重复发布工具事件", { timeout: 20_000 }, async t => {
  const { upstream, app, owner } = await fixture(t, "after-tools");
  const room = await createRoom(app, owner);
  const { data: { chat } } = await app.call(`${room}/workbench`, "POST", {}, owner.cookie);
  const work = await app.call(`${room}/works`, "POST", { clientId: "m3-restore-version", text: "# 恢复资料\n\n固定版本正文标记" }, owner.cookie);
  assert.equal(work.status, 201);
  const posted = await app.call(root, "POST", { sessionId: chat.id, clientId: "m3-restore-read",
    text: `读取作品 ${work.data.id}`, skill: "none" }, owner.cookie);
  assert.equal(posted.status, 202);
  (await upstream.next()).tools(["read_artifact", { versionId: work.data.id }]);
  const runId = await killed(app);
  const snapshot = readRows(app, runId).at(-1);
  assert.deepEqual(snapshot.execution.loop.tools.map(slot => [slot.name, slot.version, slot.status]), [["read_artifact", 1, "completed"]]);
  assert.doesNotMatch(JSON.stringify(snapshot), /固定版本正文标记/);
  expire(app, runId); await app.start();
  const second = await upstream.next();
  assert.match(second.body.messages.find(message => message.role === "tool").content, /固定版本正文标记/);
  second.write("固定作品版本读取完毕。"); second.done();
  assert.equal((await final(app, runId, owner)).status, "COMPLETED");
  assert.equal(upstream.requestCount, 2);
  const events = app.withDatabase(db => db.prepare("SELECT type FROM agent_events WHERE run_id=? AND type LIKE 'tool.%' ORDER BY seq").all(runId));
  assert.deepEqual(events.map(item => item.type), ["tool.requested", "tool.started", "tool.completed"]);
});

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
    assert.equal(result.toolCalls[0].status, "UNKNOWN");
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

test("M3-21～23 私有安装的不可变技能版本跨升级和重启，包与权限按范围隔离", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t, "after-tools");
  const packages = "/api/skill-packages/personal";
  const doc = (slug, body) => `---\nname: ${slug}\ndescription: 技能包验收\n---\n${body}\n`;
  const install = input => app.call(packages, "POST", input, owner.cookie);
  const created = await install({ document: doc("managed-plan", "M3_PINNED_PLAN_FIRST") });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  const item = created.data.package;
  const unsafe = await install({ document: doc("managed-escape", "[无效](../unsafe.md)"), references: { "../unsafe.md": "private" } });
  assert.equal(unsafe.status, 400);
  const archive = await fetch(`${app.address}${packages}`, { method: "POST", headers: {
    Cookie: owner.cookie, Origin: app.address, "Content-Type": "application/zip",
  }, body: Buffer.from([0x50, 0x4b, 3, 4]) });
  assert.ok([400, 415].includes(archive.status));
  const submitted = await app.call(root, "POST", { sessionId, clientId: "m3-pinned-version", text: "规划会议", skill: "auto" }, owner.cookie);
  assert.equal(submitted.status, 202);
  const first = await upstream.next();
  assert.doesNotMatch(JSON.stringify(first.body), /M3_PINNED_PLAN_FIRST/);
  const updated = await app.call(`${packages}/${item.id}`, "PUT", {
    document: doc("managed-plan", "M3_PINNED_PLAN_LATEST"), expectedRevision: item.revision,
  }, owner.cookie);
  assert.equal(updated.status, 200);
  assert.notEqual(updated.data.package.revision, item.revision);
  first.tools(["load_skill", { slug: "managed-plan" }]);
  const runId = await killed(app);
  assert.equal(runId, submitted.data.runId);
  expire(app, runId);
  await app.start();
  const next = await upstream.next();
  assert.match(next.body.messages.find(message => message.role === "tool").content, /M3_PINNED_PLAN_FIRST/);
  assert.doesNotMatch(JSON.stringify(next.body), /M3_PINNED_PLAN_LATEST/);
  next.write("完成旧版本的规划。"); next.done();
  assert.equal((await final(app, runId, owner)).status, "COMPLETED");
  assertAtomic(app, runId);

  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "协作编辑");
  const roomId = room.split("/").at(-1);
  const roomPackages = `/api/skill-packages/room?roomId=${roomId}`;
  const roomInput = { document: doc("room-plan", "供房间使用") };
  assert.equal((await app.call(roomPackages, "POST", roomInput, editor.cookie)).status, 403);
  assert.equal((await app.call(roomPackages, "POST", roomInput, owner.cookie)).status, 201);
  const approved = "/api/skill-packages/approved";
  const approvedInput = { document: doc("approved-plan", "供平台使用") };
  assert.equal((await app.call(approved, "POST", approvedInput, editor.cookie)).status, 403);
  assert.equal((await app.call(approved, "POST", approvedInput, owner.cookie)).status, 201);
  const catalog = async (user, suffix = "") => (await app.call("/api/skills" + suffix, "GET", undefined, user.cookie)).data.skills;
  assert.deepEqual((await catalog(editor, `?roomId=${roomId}`)).map(skill => skill.slug).sort(),
    ["approved-plan", "planning", "room-plan"]);
  assert.equal((await app.call(`${packages}/${item.id}`, "PATCH", { expectedRevision: updated.data.package.revision, enabled: false }, owner.cookie)).status, 200);
  assert.ok(!(await catalog(owner)).some(skill => skill.slug === item.slug));
  assert.equal((await app.call(`${packages}/${item.id}`, "DELETE", { expectedRevision: updated.data.package.revision }, owner.cookie)).status, 204);
});

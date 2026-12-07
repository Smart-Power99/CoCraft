import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { randomUUID } from "node:crypto";
import { harnessVersion, migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { transitionRun, transitionStep, transitionToolCall } from "../src/harness/core/state-machine.mjs";
import { HarnessError, publicError } from "../src/harness/core/errors.mjs";
import { createRun } from "../src/harness/core/run.mjs";
import { openDatabase } from "../src/hosted/db.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createRooms } from "../src/hosted/rooms.mjs";
import { backupDatabase } from "../src/shared/sqlite-backup.mjs";
import { changeTime, connect, eventFor, initialTime, newRun } from "./harness-storage-fixtures.mjs";

const code = expected => error => error instanceof HarnessError && error.code === expected;
async function store(t, filename) {
  const db = connect(filename);
  t.after(() => db.close());
  return { db, ...createSQLiteRepositories(db, { authorize: () => true }) };
}
async function move(repository, run, type, options = {}) {
  const next = transitionRun(run, { type, expectedVersion: run.version, ...options.command }, { now: changeTime, ...options.context });
  const name = { queue: "run.queued", start: "run.started", complete: "run.completed", cancel: run.status === "RUNNING" ? "run.cancelling" : "run.cancelled",
    cancelled: "run.cancelled", suspend: "run.suspended", resume: next.status === "FAILED" ? "run.failed" : "run.resumed", fail: "run.failed" }[type];
  const payload = { status: next.status, ...(next.status === "SUSPENDED" && { suspension: next.suspension }), ...(next.error && { error: next.error }) };
  return repository.runs.commit(next, run.version, eventFor(next, name, payload), options.checkpoint);
}
async function temporary(t) {
  const dir = await mkdtemp(join(tmpdir(), "cocraft-harness-storage-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return join(dir, "harness.sqlite");
}
async function worker(t, initial) {
  const child = fork(new URL("./harness-cas-worker.mjs", import.meta.url), [], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const exit = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
  const next = expected => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { cleanup(); reject(new Error("SQLite 子进程超时")); }, 10_000);
    const listener = message => {
      if (message.type === expected) { cleanup(); resolve(message); }
      else if (message.type === "error") { cleanup(); reject(new Error(message.message)); }
    };
    const closed = () => { cleanup(); reject(new Error("SQLite 子进程提前退出")); };
    const cleanup = () => { clearTimeout(timer); child.off("message", listener); child.off("exit", closed); };
    child.on("message", listener);
    child.once("exit", closed);
  });
  const ready = next("ready");
  child.send({ type: "init", ...initial });
  await ready;
  return { pid: child.pid, async go() { const result = next("result"); child.send({ type: "go" }); return result; } };
}

test("M0-20 Harness迁移独立版本、幂等加表，外键启用，宿主版本不变", t => {
  const db = connect();
  t.after(() => db.close());
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
  assert.deepEqual(db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'agent_%' ORDER BY name")
    .all().map(row => row.name), ["agent_approvals", "agent_checkpoints", "agent_events", "agent_mcp_servers", "agent_run_queue",
    "agent_runs", "agent_skill_packages", "agent_skill_versions", "agent_steps", "agent_tool_calls", "agent_tool_payloads"]);
  const ledger = db.prepare("SELECT * FROM harness_migrations").all();
  assert.equal(migrateHarness(db), harnessVersion);
  assert.deepEqual(db.prepare("SELECT * FROM harness_migrations").all(), ledger);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
});

test("M0-20 迁移失败整批回滚，不覆盖同名未知表，不接受未来版本/关闭外键/嵌套事务", t => {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=OFF;");
  assert.throws(() => migrateHarness(db), /启用外键/);
  db.exec("PRAGMA foreign_keys=ON; CREATE TABLE agent_events(marker TEXT); INSERT INTO agent_events VALUES ('keep');");
  assert.throws(() => migrateHarness(db), /already exists/);
  assert.equal(db.prepare("SELECT marker FROM agent_events").get().marker, "keep");
  assert.equal(db.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name IN ('agent_runs','harness_migrations')").get().n, 0);
  const future = connect();
  t.after(() => future.close());
  future.prepare("INSERT INTO harness_migrations VALUES (?,'future')").run(harnessVersion + 1);
  assert.throws(() => migrateHarness(future), /高于当前/);
  db.exec("BEGIN IMMEDIATE");
  assert.throws(() => migrateHarness(db), /不在现有事务/);
  db.exec("ROLLBACK");
});

test("M0-20 Hosted v10非空备份副本加表保留原消息/成员/私人工作区，原库未迁移", async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-harness-migrate-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const source = openDatabase(directory);
  t.after(() => source.close());
  source.prepare(`INSERT INTO users(id,nickname,nickname_key,password_hash,created_at,updated_at)
    VALUES ('owner','成员','member','test-hash','2026-12-02','2026-12-02')`).run();
  const messages = createMessages(source);
  const rooms = createRooms(source, messages);
  const owner = { id: "owner", nickname: "成员" };
  const room = rooms.create(owner, "保留的房间").room;
  rooms.openWorkbench(room.id, owner);
  const tables = source.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all().map(row => row.name);
  const before = Object.fromEntries(tables.map(name => [name, source.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all()]));
  const target = join(directory, "before-harness.sqlite");
  await backupDatabase(join(directory, "hosted.sqlite"), target);
  const copy = new DatabaseSync(target);
  t.after(() => copy.close());
  copy.exec("PRAGMA foreign_keys=ON;");
  migrateHarness(copy);
  for (const name of tables) assert.deepEqual(copy.prepare(`SELECT * FROM "${name}" ORDER BY rowid`).all(), before[name], name);
  assert.equal(copy.prepare("PRAGMA user_version").get().user_version, 10);
  assert.equal(source.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='agent_runs'").get().n, 0);
  assert.deepEqual(copy.prepare("PRAGMA foreign_key_check").all(), []);
});

test("M0-21 创建Run与初始事件原子提交，同主体会话请求号幂等并保留首次定义", async t => {
  const repository = await store(t);
  const input = newRun();
  const first = await repository.runs.create(input);
  assert.equal(first.duplicate, false);
  assert.equal(first.run.lastEventSeq, 1);
  assert.equal(first.run.version, 0);
  const duplicate = await repository.runs.create(newRun({ actorId: input.actorId, sessionId: input.input.scope.sessionId }));
  assert.equal(duplicate.duplicate, true);
  assert.equal(duplicate.run.id, input.id);
  const queued = await move(repository, first.run, "queue");
  const repeated = await repository.runs.create(input);
  assert.deepEqual(repeated.run, queued);
  await assert.rejects(repository.runs.create(newRun({ actorId: input.actorId, sessionId: input.input.scope.sessionId, text: "不同请求" })), code("conflict"));
  const otherActor = await repository.runs.create(newRun({ sessionId: input.input.scope.sessionId }));
  const otherSession = await repository.runs.create(newRun({ actorId: input.actorId }));
  assert.equal(otherActor.duplicate, false);
  assert.equal(otherSession.duplicate, false);
  assert.equal(repository.db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 3);
  assert.equal((await repository.events.read({ runId: input.id, afterSeq: 0, limit: 500 })).length, 2);
  const child = createRun({ ...input.input, clientRequestId: "valid-child-request" }, input.definition, {
    actorId: input.actorId, trigger: { kind: "subagent" }, parent: queued,
  });
  assert.equal((await repository.runs.create(child)).run.rootRunId, input.id);
});

test("M0-22 独立读连接在事务内只看旧快照，返回时Run/事件均已提交", async t => {
  const filename = await temporary(t);
  const repository = await store(t, filename);
  const { run } = await repository.runs.create(newRun());
  const reader = new DatabaseSync(filename, { readOnly: true });
  t.after(() => reader.close());
  const observed = [];
  repository.db.function("observe_committed", () => {
    observed.push([reader.prepare("SELECT version FROM agent_runs WHERE id=?").get(run.id).version,
      reader.prepare("SELECT count(*) AS n FROM agent_events WHERE run_id=?").get(run.id).n]);
    return 0;
  });
  repository.db.exec("CREATE TRIGGER observe_event AFTER INSERT ON agent_events BEGIN SELECT observe_committed(); END;");
  const queued = await move(repository, run, "queue");
  assert.deepEqual(observed, [[0, 1]]);
  assert.equal(reader.prepare("SELECT version FROM agent_runs WHERE id=?").get(run.id).version, 1);
  assert.equal(reader.prepare("SELECT count(*) AS n FROM agent_events WHERE run_id=?").get(run.id).n, 2);
  assert.equal(queued.lastEventSeq, 2);
});

test("M0-22 事件插入失败回滚Run与seq，checkpoint失败回滚三者，重试无缺口", async t => {
  const repository = await store(t);
  let { run } = await repository.runs.create(newRun());
  repository.db.exec("CREATE TRIGGER reject_event BEFORE INSERT ON agent_events WHEN NEW.type='run.queued' BEGIN SELECT RAISE(ABORT,'fixture-event-failure'); END;");
  await assert.rejects(move(repository, run, "queue"), code("conflict"));
  assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
  assert.equal((await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 })).length, 1);
  repository.db.exec("DROP TRIGGER reject_event;");
  run = await move(repository, run, "queue");
  run = await move(repository, run, "start");
  const suspension = { id: randomUUID(), checkpointVersion: 0, reason: "retry", retryAt: changeTime };
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: run.lastEventSeq,
    phase: "suspended", messages: [run.input.message], pendingToolCallIds: [], createdAt: changeTime };
  repository.db.exec("CREATE TRIGGER reject_checkpoint BEFORE INSERT ON agent_checkpoints BEGIN SELECT RAISE(ABORT,'fixture-checkpoint-failure'); END;");
  const suspend = () => move(repository, run, "suspend", { command: { suspension }, context: { checkpoint }, checkpoint });
  await assert.rejects(suspend(), code("conflict"));
  assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
  assert.equal(await repository.checkpoints.get({ runId: run.id }), null);
  repository.db.exec("DROP TRIGGER reject_checkpoint;");
  await assert.rejects(move(repository, run, "suspend", { command: { suspension }, context: { checkpoint },
    checkpoint: { ...checkpoint, pendingToolCallIds: [randomUUID()] } }), code("invalid_input"));
  assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
  const saved = await suspend();
  assert.equal(saved.status, "SUSPENDED");
  assert.equal((await repository.checkpoints.get({ runId: run.id })).lastEventSeq, saved.lastEventSeq);
  assert.deepEqual((await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 })).map(event => event.seq), [1, 2, 3, 4]);
});

test("M0-23 重开连接读取检查点与有序分页，恢复清除挂起且终态/不可变字段不能覆写", async t => {
  const filename = await temporary(t);
  const first = await store(t, filename);
  let { run } = await first.runs.create(newRun());
  run = await move(first, run, "queue");
  run = await move(first, run, "start");
  const suspension = { id: randomUUID(), checkpointVersion: 1, reason: "retry", retryAt: changeTime };
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 1, lastEventSeq: run.lastEventSeq,
    phase: "suspended", messages: [run.input.message], pendingToolCallIds: [], createdAt: changeTime };
  run = await move(first, run, "suspend", { command: { suspension }, context: { checkpoint }, checkpoint });
  const second = await store(t, filename);
  assert.deepEqual(await second.runs.get({ runId: run.id }), run);
  const durable = await second.checkpoints.get({ runId: run.id, version: 1 });
  assert.ok(durable);
  run = await move(second, run, "resume", { command: { checkpointVersion: 1 }, context: { checkpoint: durable } });
  const invalid = { ...run, version: run.version + 1, actorId: randomUUID() };
  await assert.rejects(second.runs.commit(invalid, run.version, eventFor(invalid, "message.started", { messageId: randomUUID() })), code("invalid_input"));
  run = await move(second, run, "start");
  run = await move(second, run, "complete");
  const late = { ...run, version: run.version + 1 };
  await assert.rejects(second.runs.commit(late, run.version, eventFor(late, "run.completed", { status: "COMPLETED" })), code("invalid_transition"));
  const a = await second.events.read({ runId: run.id, afterSeq: 0, limit: 2 });
  const b = await second.events.read({ runId: run.id, afterSeq: 2, limit: 500 });
  assert.deepEqual([...a, ...b].map(event => event.seq), [1, 2, 3, 4, 5, 6, 7]);
  assert.deepEqual(await second.events.read({ runId: randomUUID(), afterSeq: 0, limit: 10 }), []);
  await assert.rejects(second.events.read({ runId: run.id, afterSeq: -1, limit: 10 }), code("invalid_input"));
  assert.equal(await second.runs.get({ runId: randomUUID() }), null);
});

test("M0-21 步骤/工具状态和事件一并提交，唯一索引/跨Run外键拒绝后完整回滚", async t => {
  const repository = await store(t);
  let { run } = await repository.runs.create(newRun());
  const step = { schemaVersion: 1, id: randomUUID(), runId: run.id, index: 0, version: 0,
    phase: "tool", attempt: 1, status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  async function entity(kind, record, expectedVersion, type, parent = run) {
    const next = { ...parent, version: parent.version + 1, updatedAt: changeTime };
    const event = eventFor(next, type, kind === "step" ? { stepId: record.id } : { toolCallId: record.id, status: record.status });
    if (kind === "step") event.stepId = record.id;
    return repository.runs.commit(next, parent.version, event, undefined, { [kind]: { record, expectedVersion } });
  }
  run = await entity("step", step, null, "step.created");
  const started = transitionStep(step, { type: "start", expectedVersion: 0 }, { now: changeTime });
  run = await entity("step", started, 0, "step.started");
  const tool = { schemaVersion: 1, id: randomUUID(), runId: run.id, stepId: step.id, callId: "call-1", version: 0,
    toolName: "read_artifact", arguments: {}, status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  run = await entity("toolCall", tool, null, "tool.requested");
  const before = structuredClone(run);
  await assert.rejects(entity("toolCall", { ...tool, id: randomUUID() }, null, "tool.requested"), code("conflict"));
  await assert.rejects(entity("step", { ...step, id: randomUUID() }, null, "step.created"), code("conflict"));
  const other = (await repository.runs.create(newRun())).run;
  await assert.rejects(entity("toolCall", { ...tool, id: randomUUID(), runId: other.id }, null, "tool.requested", other), code("conflict"));
  assert.deepEqual(await repository.runs.get({ runId: run.id }), before);
  const runningTool = transitionToolCall(tool, { type: "start", expectedVersion: 0 }, { now: changeTime });
  run = await entity("toolCall", runningTool, 0, "tool.started");
  const done = transitionToolCall(runningTool, { type: "complete", expectedVersion: 1 }, { now: changeTime });
  run = await entity("toolCall", { ...done, resultRef: "artifact-result" }, 1, "tool.completed");
  assert.equal(JSON.parse(repository.db.prepare("SELECT data FROM agent_tool_calls WHERE id=?").get(tool.id).data).resultRef, "artifact-result");
  assert.deepEqual(repository.db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.throws(() => repository.db.prepare("DELETE FROM agent_runs WHERE id=?").run(run.id), /FOREIGN KEY/);
});

test("M0-21/22 拒绝伪造事件归属、seq、快照密钥和跨父运行引用，不记录敏感错误", async t => {
  const repository = await store(t);
  const input = newRun();
  const leaked = structuredClone(input);
  leaked.definition.model.apiKey = "private-storage-key";
  await assert.rejects(repository.runs.create(leaked), error => {
    assert.equal(error.code, "invalid_input");
    assert.doesNotMatch(JSON.stringify(publicError(error)), /private-storage-key/);
    return true;
  });
  const { run } = await repository.runs.create(input);
  const next = transitionRun(run, { type: "queue", expectedVersion: 0 }, { now: changeTime });
  for (const field of ["actorId", "traceId", "runId"]) {
    await assert.rejects(repository.runs.commit(next, 0, { ...eventFor(next, "run.queued", { status: "QUEUED" }), [field]: randomUUID() }), code("invalid_input"));
  }
  await assert.rejects(repository.runs.commit(next, 0, { ...eventFor(next, "run.queued", { status: "QUEUED" }), seq: 99 }), code("conflict"));
  const unchanged = { ...run, version: run.version + 1, updatedAt: changeTime };
  await assert.rejects(repository.runs.commit(unchanged, run.version, { ...eventFor(unchanged, "message.started", { messageId: randomUUID() }),
    stepId: randomUUID() }), code("invalid_input"));
  const child = createRun(input.input, input.definition, { actorId: input.actorId, trigger: { kind: "subagent" }, parent: run });
  child.input.clientRequestId = "child-request";
  child.rootRunId = randomUUID();
  await assert.rejects(repository.runs.create(child), code("invalid_input"));
  assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
  assert.equal(repository.db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 1);
});

test("M0-17 双进程同旧快照同时提交，CAS只有一个成功且只追加一个事件", { timeout: 15_000 }, async t => {
  const filename = await temporary(t);
  const repository = await store(t, filename);
  let { run } = await repository.runs.create(newRun());
  run = await move(repository, run, "queue");
  run = await move(repository, run, "start");
  const workers = await Promise.all(["cancel", "complete"].map(action => worker(t, { filename, action, runId: run.id })));
  assert.notEqual(workers[0].pid, workers[1].pid);
  const results = await Promise.all(workers.map(item => item.go()));
  assert.equal(results.filter(item => item.ok).length, 1);
  assert.deepEqual(results.filter(item => !item.ok).map(item => item.code), ["conflict"]);
  const saved = await repository.runs.get({ runId: run.id });
  assert.equal(saved.version, run.version + 1);
  assert.equal(saved.lastEventSeq, run.lastEventSeq + 1);
  assert.deepEqual((await repository.events.read({ runId: run.id, afterSeq: run.lastEventSeq, limit: 10 })).map(event => event.payload.status), [saved.status]);
});

test("M0-17 双进程取消先提交阻挡迟到完成，完成先提交保留终态", { timeout: 15_000 }, async t => {
  for (const order of [["cancel", "complete"], ["complete", "cancel"]]) {
    const filename = await temporary(t);
    const repository = await store(t, filename);
    let { run } = await repository.runs.create(newRun());
    run = await move(repository, run, "queue");
    run = await move(repository, run, "start");
    const workers = await Promise.all(order.map(action => worker(t, { filename, action, runId: run.id })));
    assert.equal((await workers[0].go()).ok, true);
    assert.deepEqual(await workers[1].go(), { type: "result", ok: false, code: "conflict" });
    const saved = await repository.runs.get({ runId: run.id });
    assert.equal(saved.status, order[0] === "cancel" ? "CANCELLING" : "COMPLETED");
    if (order[0] === "cancel") assert.equal((await move(repository, saved, "cancelled")).status, "CANCELLED");
  }
});

test("M0-21 双进程重复创建只产生一个Run与created事件", { timeout: 15_000 }, async t => {
  const filename = await temporary(t);
  const repository = await store(t, filename);
  const first = newRun();
  const second = newRun({ actorId: first.actorId, sessionId: first.input.scope.sessionId });
  const workers = await Promise.all([first, second].map(run => worker(t, { filename, action: "create", run })));
  const results = await Promise.all(workers.map(item => item.go()));
  assert.ok(results.every(result => result.ok));
  assert.deepEqual(results.map(result => result.value.duplicate).sort(), [false, true]);
  assert.equal(new Set(results.map(result => result.value.run.id)).size, 1);
  assert.equal(repository.db.prepare("SELECT count(*) AS n FROM agent_events").get().n, 1);
});

test("M0-22 SQLite写锁显式报可重试storage_busy，不假成功，释放后同版本可提交", async t => {
  const filename = await temporary(t);
  const repository = await store(t, filename);
  const { run } = await repository.runs.create(newRun());
  const lock = new DatabaseSync(filename);
  t.after(() => lock.close());
  repository.db.exec("PRAGMA busy_timeout=0;");
  lock.exec("BEGIN IMMEDIATE");
  try {
    await assert.rejects(move(repository, run, "queue"), error => error.code === "storage_busy" && error.retryable === true);
    assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
  } finally { lock.exec("ROLLBACK"); }
  assert.equal((await move(repository, run, "queue")).status, "QUEUED");
});

test("M0-17/22 Run终态保持不变，UNKNOWN外部结果可追加一次已核验结算而不重执行", async t => {
  const repository = await store(t);
  let { run } = await repository.runs.create(newRun());
  const step = { schemaVersion: 1, id: randomUUID(), runId: run.id, index: 0, version: 0,
    phase: "tool", attempt: 1, status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  const tool = { schemaVersion: 1, id: randomUUID(), runId: run.id, stepId: step.id, callId: "external-1", version: 0,
    toolName: "external_write", arguments: {}, status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  async function entity(kind, record, expectedVersion, type) {
    const next = { ...run, version: run.version + 1, updatedAt: changeTime };
    const event = eventFor(next, type, kind === "step" ? { stepId: record.id } : { toolCallId: record.id, status: record.status });
    if (kind === "step") event.stepId = record.id;
    run = await repository.runs.commit(next, run.version, event, undefined, { [kind]: { record, expectedVersion } });
  }
  await entity("step", step, null, "step.created");
  await entity("toolCall", tool, null, "tool.requested");
  const running = transitionToolCall(tool, { type: "start", expectedVersion: 0 }, { now: changeTime });
  await entity("toolCall", running, 0, "tool.started");
  const unknown = transitionToolCall(running, { type: "unknown", expectedVersion: 1 }, { now: changeTime });
  await entity("toolCall", unknown, 1, "tool.unknown");
  run = await move(repository, run, "cancel");
  const terminal = structuredClone(run);
  const completed = transitionToolCall(unknown, { type: "resolve", expectedVersion: 2, outcome: "COMPLETED" }, {
    now: changeTime, outcome: { entityId: tool.id, runId: run.id, outcome: "COMPLETED", evidenceId: randomUUID() },
  });
  await entity("toolCall", completed, 2, "tool.completed");
  assert.equal(run.status, "CANCELLED");
  assert.deepEqual(run.error, terminal.error);
  assert.deepEqual(run.input, terminal.input);
  const count = (await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 })).length;
  await assert.rejects(entity("toolCall", completed, 2, "tool.completed"), code("invalid_transition"));
  assert.equal((await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 })).length, count);
});

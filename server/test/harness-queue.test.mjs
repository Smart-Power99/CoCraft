import assert from "node:assert/strict";
import { test } from "node:test";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { createSQLiteQueue } from "../src/harness/persistence/queue.mjs";
import { harnessVersion, migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { connect, newRun, eventFor, changeTime } from "./harness-storage-fixtures.mjs";

const policy = { authorize: () => true };
const key = held => ({ runId: held.runId, owner: held.owner, fencingToken: held.fencingToken });
async function queued(repo, input = newRun()) {
  const { run } = await repo.runs.create(input);
  const next = transitionRun(run, { type: "queue", expectedVersion: run.version }, { now: changeTime });
  return repo.runs.commit(next, run.version, eventFor(next, "run.queued", { status: "QUEUED" }));
}
function fixture(t) {
  const db = connect(); t.after(() => db.close());
  return { db, repo: createSQLiteRepositories(db, policy), queue: createSQLiteQueue(db, policy) };
}

test("M2-03 QUEUED与队列同事务提交，失败回滚Run/事件，优先级与FIFO领取", async t => {
  const { db, repo, queue } = fixture(t);
  db.exec("CREATE TRIGGER reject_queue BEFORE INSERT ON agent_run_queue BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  const input = newRun();
  await assert.rejects(queued(repo, input), e => e.code === "conflict");
  assert.equal((await repo.runs.get({ runId: input.id })).status, "CREATED");
  assert.equal(db.prepare("SELECT count(*) n FROM agent_events").get().n, 1);
  db.exec("DROP TRIGGER reject_queue;");
  const first = await queued(repo, input);
  const second = await queued(repo);
  db.prepare("UPDATE agent_run_queue SET priority=10 WHERE run_id=?").run(second.id);
  assert.equal(queue.claim({ owner: "one" }).runId, second.id);
  assert.equal(queue.claim({ owner: "two" }).runId, first.id);
  assert.equal(queue.claim({ owner: "three" }), null);
});

test("M2-03 续租验证owner/token/有效期，过期QUEUED重领递增attempt及fence，陈旧写入拒绝", async t => {
  const { db, repo, queue } = fixture(t);
  const run = await queued(repo);
  const old = queue.claim({ owner: "first", runId: run.id });
  assert.equal(old.attempt, 1); assert.equal(old.priority, 0); assert.equal(old.queuedAt, changeTime);
  const renewed = queue.renew(key(old), 30_000);
  assert.ok(renewed.leaseUntil >= old.leaseUntil);
  assert.throws(() => queue.renew({ ...key(old), owner: "intruder" }), e => e.code === "conflict");
  assert.throws(() => queue.renew({ ...key(old), fencingToken: 999 }), e => e.code === "conflict");
  db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, run.id);
  assert.throws(() => queue.renew(key(old)), e => e.code === "conflict");
  const next = queue.claim({ owner: "second", runId: run.id });
  assert.equal(next.attempt, 2); assert.equal(next.fencingToken, 2);
  const started = transitionRun(run, { type: "start", expectedVersion: run.version }, { now: changeTime });
  const oldRepo = createSQLiteRepositories(db, { ...policy, lease: () => old });
  await assert.rejects(oldRepo.runs.commit(started, run.version, eventFor(started, "run.started", { status: "RUNNING" })), e => e.code === "conflict");
  const newRepo = createSQLiteRepositories(db, { ...policy, lease: () => next });
  const running = await newRepo.runs.commit(started, run.version, eventFor(started, "run.started", { status: "RUNNING" }));
  const intent = transitionRun(running, { type: "cancel", expectedVersion: running.version }, { now: changeTime });
  const cancelling = await repo.runs.commit(intent, running.version, eventFor(intent, "run.cancelling", { status: "CANCELLING" }));
  db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, run.id);
  assert.equal(queue.claim({ owner: "third", runId: run.id }), null, "在途失约必须交恢复dispatcher，不能直接重跑");
  const ack = transitionRun(cancelling, { type: "cancelled", expectedVersion: cancelling.version }, { now: changeTime });
  await assert.rejects(newRepo.runs.commit(ack, cancelling.version, eventFor(ack, "run.cancelled", { status: "CANCELLED" })), e => e.code === "conflict");
});

test("M2-03 队列权限/格式失败不能领取、续约或泄露快照", async t => {
  const { db, repo, queue } = fixture(t);
  const run = await queued(repo);
  const denied = createSQLiteQueue(db, { authorize: () => false });
  assert.throws(() => denied.get(run.id), e => e.code === "forbidden");
  assert.throws(() => denied.claim({ owner: "denied" }), e => e.code === "forbidden");
  assert.equal(queue.get(run.id).attempt, 0);
  assert.throws(() => queue.claim({ owner: "", leaseMs: 1 }), e => e.code === "invalid_input");
  const held = queue.claim({ owner: "valid" });
  assert.throws(() => denied.renew(key(held)), e => e.code === "forbidden");
});

test("M2-03 v1非空库增量迁移保留既有Run/事件且不自动回填未知任务", async t => {
  const { db, repo } = fixture(t);
  const run = await queued(repo);
  const before = JSON.stringify(db.prepare("SELECT * FROM agent_runs").all());
  db.exec(`DROP TABLE agent_skill_versions; DROP TABLE agent_skill_packages; DROP TABLE agent_mcp_servers;
    DROP TABLE agent_tool_payloads; DROP TABLE agent_approvals; DROP TABLE agent_run_queue; DELETE FROM harness_migrations WHERE version>=2;`);
  assert.equal(migrateHarness(db), harnessVersion);
  assert.equal(JSON.stringify(db.prepare("SELECT * FROM agent_runs").all()), before);
  assert.equal(db.prepare("SELECT count(*) n FROM agent_run_queue").get().n, 0);
  assert.equal(db.prepare("SELECT count(*) n FROM agent_events WHERE run_id=?").get(run.id).n, 2);
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  assert.equal(db.prepare("PRAGMA user_version").get().user_version, 0);
});

test("M2-03 真实双进程同时领取同一SQLite任务只有一个租约，重开连接保留归属", async t => {
  const dir = await mkdtemp(join(tmpdir(), "cocraft-m2-queue-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const filename = join(dir, "queue.sqlite");
  const db = connect(filename);
  const run = await queued(createSQLiteRepositories(db, policy));
  db.close();
  const children = [];
  async function worker() {
    const child = fork(new URL("./harness-queue-worker.mjs", import.meta.url), [], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
    children.push(child);
    const exit = once(child, "exit");
    t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exit; });
    const ready = once(child, "message"); child.send({ type: "init", filename, runId: run.id }); await ready;
    return child;
  }
  await Promise.all([worker(), worker()]);
  const outcomes = children.map(async child => {
    const result = once(child, "message"); child.send({ type: "go" }); return (await result)[0];
  });
  const results = await Promise.all(outcomes);
  assert.ok(results.every(r => !r.error));
  assert.equal(results.filter(r => r.lease).length, 1);
  const reopened = connect(filename); t.after(() => reopened.close());
  const saved = createSQLiteQueue(reopened, policy).get(run.id);
  assert.equal(saved.owner, results.find(r => r.lease).lease.owner);
  assert.equal(saved.attempt, 1); assert.equal(saved.fencingToken, 1);
});

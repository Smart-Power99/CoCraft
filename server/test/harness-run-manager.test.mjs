import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { connect, eventFor, newRun } from "./harness-storage-fixtures.mjs";

function fixture(t) {
  const db = connect();
  t.after(() => db.close());
  const source = newRun();
  const principal = { actorId: source.actorId };
  const command = { input: source.input, definition: source.definition, trigger: source.trigger };
  let allowed = true;
  let definition = structuredClone(source.definition);
  let reads = 0;
  const repos = createSQLiteRepositories(db, { authorize: access => allowed && access.actorId === principal.actorId });
  const dependencies = {
    runs: repos.runs,
    authorize: async (actor, action, scope) => {
      assert.equal(action, "submit");
      assert.equal(scope.sessionId, source.input.scope.sessionId);
      if (!allowed || actor.actorId !== principal.actorId) throw new HarnessError("forbidden");
    },
    readDefinition: async (reference, actor, scope) => {
      assert.deepEqual(reference, { id: source.agentId, version: source.agentVersion });
      assert.deepEqual(actor, principal);
      assert.equal(scope.sessionId, source.input.scope.sessionId);
      reads++;
      return definition;
    },
  };
  return { db, source, principal, command, repos, dependencies,
    manager: createRunManager(dependencies), setAllowed: value => { allowed = value; },
    setDefinition: value => { definition = value; }, get reads() { return reads; },
    count: table => db.prepare(`SELECT count(*) AS n FROM ${table}`).get().n,
  };
}

test("M1-04 submit读取可信配置并固定快照，真实SQLite只写created/queued，不建业务消息或调模型", async t => {
  const f = fixture(t);
  const supplied = structuredClone(f.command);
  supplied.definition.systemPrompt = "客户端伪造的指令";
  const run = await f.manager.submit(supplied, f.principal);
  assert.equal(run.status, "QUEUED");
  assert.equal(run.version, 1);
  assert.equal(run.lastEventSeq, 2);
  assert.equal(run.actorId, f.principal.actorId);
  assert.equal(run.definition.systemPrompt, f.source.definition.systemPrompt);
  assert.notEqual(run.id, f.source.id);
  f.command.input.message.text = "提交后的修改";
  f.command.definition.systemPrompt = "配置对象后的修改";
  assert.deepEqual(await f.repos.runs.get({ runId: run.id }), run);
  const events = await f.repos.events.read({ runId: run.id, afterSeq: 0, limit: 10 });
  assert.deepEqual(events.map(event => event.type), ["run.created", "run.queued"]);
  assert.equal(f.count("agent_runs"), 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM sqlite_schema WHERE name='messages'").get().n, 0);
  assert.equal(f.reads, 1);
});

test("M1-04 同号并发/重放只入队一个Run，配置或输入改变报冲突", async t => {
  const f = fixture(t);
  const [a, b] = await Promise.all([f.manager.submit(f.command, f.principal), f.manager.submit(f.command, f.principal)]);
  assert.equal(a.id, b.id);
  assert.equal(a.status, "QUEUED");
  assert.equal(b.status, "QUEUED");
  assert.equal((await f.manager.submit(f.command, f.principal)).id, a.id);
  const changed = structuredClone(f.command);
  changed.input.message.text = "另一条请求";
  changed.input.message.parts[0].text = changed.input.message.text;
  await assert.rejects(f.manager.submit(changed, f.principal), error => error.code === "conflict");
  f.setDefinition({ ...f.source.definition, systemPrompt: "同版本配置改变" });
  await assert.rejects(f.manager.submit(f.command, f.principal), error => error.code === "conflict");
  assert.equal(f.count("agent_runs"), 1);
  assert.equal(f.count("agent_events"), 2);
});

test("M1-04 缺少可信授权/配置读取器、伪造主体、无效输入或配置版本均不写库", async t => {
  const f = fixture(t);
  assert.throws(() => createRunManager({ runs: f.repos.runs }), error => error.code === "invalid_input");
  await assert.rejects(f.manager.submit(f.command, {}), error => error.code === "invalid_input");
  await assert.rejects(f.manager.submit({ ...f.command, actorId: randomUUID() }, f.principal), error => error.code === "invalid_input");
  await assert.rejects(f.manager.submit(f.command, { actorId: randomUUID() }), error => error.code === "forbidden");
  const falsePolicy = createRunManager({ ...f.dependencies, authorize: async () => false });
  await assert.rejects(falsePolicy.submit(f.command, f.principal), error => error.code === "forbidden");
  f.setDefinition({ ...f.source.definition, version: 2 });
  await assert.rejects(f.manager.submit(f.command, f.principal), error => error.code === "conflict");
  assert.equal(f.count("agent_runs"), 0);
});

test("M1-04 配置读取期间撤权阻止创建，创建后撤权显式失败且不假报入队，恢复授权可重放", async t => {
  const f = fixture(t);
  const before = createRunManager({ ...f.dependencies, readDefinition: async () => {
    f.setAllowed(false); return f.source.definition;
  } });
  await assert.rejects(before.submit(f.command, f.principal), error => error.code === "forbidden");
  assert.equal(f.count("agent_runs"), 0);
  f.setAllowed(true);
  const after = createRunManager({ ...f.dependencies, runs: { ...f.repos.runs, create: async run => {
    const result = await f.repos.runs.create(run);
    f.setAllowed(false);
    return result;
  } } });
  await assert.rejects(after.submit(f.command, f.principal), error => error.code === "forbidden");
  assert.equal(f.db.prepare("SELECT status FROM agent_runs").get().status, "CREATED");
  assert.equal(f.count("agent_events"), 1);
  f.setAllowed(true);
  const recovered = await f.manager.submit(f.command, f.principal);
  assert.equal(recovered.status, "QUEUED");
  assert.equal(f.count("agent_runs"), 1);
  assert.equal(f.count("agent_events"), 2);
});

test("M1-04 queue提交故障明确失败，已创建前缀保留，重建Repository后重放仍使用原Run", async t => {
  const f = fixture(t);
  const broken = createRunManager({ ...f.dependencies, runs: { ...f.repos.runs,
    commit: async () => { throw new HarnessError("storage_busy"); },
  } });
  await assert.rejects(broken.submit(f.command, f.principal), error => error.code === "storage_busy");
  const id = f.db.prepare("SELECT id FROM agent_runs").get().id;
  const recreated = createRunManager({ ...f.dependencies, runs: createSQLiteRepositories(f.db, { authorize: () => true }).runs });
  const queued = await recreated.submit(f.command, f.principal);
  assert.equal(queued.id, id);
  assert.equal(queued.status, "QUEUED");
  assert.equal(f.count("agent_events"), 2);
});

test("M1-04 已运行或终态的同请求重放只返回原状态，不重新入队", async t => {
  const f = fixture(t);
  let run = await f.manager.submit(f.command, f.principal);
  for (const [type, event, status] of [["start", "run.started", "RUNNING"], ["complete", "run.completed", "COMPLETED"]]) {
    const next = transitionRun(run, { type, expectedVersion: run.version }, { now: new Date().toISOString() });
    run = await f.repos.runs.commit(next, run.version, eventFor(next, event, { status }));
    const replay = await f.manager.submit(f.command, f.principal);
    assert.deepEqual(replay, run);
  }
  assert.equal(f.count("agent_runs"), 1);
  assert.equal(f.count("agent_events"), 4);
});

test("M1-04 子Run检查真实父归属，不扩大私人可见性或跨主体引用", async t => {
  const f = fixture(t);
  const parent = await f.manager.submit(f.command, f.principal);
  const childCommand = { ...f.command, input: { ...f.command.input, clientRequestId: "child-request" },
    parentRunId: parent.id, trigger: { kind: "subagent" } };
  const child = await f.manager.submit(childCommand, f.principal);
  assert.equal(child.rootRunId, parent.id);
  assert.equal(child.parentRunId, parent.id);
  const expanded = structuredClone(childCommand);
  expanded.input.clientRequestId = "expanded-request";
  expanded.input.scope = { ...expanded.input.scope, visibility: "room", roomId: randomUUID(), roomContextRevision: 3 };
  await assert.rejects(f.manager.submit(expanded, f.principal), error => error.code === "forbidden");
  await assert.rejects(f.manager.submit({ ...childCommand, parentRunId: randomUUID() }, f.principal), error => error.code === "not_found");
  assert.equal(f.count("agent_runs"), 2);
});

import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { observeRun } from "../src/harness/core/persistence-policy.mjs";
import { createRun } from "../src/harness/core/run.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { publicError } from "../src/harness/core/errors.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { openDatabase, transaction } from "../src/hosted/db.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createRooms } from "../src/hosted/rooms.mjs";
import { changeTime, connect, eventFor, newRun } from "./harness-storage-fixtures.mjs";

test("M0-25 缺省拒绝策略，异步策略不能在同步事务中假授权", async t => {
  const db = connect();
  t.after(() => db.close());
  assert.throws(() => createSQLiteRepositories(db), /授权策略/);
  const denied = createSQLiteRepositories(db, { authorize: () => false });
  await assert.rejects(denied.runs.create(newRun()), error => error.code === "forbidden");
  const asyncPolicy = createSQLiteRepositories(db, { authorize: async () => true });
  await assert.rejects(asyncPolicy.runs.create(newRun()), error => error.code === "invalid_input");
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 0);
});

test("M0-25 绑定真实成员表的策略保护私有数据，离开房间后全部读写撤权", async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-privacy-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const db = openDatabase(directory);
  t.after(() => db.close());
  migrateHarness(db);
  const people = [{ id: randomUUID(), nickname: "甲" }, { id: randomUUID(), nickname: "乙" }];
  for (const person of people) db.prepare("INSERT INTO users(id,nickname,nickname_key,password_hash,created_at,updated_at) VALUES (?,?,?,'fixture-hash',?,?)")
    .run(person.id, person.nickname, person.nickname, changeTime, changeTime);
  const rooms = createRooms(db, createMessages(db));
  const room = rooms.create(people[0], "授权测试").room;
  transaction(db, () => rooms.addMember(room.id, people[1], { id: people[0].id, name: people[0].nickname }, "editor"));
  const policy = principal => access => {
    if (access.scope.visibility === "private") return principal.id === access.actorId;
    try {
      const member = rooms.requireMember(access.scope.roomId, principal.id);
      return ["read", "events", "checkpoint", "observe"].includes(access.action) || (member.role !== "viewer" && access.actorId === principal.id);
    } catch { return false; }
  };
  const owner = createSQLiteRepositories(db, { authorize: policy(people[0]) });
  const other = createSQLiteRepositories(db, { authorize: policy(people[1]) });
  const privateRun = (await owner.runs.create(newRun({ actorId: people[0].id, text: "PRIVATE-OWNER-CONTENT" }))).run;
  await assert.rejects(other.runs.get({ runId: privateRun.id }), error => error.code === "forbidden");
  await assert.rejects(other.events.read({ runId: privateRun.id, afterSeq: 0, limit: 100 }), error => error.code === "forbidden");
  await assert.rejects(other.checkpoints.get({ runId: privateRun.id }), error => error.code === "forbidden");
  await assert.rejects(other.runs.create(newRun({ actorId: people[0].id })), error => error.code === "forbidden");
  const publicInput = newRun({ actorId: people[1].id, sessionId: room.id });
  publicInput.input.scope = { sessionId: room.id, roomId: room.id, visibility: "room", roomContextRevision: 1 };
  const shared = (await other.runs.create(publicInput)).run;
  assert.equal((await owner.runs.get({ runId: shared.id })).id, shared.id);
  assert.equal(observeRun(shared, policy(people[0])).actorId, people[1].id);
  rooms.remove(rooms.requireMember(room.id, people[0].id), people[0], people[1].id);
  for (const method of [() => other.runs.get({ runId: shared.id }), () => other.events.read({ runId: shared.id, afterSeq: 0, limit: 10 }),
    () => other.checkpoints.get({ runId: shared.id })]) await assert.rejects(method(), error => error.code === "forbidden");
  const next = transitionRun(shared, { type: "queue", expectedVersion: shared.version }, { now: changeTime });
  await assert.rejects(other.runs.commit(next, shared.version, eventFor(next, "run.queued", { status: "QUEUED" })), error => error.code === "forbidden");
  assert.equal((await owner.runs.get({ runId: shared.id })).version, shared.version);
});

test("M0-25 内容/工具/检查点拒绝嵌套凭据及已知密钥，失败不增加Run或事件", async t => {
  const db = connect();
  t.after(() => db.close());
  const repository = createSQLiteRepositories(db, { authorize: () => true, secrets: ["fixture-runtime-api-key"] });
  for (const request of [
    newRun({ text: "Bearer fixture-runtime-api-key" }),
    { ...newRun(), input: { ...newRun().input, message: { text: "", parts: [{ type: "data", schemaId: "unsafe", value: { nested: [{ api_key: "private-value" }] } }] } } },
  ]) await assert.rejects(repository.runs.create(request), error => {
    assert.equal(error.code, "sensitive_data");
    assert.doesNotMatch(JSON.stringify(publicError(error)), /fixture-runtime-api-key|private-value/);
    return true;
  });
  const source = newRun({ text: "PRIVATE-PROMPT-SENTINEL" });
  source.definition.systemPrompt = "PRIVATE-SYSTEM-SENTINEL";
  let run = (await repository.runs.create(source)).run;
  const next = { ...run, version: run.version + 1, updatedAt: changeTime };
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: run.lastEventSeq, phase: "before-model",
    messages: [{ text: "", parts: [{ type: "data", schemaId: "unsafe", value: { authorization: "private-value" } }] }], pendingToolCallIds: [], createdAt: changeTime };
  await assert.rejects(repository.runs.commit(next, run.version, eventFor(next, "checkpoint.saved", { version: 0, lastEventSeq: run.lastEventSeq + 1 }), checkpoint), error => error.code === "sensitive_data");
  const record = { schemaVersion: 1, id: randomUUID(), runId: run.id, stepId: randomUUID(), version: 0, callId: "unsafe-tool",
    toolName: "send", arguments: { payload: { accessToken: "private-value" } }, status: "PENDING", createdAt: changeTime, updatedAt: changeTime };
  await assert.rejects(repository.runs.commit(next, run.version, eventFor(next, "tool.requested", { toolCallId: record.id, status: "PENDING" }), undefined,
    { toolCall: { record, expectedVersion: null } }), error => error.code === "sensitive_data");
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 1);
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_events").get().n, 1);
  const usage = { estimated: false, inputTokens: 10, outputTokens: 5, cost: 0.01, currency: "USD" };
  run = await repository.runs.commit({ ...next, usage }, run.version, eventFor(next, "usage.updated", { usage }));
  const observation = observeRun(run, () => true);
  assert.deepEqual(observation.usage, usage);
  assert.doesNotMatch(JSON.stringify(observation), /PRIVATE-PROMPT|PRIVATE-SYSTEM|definition|parts|apiKey/);
  const child = createRun({ ...source.input, clientRequestId: "child-observation" }, source.definition, {
    actorId: source.actorId, trigger: { kind: "subagent" }, parent: run,
  });
  const savedChild = (await repository.runs.create(child)).run;
  assert.equal(observeRun(savedChild, () => true).parentRunId, run.id);
  assert.equal(observeRun(savedChild, () => true).rootRunId, run.id);
  assert.throws(() => observeRun(savedChild, () => false), error => error.code === "forbidden");
});

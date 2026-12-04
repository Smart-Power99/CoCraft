import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { z } from "zod";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { createSQLiteQueue } from "../src/harness/persistence/queue.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { canonicalJson } from "../src/harness/schemas/canonical-json.mjs";
import { createToolExecutor } from "../src/harness/tools/executor.mjs";
import { createToolPolicy } from "../src/harness/tools/policy.mjs";
import { createToolRegistry } from "../src/harness/tools/registry.mjs";
import { changeTime, connect, eventFor, newRun } from "./harness-storage-fixtures.mjs";

test("M3-12 审批绑定真实调用和发起账号，与暂停事件及检查点一起提交", async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-approval-store-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const path = join(directory, "approval.sqlite");
  const db = connect(path);
  t.after(() => db.close());
  let held;
  const policy = { authorize: () => true, lease: () => held };
  const repo = createSQLiteRepositories(db, policy);
  const queue = createSQLiteQueue(db, policy);
  const initial = newRun();
  const tool = { id: "cocraft.fixture_write", version: 1 };
  let { run } = await repo.runs.create({ ...initial, definition: { ...initial.definition, tools: [tool.id] } });
  for (const [command, type] of [["queue", "run.queued"], ["start", "run.started"]]) {
    if (command === "start") held = queue.claim({ owner: "fixture-worker", runId: run.id });
    const next = transitionRun(run, { type: command, expectedVersion: run.version }, { now: changeTime });
    run = await repo.runs.commit(next, run.version, eventFor(next, type, { status: next.status }));
  }
  const stepId = randomUUID(), toolCallId = randomUUID(), approvalId = randomUUID(), versionId = randomUUID();
  const stamps = { createdAt: changeTime, updatedAt: changeTime };
  const step = { schemaVersion: 1, id: stepId, runId: run.id, index: 0, version: 0, phase: "model", attempt: 1, status: "PENDING", ...stamps };
  const args = { versionId, choice: "adopt" };
  const call = { schemaVersion: 1, id: toolCallId, runId: run.id, stepId, version: 0, callId: toolCallId,
    toolName: "fixture_write", arguments: args, definition: tool, status: "PENDING", ...stamps };
  for (const [type, payload, entities] of [
    ["step.created", { stepId }, { step: { record: step, expectedVersion: null } }],
    ["tool.requested", { toolCallId, status: "PENDING" }, { toolCall: { record: call, expectedVersion: null } }],
  ]) {
    const next = { ...run, version: run.version + 1 };
    run = await repo.runs.commit(next, run.version, { ...eventFor(next, type, payload), stepId }, undefined, entities);
  }

  const expiresAt = "2099-01-01T00:00:00.000Z";
  const approval = { id: approvalId, runId: run.id, toolCallId, tool, requestedBy: run.actorId, executorId: run.actorId,
    paramsHash: createHash("sha256").update(JSON.stringify(canonicalJson(args))).digest("hex"),
    resource: { kind: "artifact", id: randomUUID(), versionId, expectedHeadVersionId: randomUUID() },
    status: "pending", decidedBy: null, decidedAt: null, createdAt: changeTime, expiresAt };
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 1, lastEventSeq: run.lastEventSeq, phase: "suspended",
    messages: [], pendingToolCallIds: [toolCallId], createdAt: changeTime };
  const suspension = { id: randomUUID(), checkpointVersion: checkpoint.version, reason: "approval", approvalId, expiresAt };
  const next = transitionRun(run, { type: "suspend", expectedVersion: run.version, suspension }, { now: changeTime, checkpoint });
  const events = [{ ...eventFor(next, "approval.requested", { approvalId, toolCallId }), stepId },
    { ...eventFor(next, "run.suspended", { status: next.status, suspension }), seq: next.lastEventSeq + 2 }];
  const request = record => repo.runs.commit(next, run.version, events, checkpoint, { approval: record });
  const query = { runId: run.id, approvalId };

  await assert.rejects(request({ ...approval, paramsHash: "f".repeat(64) }), { code: "invalid_input" });
  await assert.rejects(request({ ...approval, executorId: randomUUID() }), { code: "invalid_input" });
  db.exec("CREATE TRIGGER fail_approval_checkpoint BEFORE INSERT ON agent_checkpoints BEGIN SELECT RAISE(ABORT,'fixture'); END;");
  await assert.rejects(request(approval), { code: "conflict" });
  assert.equal(await repo.approvals.get(query), null);
  assert.equal((await repo.runs.get({ runId: run.id })).status, "RUNNING");
  assert.equal((await repo.events.read({ runId: run.id, afterSeq: run.lastEventSeq, limit: 10 })).length, 0);
  db.exec("DROP TRIGGER fail_approval_checkpoint");

  const committed = await request(approval);
  assert.equal(committed.status, "SUSPENDED");
  await assert.rejects(request(approval), { code: "conflict" });
  const restarted = connect(path);
  t.after(() => restarted.close());
  const afterRestart = createSQLiteRepositories(restarted, { authorize: () => true });
  assert.deepEqual(await afterRestart.approvals.get(query), approval);
  assert.equal((await afterRestart.checkpoints.get({ runId: run.id })).lastEventSeq, committed.lastEventSeq);
  const denied = createSQLiteRepositories(restarted, { authorize: () => false });
  await assert.rejects(denied.approvals.get(query), { code: "forbidden" });
  assert.deepEqual(restarted.prepare("PRAGMA foreign_key_check").all(), []);

  const decision = { ...query, decision: "approved", actorId: run.actorId, paramsHash: approval.paramsHash, resource: approval.resource };
  await assert.rejects(afterRestart.approvals.decide({ ...decision, actorId: randomUUID() }), { code: "forbidden" });
  await assert.rejects(afterRestart.approvals.decide({ ...decision, paramsHash: "0".repeat(64) }), { code: "conflict" });
  await assert.rejects(afterRestart.approvals.decide({ ...decision, resource: { ...approval.resource, expectedHeadVersionId: randomUUID() } }), { code: "conflict" });
  db.exec(`CREATE TRIGGER fail_resolution BEFORE INSERT ON agent_events WHEN NEW.type='approval.resolved'
    BEGIN SELECT RAISE(ABORT,'fixture'); END;`);
  await assert.rejects(afterRestart.approvals.decide(decision), { code: "conflict" });
  assert.equal((await repo.approvals.get(query)).status, "pending");
  db.exec("DROP TRIGGER fail_resolution");
  const decisions = await Promise.all([afterRestart.approvals.decide(decision), repo.approvals.decide(decision)]);
  assert.deepEqual(decisions.map(result => result.duplicate).sort(), [false, true]);
  assert.ok(decisions.every(result => result.approval.status === "approved" && result.approval.decidedBy === run.actorId));
  await assert.rejects(afterRestart.approvals.decide({ ...decision, decision: "denied" }), { code: "conflict" });
  assert.equal((await repo.runs.get({ runId: run.id })).status, "SUSPENDED");
  assert.equal((await repo.toolCalls.get({ runId: run.id, toolCallId })).status, "PENDING");
  assert.deepEqual((await repo.events.read({ runId: run.id, afterSeq: committed.lastEventSeq, limit: 10 })).map(event => event.type), ["approval.resolved"]);
});

test("M3-13 ToolExecutor 请求审批后 Run 保存原进度、退出执行，下一 Run 可领取唯一并发槽", async t => {
  const db = connect();
  t.after(() => db.close());
  let held;
  const policy = { authorize: () => true, lease: () => held };
  const repo = createSQLiteRepositories(db, policy);
  const queue = createSQLiteQueue(db, policy);
  const name = "fixture_write", toolId = "cocraft.fixture_write", permission = "fixture.write";
  const args = { versionId: randomUUID() };
  const registry = createToolRegistry();
  let writes = 0;
  registry.register({ id: toolId, name, version: 1, description: "测试可审批写入",
    inputSchema: z.strictObject({ versionId: z.uuid() }), outputSchema: z.null(), source: { kind: "builtin", id: "cocraft.fixture" },
    risk: "write", permissions: [permission], timeoutMs: 500, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: false, parallel: false,
  }, () => { writes++; throw new Error("待审批调用不得执行"); });
  const tools = registry.discover({ agentToolIds: new Set([toolId]), permissions: new Set([permission]) });
  const executor = createToolExecutor(tools);
  const decide = createToolPolicy({ tools, checkSubject: () => true, checkResource: () => true, checkBudget: () => true });

  async function enqueue(input) {
    const { run } = await repo.runs.create(input);
    const queued = transitionRun(run, { type: "queue", expectedVersion: run.version }, { now: changeTime });
    return repo.runs.commit(queued, run.version, eventFor(queued, "run.queued", { status: "QUEUED" }));
  }
  const original = newRun();
  const run = await enqueue({ ...original, definition: { ...original.definition, tools: [toolId] } });
  const next = await enqueue(newRun());
  const limits = { global: 1, room: 1, user: 1 };
  held = queue.claim({ owner: "approval-fixture", runId: run.id }, limits);
  assert.equal(queue.claim({ owner: "next", runId: next.id }, limits), null);

  const requestId = randomUUID();
  const execution = createRunExecution({ runs: repo.runs, checkpoints: repo.checkpoints, toolCalls: repo.toolCalls,
    authorize: async () => {}, readBudget: async () => ({ modelCalls: 2, outputTokens: 8192 }),
    execute: async function* (current, controls) {
      const contextVersion = "a".repeat(64);
      const loop = { modelIndex: 0, usage: [], outputChars: 0, tools: [] };
      await controls.boundary("before-model", contextVersion, loop);
      await controls.beforeModel(0);
      yield { type: "text-delta", text: "等待确认这一项写入。" };
      const planned = { ...loop, responseRef: randomUUID(), usage: [{ estimated: false }],
        tools: [{ id: requestId, name, version: 1, args, status: "pending" }] };
      await controls.boundary("after-model", contextVersion, planned);
      await controls.boundary("executing-tools", contextVersion, planned,
        { type: "request", id: requestId, toolName: name, definition: { id: toolId, version: 1 }, args });
      const result = await executor.execute(name, args, { runId: current.id, stepId: controls.stepId, toolCallId: requestId, signal: controls.signal }, {
        decide, persistIntent: async () => assert.fail("审批前不应进入执行意图"), persistResult: async () => assert.fail("审批前无结果"),
      });
      assert.equal(result, "require-approval");
      await controls.pauseForApproval({ toolCallId: requestId, resource: { kind: "artifact", id: randomUUID(), versionId: args.versionId },
        expiresAt: new Date(Date.now() + 60_000).toISOString() });
    },
  });

  const paused = await execution.executeRun({ runId: run.id }, { actorId: run.actorId });
  assert.equal(paused.status, "SUSPENDED");
  assert.equal(writes, 0);
  const checkpoint = await repo.checkpoints.get({ runId: run.id });
  assert.equal(checkpoint.messages[0].text, "等待确认这一项写入。");
  assert.deepEqual(checkpoint.pendingToolCallIds, [requestId]);
  assert.equal((await repo.approvals.get({ runId: run.id, approvalId: paused.suspension.approvalId })).status, "pending");
  assert.equal(queue.claim({ owner: "next", runId: next.id }, limits).runId, next.id);
});

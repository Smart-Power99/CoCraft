import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { transitionRun, transitionStep, transitionToolCall } from "../src/harness/core/state-machine.mjs";
import { createProjection, reduceEvent, replayEvents } from "../src/harness/events/reducer.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { changeTime, connect, eventFor, initialTime, newRun } from "./harness-storage-fixtures.mjs";

const code = expected => error => error.code === expected;
const cases = [
  ["普通正文", "normal", "COMPLETED", "共同建造"],
  ["多段正文", "chunks", "COMPLETED", "一二三"],
  ["Unicode", "unicode", "COMPLETED", "星空🌌与朋友"],
  ["最终快照补尾", "final-tail", "COMPLETED", "正文补尾"],
  ["过滤后清空", "filtered", "COMPLETED", ""],
  ["公开摘要", "summary", "COMPLETED", "成稿"],
  ["文件引用", "file", "COMPLETED", "成稿"],
  ["行内来源", "citation", "COMPLETED", "成稿"],
  ["结构化数据", "data", "COMPLETED", "成稿"],
  ["两条消息", "two", "COMPLETED", "第一版|第二版"],
  ["创建后取消", "cancel-created", "CANCELLED", ""],
  ["排队后取消", "cancel-queued", "CANCELLED", ""],
  ["运行中取消", "cancel-running", "CANCELLED", "部分"],
  ["启动前失败", "fail-created", "FAILED", ""],
  ["部分输出后失败", "fail-partial", "FAILED", "部分"],
  ["取消异常", "cancel-error", "FAILED", "部分"],
  ["延迟恢复", "retry", "COMPLETED", "成稿"],
  ["补充信息恢复", "input", "COMPLETED", "成稿"],
  ["外部任务恢复", "external", "COMPLETED", "成稿"],
  ["外部失败", "external-fail", "FAILED", ""],
  ["预算授权恢复", "budget", "COMPLETED", "成稿"],
  ["预算无授权终止", "budget-fail", "FAILED", ""],
  ["审批通过恢复", "approval", "COMPLETED", "成稿"],
  ["审批拒绝终止", "approval-denied", "FAILED", ""],
];

async function story(kind) {
  const db = connect();
  const source = newRun();
  const repository = createSQLiteRepositories(db, { authorize: access => access.actorId === source.actorId });
  let run = (await repository.runs.create(source)).run;
  async function state(type, command = {}, context = {}, checkpoint) {
    const candidate = transitionRun(run, { type, expectedVersion: run.version, ...command }, { now: changeTime, ...context });
    const name = { queue: "run.queued", start: "run.started", complete: "run.completed", cancel: run.status === "RUNNING" ? "run.cancelling" : "run.cancelled",
      cancelled: "run.cancelled", fail: "run.failed", suspend: "run.suspended", resume: candidate.status === "FAILED" ? "run.failed" : "run.resumed" }[type];
    run = await repository.runs.commit(candidate, run.version, eventFor(candidate, name, { status: candidate.status,
      ...(candidate.error && { error: candidate.error }), ...(candidate.suspension && { suspension: candidate.suspension }) }), checkpoint);
  }
  async function event(type, payload, entities) {
    const candidate = { ...run, version: run.version + 1, updatedAt: changeTime, ...(type === "usage.updated" && { usage: payload.usage }) };
    const frame = eventFor(candidate, type, payload);
    if (type.startsWith("step.")) frame.stepId = payload.stepId;
    run = await repository.runs.commit(candidate, run.version, frame, undefined, entities);
  }
  async function message(text, deltas = [text], extra = []) {
    const messageId = randomUUID();
    await event("message.started", { messageId });
    for (const delta of deltas) if (delta) await event("message.delta", { messageId, field: "text", text: delta });
    if (kind === "summary") await event("message.delta", { messageId, field: "reasoning-summary", text: "公开摘要" });
    await event("message.completed", { messageId, message: { text, parts: [...(text ? [{ type: "text", text }] : []), ...extra] } });
  }
  try {
    if (kind === "cancel-created") await state("cancel");
    else if (kind === "fail-created") await state("fail", { code: "model_error" });
    else {
      await state("queue");
      if (kind === "cancel-queued") await state("cancel");
      else {
        await state("start");
        if (["cancel-running", "fail-partial", "cancel-error"].includes(kind)) {
          const messageId = randomUUID();
          await event("message.started", { messageId });
          await event("message.delta", { messageId, field: "text", text: "部分" });
          if (kind === "fail-partial") await state("fail", { code: "model_error" });
          else { await state("cancel"); await state(kind === "cancel-error" ? "fail" : "cancelled", kind === "cancel-error" ? { code: "cancellation_failed" } : {}); }
        } else {
          if (["retry", "input", "external", "external-fail", "budget", "budget-fail", "approval", "approval-denied"].includes(kind)) {
            const reason = kind.startsWith("external") ? "external" : kind.startsWith("budget") ? "budget" : kind.startsWith("approval") ? "approval" : kind;
            const fields = { retry: { retryAt: changeTime }, input: { requestId: randomUUID() }, external: { jobId: "job-1" },
              budget: { budgetId: randomUUID(), budgetRevision: 1, requiredUnits: 5 }, approval: { approvalId: randomUUID(), expiresAt: "2026-12-03T00:00:00Z" } };
            const suspension = { id: randomUUID(), checkpointVersion: 0, reason, ...fields[reason] };
            const checkpoint = { schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: run.lastEventSeq,
              phase: "suspended", messages: [run.input.message], pendingToolCallIds: [], createdAt: changeTime };
            await state("suspend", { suspension }, { checkpoint }, checkpoint);
            const proof = { runId: run.id, suspensionId: suspension.id, reason,
              ...(reason === "input" && { requestId: suspension.requestId }),
              ...(reason === "external" && { jobId: suspension.jobId, outcome: kind === "external-fail" ? "failed" : "completed" }),
              ...(reason === "budget" && { budgetId: suspension.budgetId, budgetRevision: 2, availableUnits: 5, authorizedBy: run.actorId }),
              ...(reason === "approval" && { approvalId: suspension.approvalId, decision: kind === "approval-denied" ? "denied" : "approved", authorizedBy: run.actorId }) };
            const durable = await repository.checkpoints.get({ runId: run.id });
            await state("resume", { checkpointVersion: 0, ...(reason === "input" && { input: { text: "补充" } }) },
              { checkpoint: durable, ...(!["retry", "budget-fail"].includes(kind) && { evidence: proof }) });
            if (run.status === "QUEUED") await state("start");
          }
          if (run.status === "RUNNING") {
            if (kind === "normal") await message("共同建造");
            else if (kind === "chunks") await message("一二三", ["一", "二", "三"]);
            else if (kind === "unicode") await message("星空🌌与朋友", ["星空", "🌌", "与朋友"]);
            else if (kind === "final-tail") await message("正文补尾", ["正文"]);
            else if (kind === "filtered") await message("", ["需要清除的草稿"]);
            else if (kind === "two") { await message("第一版"); await message("第二版"); }
            else await message("成稿", ["成稿"], kind === "file" ? [{ type: "file", fileId: randomUUID(), mediaType: "text/plain" }]
              : kind === "citation" ? [{ type: "citation", sourceId: "discussion-1", title: "讨论" }]
                : kind === "data" ? [{ type: "data", schemaId: "progress", value: { completed: 2 } }] : []);
            await event("usage.updated", { usage: { estimated: false, inputTokens: 12, outputTokens: 7 } });
            await state("complete");
          }
        }
      }
    }
    return { run, frames: await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 }) };
  } finally { db.close(); }
}

test("M0-24/G0-2 24组真实SQLite序列：顺序、重复、逆序批次回放终态一致且消息不重复", async t => {
  for (const [title, kind, status, text] of cases) {
    await t.test(title, async () => {
      const { run, frames } = await story(kind);
      const seed = createProjection(run);
      const before = structuredClone(seed);
      const ordered = frames.reduce(reduceEvent, seed);
      assert.deepEqual(seed, before);
      assert.equal(ordered.status, status);
      assert.equal(ordered.status, run.status);
      assert.equal(ordered.afterSeq, run.lastEventSeq);
      assert.deepEqual(ordered.usage, run.usage);
      assert.equal(ordered.messages.map(message => message.body.text).join("|"), text);
      assert.equal(new Set(ordered.messages.map(message => message.id)).size, ordered.messages.length);
      assert.deepEqual(replayEvents(createProjection(run), [...frames].reverse()), ordered);
      assert.deepEqual(replayEvents(createProjection(run), frames.flatMap(frame => [structuredClone(frame), frame]).reverse()), ordered);
      assert.strictEqual(replayEvents(ordered, frames), ordered);
      if (["cancel-running", "cancel-error", "fail-partial"].includes(kind)) assert.equal(ordered.messages[0].status, kind === "cancel-running" ? "stopped" : "failed");
      if (kind === "summary") assert.equal(ordered.messages[0].reasoningSummary, "公开摘要");
    });
  }
});

test("M0-24 缺口/在线乱序/冲突重复/跨Run与跨scope显式失败，旧状态不推进", async () => {
  const { run, frames } = await story("normal");
  const seed = createProjection(run);
  const started = reduceEvent(seed, frames[0]);
  assert.throws(() => reduceEvent(seed, frames[1]), code("event_gap"));
  assert.throws(() => replayEvents(seed, [frames[0], ...frames.slice(2)]), code("event_gap"));
  assert.throws(() => reduceEvent(started, { ...frames[0], id: randomUUID() }), code("event_conflict"));
  assert.throws(() => reduceEvent(started, { ...frames[1], id: frames[0].id }), code("event_conflict"));
  assert.throws(() => reduceEvent(started, { ...frames[1], runId: randomUUID() }), code("forbidden"));
  assert.throws(() => reduceEvent(started, { ...frames[1], traceId: randomUUID() }), code("forbidden"));
  assert.throws(() => reduceEvent(started, { ...frames[1], actorId: randomUUID() }), code("forbidden"));
  assert.throws(() => reduceEvent(started, { ...frames[1], scope: { ...frames[1].scope, sessionId: randomUUID() } }), code("forbidden"));
  assert.equal(seed.afterSeq, 0);
  assert.equal(started.afterSeq, 1);
  const finished = replayEvents(seed, frames);
  const delta = frames.find(frame => frame.type === "message.delta");
  assert.throws(() => reduceEvent(finished, { ...delta, payload: { ...delta.payload, text: "篡改" } }), code("event_conflict"));
  assert.strictEqual(reduceEvent(finished, Object.fromEntries(Object.entries(delta).reverse())), finished);
  assert.equal(finished.messages[0].body.text, "共同建造");
});

test("M0-24 实体、审批、Context、作品引用、检查点和终态后核验可从真实存储重放", async t => {
  const db = connect();
  t.after(() => db.close());
  const repository = createSQLiteRepositories(db, { authorize: () => true });
  let run = (await repository.runs.create(newRun())).run;
  async function state(type) {
    const next = transitionRun(run, { type, expectedVersion: run.version }, { now: changeTime });
    const name = { queue: "run.queued", start: "run.started", cancel: "run.cancelling", cancelled: "run.cancelled" }[type];
    run = await repository.runs.commit(next, run.version, eventFor(next, name, { status: next.status }));
  }
  async function emit(type, payload, entities, checkpoint) {
    const next = { ...run, version: run.version + 1, updatedAt: changeTime };
    const frame = eventFor(next, type, payload);
    if (type.startsWith("step.")) frame.stepId = payload.stepId;
    run = await repository.runs.commit(next, run.version, frame, checkpoint, entities);
  }
  await state("queue"); await state("start");
  const step = { schemaVersion: 1, id: randomUUID(), runId: run.id, index: 0, phase: "tool", attempt: 1, version: 0,
    status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  await emit("step.created", { stepId: step.id }, { step: { record: step, expectedVersion: null } });
  const started = transitionStep(step, { type: "start", expectedVersion: 0 }, { now: changeTime });
  await emit("step.started", { stepId: step.id }, { step: { record: started, expectedVersion: 0 } });
  const tool = { schemaVersion: 1, id: randomUUID(), runId: run.id, stepId: step.id, version: 0,
    callId: "call-replay", toolName: "external_write", arguments: {}, status: "PENDING", createdAt: initialTime, updatedAt: changeTime };
  await emit("tool.requested", { toolCallId: tool.id, status: "PENDING" }, { toolCall: { record: tool, expectedVersion: null } });
  const approvalId = randomUUID();
  await emit("approval.requested", { approvalId, toolCallId: tool.id });
  await emit("approval.resolved", { approvalId, toolCallId: tool.id });
  await emit("context.built", { messageCount: 5 });
  await emit("context.compacted", { messageCount: 3 });
  const artifactId = randomUUID();
  await emit("artifact.created", { artifactId, versionId: randomUUID() });
  const versionId = randomUUID();
  await emit("artifact.updated", { artifactId, versionId });
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: run.lastEventSeq, phase: "before-tool",
    messages: [run.input.message], pendingToolCallIds: [tool.id], createdAt: changeTime };
  await emit("checkpoint.saved", { version: 0, lastEventSeq: run.lastEventSeq + 1 }, undefined, checkpoint);
  const running = transitionToolCall(tool, { type: "start", expectedVersion: 0 }, { now: changeTime });
  await emit("tool.started", { toolCallId: tool.id, status: "RUNNING" }, { toolCall: { record: running, expectedVersion: 0 } });
  const unknown = transitionToolCall(running, { type: "unknown", expectedVersion: 1 }, { now: changeTime });
  await emit("tool.unknown", { toolCallId: tool.id, status: "UNKNOWN" }, { toolCall: { record: unknown, expectedVersion: 1 } });
  await state("cancel"); await state("cancelled");
  const completed = transitionToolCall(unknown, { type: "resolve", expectedVersion: 2, outcome: "COMPLETED" }, {
    now: changeTime, outcome: { entityId: tool.id, runId: run.id, outcome: "COMPLETED", evidenceId: randomUUID() },
  });
  await emit("tool.completed", { toolCallId: tool.id, status: "COMPLETED" }, { toolCall: { record: completed, expectedVersion: 2 } });
  const frames = await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 });
  const projection = replayEvents(createProjection(run), frames);
  assert.equal(projection.status, "CANCELLED");
  assert.equal(projection.tools[tool.id], "COMPLETED");
  assert.equal(projection.steps[step.id], "RUNNING");
  assert.equal(projection.approvals[approvalId].status, "resolved");
  assert.equal(projection.artifacts[artifactId], versionId);
  assert.equal(projection.contextMessageCount, 3);
  assert.equal(projection.checkpoint.version, 0);
  assert.equal(projection.afterSeq, run.lastEventSeq);
});

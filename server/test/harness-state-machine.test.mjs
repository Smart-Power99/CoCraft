import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { HarnessError, publicError } from "../src/harness/core/errors.mjs";
import { createRun } from "../src/harness/core/run.mjs";
import { transitionRun, transitionStep, transitionToolCall } from "../src/harness/core/state-machine.mjs";
import { HarnessErrorData, Run, Step, ToolCall } from "../src/harness/schemas/contracts.mjs";
import { HarnessEvent } from "../src/harness/events/contracts.mjs";

const createdAt = "2026-12-02T00:00:00.000Z";
const now = "2026-12-02T00:00:01.000Z";
const later = "2026-12-02T00:00:02.000Z";
const code = expected => error => {
  assert.ok(error instanceof HarnessError);
  assert.equal(error.code, expected);
  return true;
};

function wait(reason = "retry") {
  const base = { id: randomUUID(), checkpointVersion: 1, reason };
  const fields = {
    approval: { approvalId: randomUUID(), expiresAt: later },
    input: { requestId: randomUUID() },
    external: { jobId: "external-job-1" },
    retry: { retryAt: now },
    budget: { budgetId: randomUUID(), budgetRevision: 3, requiredUnits: 10 },
  };
  return { ...base, ...fields[reason] };
}

function runAt(status = "RUNNING") {
  const run = createRun({ clientRequestId: "state-request", scope: { sessionId: randomUUID(), visibility: "private" },
    message: { text: "共同建造" } }, {
    id: "test-chat", version: 1, kind: "chat", systemPrompt: "共创", model: { connectionId: "test", modelId: "test" }, tools: [], skills: [],
  }, { actorId: randomUUID(), trigger: { kind: "chat" } });
  return Run.parse({ ...run, status, createdAt, updatedAt: createdAt, version: 10,
    suspension: status === "SUSPENDED" ? wait() : null,
    error: status === "FAILED" ? { ...new HarnessError("model_error").toJSON(), traceId: run.traceId } : null });
}

function checkpoint(run, suspension = run.suspension) {
  return { schemaVersion: 1, runId: run.id, version: suspension.checkpointVersion, lastEventSeq: run.lastEventSeq,
    phase: "suspended", messages: [run.input.message], pendingToolCallIds: [], createdAt };
}

function move(run, type, fields = {}, context = {}) {
  return transitionRun(run, { type, expectedVersion: run.version, ...fields }, { now, ...context });
}

function proof(run) {
  const suspension = run.suspension;
  const base = { runId: run.id, suspensionId: suspension.id, reason: suspension.reason };
  switch (suspension.reason) {
    case "approval": return { ...base, approvalId: suspension.approvalId, decision: "approved", authorizedBy: randomUUID() };
    case "input": return { ...base, requestId: suspension.requestId };
    case "external": return { ...base, jobId: suspension.jobId, outcome: "completed" };
    case "budget": return { ...base, budgetId: suspension.budgetId, budgetRevision: 4, availableUnits: 10, authorizedBy: randomUUID() };
  }
}

test("M0-15/19 Run 全状态×命令矩阵：合法转换、终态封闭、输入不可变且结果确定", async t => {
  const expected = {
    CREATED: { queue: "QUEUED", fail: "FAILED", cancel: "CANCELLED" },
    QUEUED: { start: "RUNNING", fail: "FAILED", cancel: "CANCELLED" },
    RUNNING: { suspend: "SUSPENDED", cancel: "CANCELLING", complete: "COMPLETED", fail: "FAILED" },
    SUSPENDED: { resume: "QUEUED", fail: "FAILED", cancel: "CANCELLED" },
    CANCELLING: { cancelled: "CANCELLED", fail: "FAILED" },
    COMPLETED: {}, FAILED: {}, CANCELLED: {},
  };
  for (const status of Object.keys(expected)) {
    for (const type of ["queue", "start", "complete", "cancel", "cancelled", "fail", "suspend", "resume"]) {
      await t.test(`${status} + ${type}`, () => {
        const run = runAt(status);
        const suspension = wait();
        const command = { type, expectedVersion: run.version,
          ...(type === "fail" && { code: status === "CANCELLING" ? "cancellation_failed" : "model_error" }),
          ...(type === "suspend" && { suspension }), ...(type === "resume" && { checkpointVersion: 1 }) };
        const context = { now, checkpoint: checkpoint(run, status === "SUSPENDED" ? run.suspension : suspension) };
        const before = structuredClone(run);
        if (!expected[status][type]) {
          assert.throws(() => transitionRun(run, command, context), code("invalid_transition"));
        } else {
          const next = transitionRun(run, command, context);
          assert.equal(next.status, expected[status][type]);
          assert.equal(next.version, run.version + 1);
          assert.equal(next.lastEventSeq, run.lastEventSeq, "状态机不私自分配持久事件seq");
          assert.deepEqual(next.input, run.input);
          assert.equal(next.actorId, run.actorId);
          assert.equal(next.rootRunId, run.rootRunId);
          assert.deepEqual(next.definition, run.definition);
          assert.deepEqual(transitionRun(run, command, context), next);
        }
        assert.deepEqual(run, before);
      });
    }
  }
});

test("M0-17 两种取消/完成交错：最新版本检查阻止迟到结果，终态不重复写入", () => {
  for (const order of [["cancel", "complete"], ["complete", "cancel"]]) {
    const base = runAt();
    let current = base;
    const commit = type => { current = transitionRun(current, { type, expectedVersion: base.version }, { now }); };
    commit(order[0]);
    const accepted = structuredClone(current);
    assert.throws(() => commit(order[1]), code("conflict"));
    assert.deepEqual(current, accepted);
    if (order[0] === "cancel") {
      assert.equal(current.status, "CANCELLING");
      assert.throws(() => move(current, "complete"), code("invalid_transition"));
      assert.throws(() => move(current, "fail", { code: "model_error" }), code("invalid_transition"));
      const failed = move(current, "fail", { code: "cancellation_failed" });
      assert.equal(failed.error.code, "cancellation_failed");
      current = move(current, "cancelled");
      assert.equal(current.status, "CANCELLED");
    } else {
      assert.equal(current.status, "COMPLETED");
      assert.throws(() => move(current, "cancel"), code("invalid_transition"));
    }
    for (const type of ["complete", "cancelled", "fail"]) {
      assert.throws(() => move(current, type, type === "fail" ? { code: "internal_error" } : {}), code("invalid_transition"));
    }
  }
});

test("M0-16 五类挂起都需要匹配checkpoint，满足各自条件才排队，取消清除等待", async t => {
  for (const reason of ["approval", "input", "external", "retry", "budget"]) {
    await t.test(reason, () => {
      const source = runAt();
      const suspension = wait(reason);
      const cp = checkpoint(source, suspension);
      const suspended = move(source, "suspend", { suspension }, { checkpoint: cp });
      assert.equal(suspended.status, "SUSPENDED");
      const resumed = move(suspended, "resume", { checkpointVersion: 1,
        ...(reason === "input" && { input: { text: "补充展品介绍" } }) }, { checkpoint: cp,
        ...(reason !== "retry" && { evidence: proof(suspended) }) });
      assert.equal(resumed.status, "QUEUED");
      assert.equal(resumed.suspension, null);
      assert.equal(resumed.error, null);
      assert.deepEqual(resumed.input, source.input, "补充信息不能重写原始请求");
      const cancelled = move(suspended, "cancel");
      assert.equal(cancelled.status, "CANCELLED");
      assert.equal(cancelled.suspension, null);
    });
  }
});

test("M0-16/19 审批记录绑定Run和本次等待，过期或拒绝明确失败，不能延长旧审批", () => {
  const run = Run.parse({ ...runAt("SUSPENDED"), suspension: wait("approval") });
  const context = { checkpoint: checkpoint(run), evidence: proof(run) };
  const initial = runAt();
  const expiredWait = { ...wait("approval"), expiresAt: now };
  assert.throws(() => move(initial, "suspend", { suspension: expiredWait }, { checkpoint: checkpoint(initial, expiredWait) }), code("invalid_input"));
  assert.equal(initial.status, "RUNNING");
  for (const field of ["runId", "suspensionId", "approvalId"]) {
    assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, {
      ...context, evidence: { ...context.evidence, [field]: randomUUID() },
    }), code("resume_not_ready"));
  }
  assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, { checkpoint: context.checkpoint }), code("resume_not_ready"));
  const denied = move(run, "resume", { checkpointVersion: 1 }, {
    ...context, evidence: { ...context.evidence, decision: "denied" },
  });
  assert.equal(denied.status, "FAILED");
  assert.equal(denied.error.code, "approval_denied");
  const expired = move(run, "resume", { checkpointVersion: 1 }, { ...context, now: later });
  assert.equal(expired.status, "FAILED");
  assert.equal(expired.error.code, "approval_expired");
  assert.equal(expired.suspension, null);
  assert.throws(() => move(expired, "resume", { checkpointVersion: 1 }, { ...context, now: later }), code("invalid_transition"));
  assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, {
    ...context, evidence: { ...context.evidence, expiresAt: "2099-01-01T00:00:00Z" },
  }), code("invalid_input"));
});

test("M0-16 预算恢复必须有本次授权的新revision及足额单位，否则终止且不继续执行", () => {
  const run = Run.parse({ ...runAt("SUSPENDED"), suspension: wait("budget") });
  const cp = checkpoint(run);
  for (const evidence of [undefined, { ...proof(run), budgetRevision: 3 }, { ...proof(run), availableUnits: 9.99 }]) {
    const next = move(run, "resume", { checkpointVersion: 1 }, { checkpoint: cp, ...(evidence && { evidence }) });
    assert.equal(next.status, "FAILED");
    assert.equal(next.error.code, "budget_exceeded");
    assert.equal(next.version, run.version + 1);
    assert.equal(next.suspension, null);
  }
  assert.throws(() => move(run, "resume", { checkpointVersion: 1, increaseBudget: true }, { checkpoint: cp }), code("invalid_input"));
  const unsigned = proof(run);
  delete unsigned.authorizedBy;
  assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, { checkpoint: cp, evidence: unsigned }), code("invalid_input"));
  assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, {
    checkpoint: cp, evidence: { ...proof(run), budgetId: randomUUID() },
  }), code("resume_not_ready"));
});

test("M0-16 输入/外部/延迟恢复不能提前或忽略失败；补充消息拒绝伪造审批", () => {
  const inputRun = Run.parse({ ...runAt("SUSPENDED"), suspension: wait("input") });
  const inputContext = { checkpoint: checkpoint(inputRun), evidence: proof(inputRun) };
  assert.throws(() => move(inputRun, "resume", { checkpointVersion: 1 }, inputContext), code("resume_not_ready"));
  assert.throws(() => move(inputRun, "resume", { checkpointVersion: 1, input: { text: "补充" } }, {
    ...inputContext, evidence: { ...inputContext.evidence, requestId: randomUUID() },
  }), code("resume_not_ready"));
  for (const message of [{ text: "   " }, { text: "", parts: [{ type: "approval", approvalId: randomUUID(), status: "approved" }] }]) {
    assert.throws(() => move(inputRun, "resume", { checkpointVersion: 1, input: message }, inputContext), code("invalid_input"));
  }
  const external = Run.parse({ ...runAt("SUSPENDED"), suspension: wait("external") });
  const failed = move(external, "resume", { checkpointVersion: 1 }, {
    checkpoint: checkpoint(external), evidence: { ...proof(external), outcome: "failed" },
  });
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.code, "external_failed");
  const retry = runAt("SUSPENDED");
  retry.suspension.retryAt = later;
  assert.throws(() => move(retry, "resume", { checkpointVersion: 1 }, { checkpoint: checkpoint(retry) }), code("resume_not_ready"));
  assert.equal(move(retry, "resume", { checkpointVersion: 1 }, { checkpoint: checkpoint(retry), now: later }).status, "QUEUED");
});

test("M0-17 checkpoint/版本/时钟与挂起不变量：错误不改变输入，不开放recover捷径", () => {
  const run = runAt("SUSPENDED");
  const cp = checkpoint(run);
  for (const broken of [undefined, { ...cp, runId: randomUUID() }, { ...cp, version: 2 }, { ...cp, phase: "after-model" },
    { ...cp, lastEventSeq: run.lastEventSeq + 1 }, { ...cp, createdAt: later }]) {
    assert.throws(() => move(run, "resume", { checkpointVersion: 1 }, { checkpoint: broken }), code("resume_not_ready"));
  }
  assert.throws(() => move(run, "resume", { checkpointVersion: 2 }, { checkpoint: cp }), code("conflict"));
  assert.throws(() => move(run, "cancel", { expectedVersion: 9 }), code("conflict"));
  assert.throws(() => move(run, "cancel", { expectedVersion: "10" }), code("invalid_input"));
  assert.throws(() => move(run, "cancel", {}, { now: "2026-12-01T23:59:59Z" }), code("invalid_input"));
  assert.throws(() => move(runAt(), "recover"), code("invalid_input"));
  assert.equal(Run.safeParse({ ...run, suspension: null }).success, false);
  assert.equal(Run.safeParse({ ...runAt(), suspension: wait() }).success, false);
  assert.equal(Run.safeParse({ ...runAt(), status: "FAILED" }).success, false);
  assert.throws(() => move({ ...run, traceId: "invalid-private-trace" }, "cancel"), code("invalid_input"));
  assert.equal(run.status, "SUSPENDED");
});

test("M0-18 Step和ToolCall独立生命周期矩阵，UNKNOWN只允许显式核验结算", async t => {
  const expected = {
    PENDING: { start: "RUNNING", deny: "DENIED", cancel: "CANCELLED" },
    RUNNING: { complete: "COMPLETED", fail: "FAILED", cancelled: "CANCELLED", unknown: "UNKNOWN" },
    UNKNOWN: { resolve: "COMPLETED" }, COMPLETED: {}, FAILED: {}, DENIED: {}, CANCELLED: {},
  };
  for (const [kind, schema, transition] of [["Step", Step, transitionStep], ["ToolCall", ToolCall, transitionToolCall]]) {
    for (const status of Object.keys(expected)) {
      for (const type of ["start", "complete", "fail", "deny", "cancel", "cancelled", "unknown", "resolve"]) {
        await t.test(`${kind}: ${status} + ${type}`, () => {
          const base = { schemaVersion: 1, id: randomUUID(), runId: randomUUID(), status, version: 2, createdAt, updatedAt: createdAt };
          const entity = schema.parse(kind === "Step" ? { ...base, index: 0, phase: "tool", attempt: 1 }
            : { ...base, stepId: randomUUID(), callId: "call-1", toolName: "read_artifact", arguments: {} });
          const command = { type, expectedVersion: 2, ...(type === "resolve" && { outcome: "COMPLETED" }) };
          const context = { now,
            ...(type === "cancelled" && { cancellation: { entityId: entity.id, runId: entity.runId, confirmationId: randomUUID() } }),
            ...(type === "resolve" && { outcome: { entityId: entity.id, runId: entity.runId, outcome: "COMPLETED", evidenceId: randomUUID() } }) };
          const before = structuredClone(entity);
          if (!expected[status][type]) assert.throws(() => transition(entity, command, context), code("invalid_transition"));
          else {
            const next = transition(entity, command, context);
            assert.equal(next.status, expected[status][type]);
            assert.equal(next.version, 3);
            assert.equal(next.runId, entity.runId);
            assert.deepEqual(transition(entity, command, context), next);
          }
          assert.deepEqual(entity, before);
        });
      }
    }
  }
});

test("M0-18 未知外部结果不盲重试，不把取消请求当取消确认，核验不可跨Run/工具", () => {
  const tool = ToolCall.parse({ schemaVersion: 1, id: randomUUID(), runId: randomUUID(), stepId: randomUUID(), version: 0,
    callId: "remote-write-1", toolName: "external_write", arguments: {}, status: "RUNNING", createdAt, updatedAt: createdAt });
  assert.throws(() => transitionToolCall(tool, { type: "cancelled", expectedVersion: 0 }, { now }), code("resume_not_ready"));
  assert.throws(() => transitionToolCall(tool, { type: "cancel", expectedVersion: 0 }, { now }), code("invalid_transition"));
  const unknown = transitionToolCall(tool, { type: "unknown", expectedVersion: 0 }, { now });
  assert.throws(() => transitionToolCall(unknown, { type: "start", expectedVersion: 1 }, { now }), code("invalid_transition"));
  const command = { type: "resolve", expectedVersion: 1, outcome: "FAILED" };
  const outcome = { entityId: tool.id, runId: tool.runId, outcome: "FAILED", evidenceId: randomUUID() };
  assert.throws(() => transitionToolCall(unknown, command, { now }), code("resume_not_ready"));
  for (const field of ["entityId", "runId"]) {
    assert.throws(() => transitionToolCall(unknown, command, { now, outcome: { ...outcome, [field]: randomUUID() } }), code("resume_not_ready"));
  }
  const resolved = transitionToolCall(unknown, command, { now, outcome });
  assert.equal(resolved.status, "FAILED");
  assert.throws(() => transitionToolCall(resolved, command, { now, outcome }), code("conflict"));
  assert.equal(tool.status, "RUNNING");
});

test("M0-16/18 挂起/失败/步骤状态事件保留原因和错误归属；安全错误不暴露内部诊断", () => {
  const source = runAt();
  const suspension = wait("budget");
  const suspended = move(source, "suspend", { suspension }, { checkpoint: checkpoint(source, suspension) });
  const envelope = { schemaVersion: 1, id: randomUUID(), runId: source.id, actorId: source.actorId,
    scope: source.input.scope, seq: 1, timestamp: now, traceId: source.traceId };
  assert.equal(HarnessEvent.safeParse({ ...envelope, type: "run.suspended", payload: { status: "SUSPENDED", suspension } }).success, true);
  assert.equal(HarnessEvent.safeParse({ ...envelope, type: "run.suspended", payload: { status: "SUSPENDED" } }).success, false);
  const failed = move(suspended, "resume", { checkpointVersion: 1 }, { checkpoint: checkpoint(suspended) });
  assert.equal(HarnessEvent.safeParse({ ...envelope, type: "run.failed", payload: { status: "FAILED", error: failed.error } }).success, true);
  assert.equal(HarnessEvent.safeParse({ ...envelope, type: "run.failed", payload: { status: "FAILED", error: { ...failed.error, traceId: randomUUID() } } }).success, false);
  const stepId = randomUUID();
  for (const type of ["step.denied", "step.cancelled", "step.unknown"]) {
    assert.equal(HarnessEvent.safeParse({ ...envelope, stepId, type, payload: { stepId } }).success, true);
  }
  const error = new HarnessError("invalid_transition", { traceId: source.traceId, cause: new Error("private-upstream-key") });
  assert.doesNotMatch(JSON.stringify(publicError(error)), /private-upstream-key|traceId|cause/);
  assert.equal(HarnessErrorData.safeParse(failed.error).success, true);
});

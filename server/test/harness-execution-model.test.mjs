import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { inspect } from "node:util";
import { test } from "node:test";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { executeSkillLoop, executeStep } from "../src/harness/models/ai-sdk-adapter.mjs";
import { HarnessError, publicError } from "../src/harness/core/errors.mjs";
import { LOAD_SKILL_ID, LOAD_SKILL_PERMISSION } from "../src/harness/skills/options.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { connect, newRun } from "./harness-storage-fixtures.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { bounded } from "./hosted-helpers.mjs";

async function fixture(t, limits = {}, grant = { modelCalls: 2, outputTokens: 8192 }, authorize = async () => {}) {
  const upstream = await fakeUpstream(t);
  const db = connect(); t.after(() => db.close());
  const source = newRun(); const principal = { actorId: source.actorId };
  const connection = { baseURL: upstream.env.COCRAFT_DEFAULT_GATEWAY_URL + "/v1",
    apiKey: upstream.env.COCRAFT_DEFAULT_GATEWAY_KEY, api: "openai-compatible" };
  const repos = createSQLiteRepositories(db, { authorize: access => access.actorId === principal.actorId, secrets: [connection.apiKey] });
  const manager = createRunManager({ runs: repos.runs, authorize: async () => {}, readDefinition: async () => source.definition });
  const run = await manager.submit({ input: source.input, definition: source.definition, trigger: source.trigger }, principal);
  const skills = new Map([["planning", { slug: "planning", name: "规划", description: "规划展厅", body: "遵守共创要求".padEnd(6001, "计") }]]);
  let outputReady;
  let completedLoop;
  const output = new Promise(resolve => { outputReady = resolve; });
  const service = createRunExecution({ runs: repos.runs, checkpoints: repos.checkpoints, toolCalls: repos.toolCalls, authorize: async () => {},
    readCompletion: () => ({ loop: completedLoop }),
    limits, readBudget: async () => grant,
    execute: async function* (value, controls) {
      const request = { runId: value.id, stepId: controls.stepId, model: value.definition.model,
        messages: [{ role: "user", parts: [{ type: "text", text: value.input.message.text }] }] };
      for await (const chunk of executeSkillLoop(request, { connection, signal: controls.signal, beforeModel: controls.beforeModel,
        timeoutMs: controls.limits.runTimeoutMs, modelTimeoutMs: controls.limits.modelTimeoutMs,
        maxSteps: controls.limits.maxSteps, maxOutputChars: controls.limits.maxOutputChars }, { skills, authorize,
        agentToolIds: new Set([LOAD_SKILL_ID]), toolPermissions: new Set([LOAD_SKILL_PERMISSION]),
        beforeTool: controls.beforeTool,
        boundary: (phase, loop, update) => controls.boundary(phase, "f".repeat(64), loop, update),
        onComplete: loop => { completedLoop = loop; },
      })) {
        yield chunk;
        if (chunk.type === "text-delta") outputReady();
      }
    },
  });
  return { upstream, db, repos, principal, run, service, connection, output, skills,
    start: () => { const task = service.executeRun({ runId: run.id }, principal); void task.catch(() => {}); return task; },
  };
}

test("M2-06 CoCraft等待模型完成后逐个授权执行工具，再开启唯一后续模型调用", { timeout: 15_000 }, async t => {
  const observed = [];
  const firstTool = Promise.withResolvers();
  const allowTool = Promise.withResolvers();
  const f = await fixture(t, {}, undefined, async action => {
    observed.push(action);
    if (action === "skill" && observed.length === 2) {
      firstTool.resolve();
      await allowTool.promise;
    }
  });
  const task = f.start();
  const first = await f.upstream.next();
  first.tools(["load_skill", { slug: "planning" }], ["load_skill", { slug: "planning" }]);
  await bounded(firstTool.promise, "首个工具没有进入CoCraft授权边界");
  assert.deepEqual(observed, ["model", "skill"]);
  assert.equal(f.upstream.requestCount, 1);
  allowTool.resolve();
  const next = await f.upstream.next();
  assert.deepEqual(observed, ["model", "skill", "skill", "model"]);
  const checkpoints = f.db.prepare(`SELECT c.data FROM agent_checkpoints c JOIN agent_events e
    ON c.run_id=e.run_id AND c.last_event_seq=e.seq WHERE c.run_id=? AND e.type IN ('tool.started','tool.completed') ORDER BY c.version`)
    .all(f.run.id).map(row => JSON.parse(row.data));
  assert.deepEqual(checkpoints.map(row => row.execution.loop.tools.map(tool => tool.status)), [
    ["executing", "pending"], ["completed", "pending"], ["completed", "executing"], ["completed", "completed"],
  ]);
  assert.match(checkpoints.at(-1).execution.loop.tools[0].resultRef, /^[0-9a-f]{64}$/);
  assert.doesNotMatch(JSON.stringify(checkpoints), /遵守共创要求/);
  assert.equal(next.body.messages.filter(m => m.role === "tool").length, 2);
  assert.ok(!next.body.tools?.length);
  next.write("经两项工具结果生成"); next.done();
  assert.equal((await task).status, "COMPLETED");
  assert.equal(f.upstream.requestCount, 2);
  assert.doesNotMatch(JSON.stringify(f.db.prepare("SELECT data FROM agent_events").all()), /遵守共创要求|planning|load_skill/);
  const events = f.db.prepare("SELECT type FROM agent_events WHERE run_id=? AND type LIKE 'tool.%' ORDER BY seq").all(f.run.id);
  assert.deepEqual(events.map(row => row.type), ["tool.requested", "tool.started", "tool.completed", "tool.requested", "tool.started", "tool.completed"]);
  const calls = f.db.prepare("SELECT data FROM agent_tool_calls WHERE run_id=? ORDER BY created_at,id").all(f.run.id).map(row => JSON.parse(row.data));
  assert.equal(calls.length, 2);
  assert.ok(calls.every(call => call.status === "COMPLETED" && call.result.view.displayData.title === "已读取创作技能"));
  assert.doesNotMatch(JSON.stringify(calls), /遵守共创要求|modelContent/);
});

test("M2-06 读技能撤权后中止模型循环并持久失败", { timeout: 15_000 }, async t => {
  const f = await fixture(t, {}, undefined, async action => {
    if (action === "skill") throw new HarnessError("forbidden");
  });
  const task = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  assert.equal((await task).error.code, "forbidden");
  assert.equal(f.upstream.requestCount, 1);
  const events = f.db.prepare("SELECT type FROM agent_events WHERE run_id=? AND type LIKE 'tool.%' ORDER BY seq").all(f.run.id);
  assert.deepEqual(events.map(row => row.type), ["tool.requested", "tool.denied"]);
});

test("M3-06 不同授权只读资源可并行，结果按模型原调用顺序回填", { timeout: 15_000 }, async t => {
  const wait = Promise.withResolvers();
  t.after(() => wait.resolve());
  const readSecond = Promise.withResolvers();
  const f = await fixture(t, {}, undefined, async (action, { slug }) => {
    if (action === "skill" && slug === "planning") await wait.promise;
    if (action === "skill" && slug === "review") readSecond.resolve();
  });
  f.skills.set("review", { slug: "review", name: "复核", description: "核对展厅设计", body: "检查展厅材料。" });
  const task = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }], ["load_skill", { slug: "review" }]);
  await bounded(readSecond.promise, "第二项独立读取未进入授权");
  assert.equal(f.upstream.requestCount, 1);
  const calls = f.db.prepare("SELECT data FROM agent_tool_calls WHERE run_id=?").all(f.run.id).map(row => JSON.parse(row.data));
  assert.equal(calls.find(call => call.arguments.slug === "planning").status, "PENDING");
  assert.equal(calls.length, 2);
  wait.resolve();
  const second = await f.upstream.next();
  const messages = second.body.messages.filter(message => message.role === "tool");
  assert.match(messages[0].content, /遵守共创要求/);
  assert.match(messages[1].content, /检查展厅材料/);
  second.write("已读取两份资料"); second.done();
  assert.equal((await task).status, "COMPLETED");
});

test("M3-05 等待工具授权时取消，持久工具取消且未进入执行或续步", { timeout: 15_000 }, async t => {
  const asking = Promise.withResolvers();
  const waiting = Promise.withResolvers();
  t.after(() => waiting.resolve());
  const f = await fixture(t, {}, undefined, async action => {
    if (action === "skill") { asking.resolve(); await waiting.promise; }
  });
  const task = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  await bounded(asking.promise, "未进入工具授权");
  const current = await f.repos.runs.get({ runId: f.run.id });
  assert.equal((await f.service.cancel({ runId: f.run.id, expectedVersion: current.version }, f.principal)).status, "CANCELLING");
  assert.equal((await task).status, "CANCELLED");
  assert.equal(f.upstream.requestCount, 1);
  const calls = f.db.prepare("SELECT data FROM agent_tool_calls WHERE run_id=?").all(f.run.id).map(row => JSON.parse(row.data));
  assert.deepEqual(calls.map(call => [call.status, call.result.audit.code]), [["CANCELLED", "cancelled"]]);
  const events = f.db.prepare("SELECT type FROM agent_events WHERE run_id=? AND type LIKE 'tool.%' ORDER BY seq").all(f.run.id);
  assert.deepEqual(events.map(row => row.type), ["tool.requested", "tool.cancelled"]);
});

test("M3-09 同一步重复供应商调用 ID 被拒绝，工具意图和结果均未提交", { timeout: 15_000 }, async t => {
  const f = await fixture(t);
  const task = f.start();
  const first = await f.upstream.next();
  first.chunk({ role: "assistant", tool_calls: [0, 1].map(index => ({ index, id: "duplicate-tool-id", type: "function",
    function: { name: "load_skill", arguments: '{"slug":"planning"}' } })) });
  first.done("tool_calls");
  const failed = await bounded(task, "重复调用未结束");
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.code, "model_error");
  assert.equal(f.upstream.requestCount, 1);
  assert.equal(f.db.prepare("SELECT count(*) AS n FROM agent_tool_calls").get().n, 0);
});

test("M1-07 真实SDK单步超时关闭HTTP，区别于Run总截止且不返回成功", async t => {
  // Leave room for connection setup under the parallel full suite; short deterministic
  // deadline races remain covered by harness-run-execution without real HTTP scheduling.
  const f = await fixture(t, { modelTimeoutMs: 500, runTimeoutMs: 5000 });
  const task = f.start(); const call = await f.upstream.next();
  const failed = await task;
  assert.equal(failed.error.code, "model_timeout");
  await bounded(call.closed, "单步超时后HTTP未关闭");
  assert.equal(failed.status, "FAILED");
});

test("M1-07 SDK第二步单独计时、输出token被授权上限钳制", async t => {
  const f = await fixture(t, { modelTimeoutMs: 500, runTimeoutMs: 5000, maxOutputTokens: 80 }, { modelCalls: 2, outputTokens: 100 });
  const task = f.start(); const first = await f.upstream.next();
  assert.equal(first.body.max_tokens, 80);
  first.tools(["load_skill", { slug: "planning" }]);
  const second = await f.upstream.next();
  assert.equal(second.body.max_tokens, 20);
  assert.equal((await task).error.code, "model_timeout");
  await bounded(second.closed, "第二步超时后HTTP未关闭");
  assert.equal(f.upstream.requestCount, 2);
});

test("M1-07 工具需要继续而只授权一步时明确失败，不发第二次模型请求", async t => {
  const f = await fixture(t, { maxSteps: 1 });
  const task = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  assert.equal((await task).error.code, "model_step_limit");
  assert.equal(f.upstream.requestCount, 1);
});

test("M1-07 SDK输出超限在续步前中止，隐私推理也计入上限", async t => {
  for (const reasoning of [false, true]) {
    const f = await fixture(t, { maxOutputChars: 8 });
    const task = f.start(); const call = await f.upstream.next();
    if (reasoning) call.chunk({ reasoning_content: "private-reasoning-exceeds-limit" });
    else call.write("正文内容超出八个字符的上限");
    call.done();
    const result = await task;
    assert.equal(result.error.code, "model_output_limit");
    const snapshot = await f.repos.checkpoints.get({ runId: result.id });
    assert.doesNotMatch(JSON.stringify(snapshot), /private-reasoning/);
    assert.ok(snapshot.messages[0].text.length <= 8);
  }
});

test("M1-08 取消命令贯穿真实SQLite/SDK/HTTP，部分正文在Checkpoint保留", async t => {
  const f = await fixture(t);
  const task = f.start(); const call = await f.upstream.next();
  call.write("保留正文\n");
  await bounded(f.output, "正文未到达Run消费者");
  const current = await f.repos.runs.get({ runId: f.run.id });
  await f.service.cancel({ runId: current.id, expectedVersion: current.version }, f.principal);
  const stopped = await task;
  assert.equal(stopped.status, "CANCELLED");
  await bounded(call.closed, "取消后HTTP未关闭");
  assert.equal((await f.repos.checkpoints.get({ runId: stopped.id })).messages[0].text, "保留正文\n");
});

test("M1-07 真实HTTP调用被Run总截止终止，保留run_timeout而非用户取消", async t => {
  const f = await fixture(t, { modelTimeoutMs: 5000, runTimeoutMs: 500 });
  const task = f.start(); const call = await f.upstream.next();
  const failed = await task;
  assert.equal(failed.error.code, "run_timeout");
  await bounded(call.closed, "Run截止后HTTP未关闭");
});

test("M1-07 零额度不发HTTP，首步后额度不足也不发第二个请求", async t => {
  const denied = await fixture(t, {}, { modelCalls: 0, outputTokens: 0 });
  assert.equal((await denied.start()).error.code, "budget_exceeded");
  assert.equal(denied.upstream.requestCount, 0);
  const limited = await fixture(t, {}, { modelCalls: 1, outputTokens: 8192 });
  const task = limited.start(); (await limited.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  assert.equal((await task).error.code, "budget_exceeded");
  assert.equal(limited.upstream.requestCount, 1);
});

test("M1-07 过长工具参数同样计入输出限制，不能借工具流绕过限制", async t => {
  const f = await fixture(t, { maxOutputChars: 128 });
  const task = f.start(); const call = await f.upstream.next();
  call.toolInput(JSON.stringify({ slug: "planning", junk: "x".repeat(256) }), "load_skill");
  call.done("tool_calls");
  assert.equal((await task).error.code, "model_output_limit");
  assert.equal(f.upstream.requestCount, 1);
});

for (const [status, providerCode, expected] of [
  [401, undefined, "model_authentication"], [403, undefined, "model_authentication"], [429, undefined, "model_rate_limited"],
  [502, undefined, "model_provider"], [400, "context_length_exceeded", "model_context_limit"],
  [400, "content_policy_violation", "model_content_filtered"], [400, "unknown", "model_error"],
]) {
  test(`M1-09 HTTP ${status}/${providerCode ?? "none"}真实错误分类、安全文案和无自动重试`, async t => {
    const f = await fixture(t);
    const task = f.start(); (await f.upstream.next()).reject(status, providerCode);
    const result = await task;
    assert.equal(result.error.code, expected);
    assert.doesNotMatch(inspect(result.error) + JSON.stringify(await f.repos.checkpoints.get({ runId: result.id })), /private-upstream-error-fixture|fixture-default-gateway-key|authorization/i);
    assert.equal(f.upstream.requestCount, 1);
  });
}

test("M1-09 网络故障采用结构化code分类，拒绝/过滤不假报完成", async t => {
  const f = await fixture(t);
  const request = { runId: f.run.id, stepId: randomUUID(), model: f.run.definition.model,
    messages: [{ role: "user", parts: [{ type: "text", text: "输入" }] }] };
  const result = (async () => {
    for await (const _ of executeStep(request, { signal: new AbortController().signal,
      connection: { ...f.connection, fetch: async () => {
        throw new TypeError("private-upstream-error-fixture", { cause: Object.assign(new Error("private-fixture"), { code: "ECONNRESET" }) });
      } } })) {}
  })();
  await assert.rejects(result, error => {
    assert.equal(error.code, "model_network");
    assert.doesNotMatch(inspect(error) + JSON.stringify(publicError(error)), /private-fixture|private-upstream-error-fixture/);
    return true;
  });
  const task = f.start(); const call = await f.upstream.next(); call.done("content_filter");
  assert.equal((await task).error.code, "model_content_filtered");
});

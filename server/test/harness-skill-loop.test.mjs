import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { executeSkillLoop } from "../src/harness/models/ai-sdk-adapter.mjs";
import { recoveryAction } from "../src/harness/core/recovery.mjs";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { LOAD_SKILL_ID, LOAD_SKILL_PERMISSION } from "../src/harness/skills/options.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { bounded } from "./hosted-helpers.mjs";

function skill(body) { return { slug: "planning", name: "制定计划", description: "规划展厅", body }; }
async function fixture(t, body = "私有技能正文".padEnd(6001, "计")) {
  const upstream = await fakeUpstream(t);
  const input = { runId: randomUUID(), stepId: randomUUID(),
    model: { connectionId: "skill-fixture", modelId: "studio-chat" },
    messages: [{ role: "system", parts: [{ type: "text", text: "共同建造" }] },
      { role: "user", parts: [{ type: "text", text: "规划展厅" }] }],
  };
  const options = { signal: new AbortController().signal, connection: {
    baseURL: upstream.env.COCRAFT_DEFAULT_GATEWAY_URL + "/v1",
    apiKey: upstream.env.COCRAFT_DEFAULT_GATEWAY_KEY, api: "openai-compatible",
  } };
  const actions = [];
  const policy = { skills: new Map([["planning", skill(body)]]), agentToolIds: new Set([LOAD_SKILL_ID]),
    toolPermissions: new Set([LOAD_SKILL_PERMISSION]), beforeTool: async () => true, boundary: async () => {}, authorize: async (action, context) => {
    actions.push(action);
    assert.equal(context.runId, input.runId);
    assert.equal(context.stepId, input.stepId);
    assert.ok(context.signal instanceof AbortSignal);
  } };
  const start = (overrides = {}, policyChanges = {}, requestChanges = {}) => {
    const chunks = [];
    const task = bounded((async () => {
      for await (const chunk of executeSkillLoop({ ...input, ...requestChanges }, { ...options, ...overrides }, { ...policy, ...policyChanges })) chunks.push(chunk);
      return chunks;
    })(), "SDK技能循环未结束");
    void task.catch(() => {});
    return { chunks, task };
  };
  return { upstream, input, options, policy, actions, start };
}

test("M1-05 SDK唯一LoopOwner：长技能两步、第二步关闭工具、私有协议保留、用量逐步汇总", async t => {
  const f = await fixture(t);
  let protocol;
  const { task } = f.start({ onProtocol: messages => { protocol = messages; } });
  const first = await f.upstream.next();
  assert.equal(first.body.tools[0].function.name, "load_skill");
  assert.doesNotMatch(first.body.messages[0].content, /私有技能正文/);
  first.write("先读取技能");
  first.chunk({ reasoning_content: "private-thought" });
  first.chunk({ tool_calls: [{ index: 0, id: "skill-1", type: "function",
    function: { name: "load_skill", arguments: '{"slug":"planning"}' }, extra_content: { google: { thought_signature: "private-signature" } } }] });
  first.done("tool_calls", { prompt_tokens: 10, completion_tokens: 2 });
  const second = await f.upstream.next();
  assert.ok(!second.body.tools?.length);
  assert.match(second.body.messages.find(message => message.role === "tool").content, /私有技能正文/);
  assert.equal(second.body.messages.find(message => message.tool_calls).tool_calls[0].extra_content.google.thought_signature, "private-signature");
  assert.ok(!second.body.messages.some(message => message.reasoning_content));
  second.write("展厅规划");
  second.done("stop", { prompt_tokens: 7, completion_tokens: 3, completion_tokens_details: { reasoning_tokens: 0 } });
  const chunks = await task;
  assert.deepEqual(chunks.filter(chunk => chunk.type === "text-delta"), [{ type: "text-delta", text: "展厅规划" }]);
  assert.deepEqual(chunks.find(chunk => chunk.type === "usage").usage, { estimated: false, inputTokens: 17, outputTokens: 5 });
  assert.deepEqual(chunks.at(-1), { type: "finish", reason: "stop" });
  assert.deepEqual(f.actions, ["model", "skill", "model"]);
  assert.equal(f.upstream.requestCount, 2);
  assert.equal(protocol.filter(message => message.role === "assistant").length, 2);
  assert.doesNotMatch(JSON.stringify(chunks), /私有技能正文|private-thought|private-signature|先读取技能/);
});

test("M2-09 供应商私有签名保持在线续步，检查点只记不可跨进程续步的标记", async t => {
  const f = await fixture(t);
  let result;
  const run = f.start({}, { boundary: async (phase, loop) => {
    if (phase === "after-model") result = { phase, execution: { loop } };
  } });
  const first = await f.upstream.next();
  first.chunk({ reasoning_content: "private M2 reasoning" });
  first.chunk({ tool_calls: [{ index: 0, id: "call-private", type: "function",
    function: { name: "load_skill", arguments: '{"slug":"planning"}' },
    extra_content: { google: { thought_signature: "private M2 supplier signature" } } }] });
  first.done("tool_calls");
  const next = await f.upstream.next();
  assert.equal(result.execution.loop.requiresLiveProtocol, true);
  assert.equal(recoveryAction(result), null);
  assert.doesNotMatch(JSON.stringify(result), /private M2/);
  assert.equal(next.body.messages.find(message => message.tool_calls).tool_calls[0].extra_content.google.thought_signature, "private M2 supplier signature");
  next.write("正常续步"); next.done();
  assert.equal((await run.task).at(-1).reason, "stop");
});

test("M3-20 小型技能也只公布摘要，普通回答可以跳过加载", async t => {
  const f = await fixture(t, "短正文🧭");
  const { task } = f.start();
  const call = await f.upstream.next();
  assert.equal(call.body.tools[0].function.name, "load_skill");
  assert.doesNotMatch(JSON.stringify(call.body.messages), /短正文🧭/);
  assert.match(call.body.messages.find(message => message.role === "user" && message.content.includes("Skill")).content, /制定计划/);
  call.write("直接回答"); call.done();
  assert.deepEqual(await task, [{ type: "text-delta", text: "直接回答" }, { type: "finish", reason: "stop" }]);
  assert.deepEqual(f.actions, ["model"]);
});

test("M3-02 Agent 或用户缺少技能读取授权时，模型看不到此工具和目录", async t => {
  const f = await fixture(t);
  for (const field of ["agentToolIds", "toolPermissions"]) {
    const { task } = f.start({}, { [field]: new Set() });
    const call = await f.upstream.next();
    assert.ok(!call.body.tools?.length);
    assert.doesNotMatch(JSON.stringify(call.body), /planning|私有技能正文|load_skill/);
    call.write("普通回答"); call.done();
    assert.equal((await task).at(-1).reason, "stop");
  }
});

test("M1-05 长技能不调用工具时首步正文保留，多个合法工具调用只产生一次SDK续步", async t => {
  const f = await fixture(t);
  const one = f.start();
  const plain = await f.upstream.next();
  plain.write("普通问题的答案"); plain.done();
  assert.equal((await one.task).filter(chunk => chunk.type === "text-delta").map(chunk => chunk.text).join(""), "普通问题的答案");
  assert.equal(f.upstream.requestCount, 1);
  const two = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }], ["load_skill", { slug: "planning" }]);
  const next = await f.upstream.next();
  assert.equal(next.body.messages.filter(message => message.role === "tool").length, 2);
  next.write("最终答案"); next.done();
  await two.task;
  assert.equal(f.upstream.requestCount, 3);
});

for (const mode of ["none", "planning"]) {
  test(`M1-05 ${mode}沿用现有手选/关闭技能行为，配置快照不随外部Map修改`, async t => {
    const f = await fixture(t);
    const { task } = f.start({}, { skill: mode });
    const call = await f.upstream.next();
    f.policy.skills.get("planning").body = "后改的私有正文";
    assert.ok(!call.body.tools?.length);
    assert.doesNotMatch(call.body.messages[0].content, /私有技能正文/);
    assert.equal(call.body.messages.some(message => message.role === "user" && message.content.includes("私有技能正文")), mode === "planning");
    assert.doesNotMatch(JSON.stringify(call.body), /后改的私有正文/);
    call.write("结果"); call.done(); await task;
  });
}

for (const denial of ["model", "skill", "second-model"]) {
  test(`M1-05 在${denial}撤权终止且不发后续模型请求`, async t => {
    const f = await fixture(t);
    let models = 0;
    const { task, chunks } = f.start({}, { authorize: async action => {
      if (action === "model") models++;
      if (action === denial || (denial === "second-model" && models === 2)) throw new HarnessError("forbidden");
    } });
    if (denial !== "model") (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
    await assert.rejects(task, error => error.code === "forbidden");
    assert.ok(!chunks.some(chunk => chunk.type === "finish"));
    assert.equal(f.upstream.requestCount, denial === "model" ? 0 : 1);
  });
}

test("M1-05 目录外slug与第二步非法工具都失败，绝不创建第三步", async t => {
  const f = await fixture(t);
  const unknown = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "outside" }]);
  await assert.rejects(unknown.task, error => error.code === "model_error");
  assert.equal(f.upstream.requestCount, 1);
  const boundedLoop = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  await assert.rejects(boundedLoop.task, error => error.code === "model_error");
  assert.ok(!boundedLoop.chunks.some(chunk => chunk.type === "finish"));
  assert.equal(f.upstream.requestCount, 3);
});

test("M1-05 某一步缺失用量不返回伪造合计，授权等待取消仍及时关闭", async t => {
  const f = await fixture(t);
  const counted = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  const second = await f.upstream.next();
  second.write("答复"); second.done("stop", { prompt_tokens: 9, completion_tokens: 2 });
  assert.ok(!(await counted.task).some(chunk => chunk.type === "usage"));
  const controller = new AbortController();
  let ready;
  const waiting = new Promise(resolve => { ready = resolve; });
  const blocked = f.start({ signal: controller.signal }, { authorize: async () => { ready(); return new Promise(() => {}); } });
  await waiting;
  controller.abort();
  await assert.rejects(blocked.task, error => error.code === "cancelled");
  assert.equal(f.upstream.requestCount, 2);
});

test("M1-05 不接受外部工具执行配置或缺失可信授权，技能正文含活动凭据时阻断续步", async t => {
  const f = await fixture(t);
  await assert.rejects(f.start({}, { authorize: undefined }).task, error => error.code === "invalid_input");
  await assert.rejects(f.start({}, { skill: "outside" }).task, error => error.code === "invalid_input");
  await assert.rejects(f.start({}, {}, { tools: [{ name: "write_file", description: "非法扩展", inputSchema: {} }] }).task, error => error.code === "invalid_input");
  f.policy.skills.get("planning").body += f.options.connection.apiKey;
  const secret = f.start();
  (await f.upstream.next()).tools(["load_skill", { slug: "planning" }]);
  await assert.rejects(secret.task, error => error.code === "sensitive_data");
  assert.ok(!secret.chunks.some(chunk => chunk.type === "finish"));
  assert.equal(f.upstream.requestCount, 1);
});

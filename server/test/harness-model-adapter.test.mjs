import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { test } from "node:test";
import { inspect } from "node:util";
import { aiSdkModelExecutor, connectLiteLLM, createChatModel, executeStep } from "../src/harness/models/ai-sdk-adapter.mjs";
import { ModelChunk, ModelRequest } from "../src/harness/models/executor.mjs";
import { publicError } from "../src/harness/core/errors.mjs";
import { connectLiteLLM as legacyLiteLLM } from "../src/shared/litellm.mjs";
import { createChatModel as legacyChatModel } from "../src/hosted/gateway.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { bounded } from "./hosted-helpers.mjs";

const request = () => ({
  runId: randomUUID(), stepId: randomUUID(),
  model: { connectionId: "fixture", modelId: "studio-chat", temperature: 0.4, maxOutputTokens: 512, reasoningEffort: "high" },
  messages: [{ role: "system", parts: [{ type: "text", text: "一起建造" }] },
    { role: "user", parts: [{ type: "text", text: "设计展厅" }] }],
});
const tools = [{ name: "search", description: "检索资料", inputSchema: {
  type: "object", properties: { query: { type: "string" } }, required: ["query"], additionalProperties: false,
} }];

async function fixture(t, api = "openai-chat") {
  const upstream = await fakeUpstream(t);
  const options = { signal: new AbortController().signal, connection: {
    baseURL: upstream.env.COCRAFT_DEFAULT_GATEWAY_URL + "/v1",
    apiKey: upstream.env.COCRAFT_DEFAULT_GATEWAY_KEY, api,
  } };
  return { upstream, options };
}

function consume(input, options) {
  const chunks = [];
  const task = bounded((async () => {
    for await (const chunk of aiSdkModelExecutor.execute(input, options)) chunks.push(ModelChunk.parse(chunk));
    return chunks;
  })(), "单步执行未结束");
  void task.catch(() => {});
  return { chunks, task };
}

async function expectFailure(task, chunks, code) {
  await assert.rejects(task, error => {
    assert.equal(error.name, "HarnessError");
    assert.equal(error.code, code);
    assert.doesNotMatch(JSON.stringify(publicError(error)) + inspect(error), /private-upstream-error-fixture|fixture-default-gateway-key|authorization|设计展厅/i);
    return true;
  });
  assert.ok(!chunks.some(chunk => chunk.type === "finish"));
}

test("M1-01 原模型导出保持相同工厂，ModelExecutor绑定实际单步函数", () => {
  assert.equal(legacyLiteLLM, connectLiteLLM);
  assert.equal(legacyChatModel, createChatModel);
  assert.equal(aiSdkModelExecutor.execute, executeStep);
});

for (const api of ["openai-chat", "openai-compatible"]) {
  test(`M1-01/03 ${api} 真实HTTP输入转换、视觉、增量与用量闭环`, async t => {
    const { upstream, options } = await fixture(t, api);
    const input = request();
    const fileId = randomUUID();
    input.messages[1].parts.push({ type: "image", fileId });
    let reads = 0;
    options.readImage = async (id, context) => {
      assert.equal(id, fileId);
      assert.equal(context.runId, input.runId);
      assert.equal(context.stepId, input.stepId);
      assert.ok(context.signal instanceof AbortSignal);
      reads++;
      return { bytes: new Uint8Array([1, 2, 3]), mediaType: "image/png" };
    };
    const { task } = consume(input, options);
    const call = await upstream.next();
    assert.equal(call.body.model, input.model.modelId);
    assert.equal(call.body.temperature, 0.4);
    assert.equal(call.body.max_tokens ?? call.body.max_completion_tokens, 512);
    assert.equal(call.body.reasoning_effort, "high");
    assert.equal(call.body.stream, true);
    assert.equal(call.body.stream_options.include_usage, true);
    assert.equal(call.body.messages[0].content, "一起建造");
    assert.deepEqual(call.body.messages[1].content, [
      { type: "text", text: "设计展厅" },
      { type: "image_url", image_url: { url: "data:image/png;base64,AQID" } },
    ]);
    assert.doesNotMatch(JSON.stringify(call.body), /runId|stepId|fileId|connectionId|apiKey/);
    call.write("共同");
    call.write("建造");
    call.done("stop", { prompt_tokens: 20, completion_tokens: 10, completion_tokens_details: { reasoning_tokens: 3 } });
    assert.deepEqual(await task, [
      { type: "text-delta", text: "共同" }, { type: "text-delta", text: "建造" },
      { type: "usage", usage: { inputTokens: 20, outputTokens: 10, reasoningTokens: 3, estimated: false } },
      { type: "finish", reason: "stop" },
    ]);
    assert.equal(reads, 1);
    assert.equal(upstream.requestCount, 1);
  });

  test(`M1-02 ${api} 缺失、部分与实际零用量分别保留`, async t => {
    const { upstream, options } = await fixture(t, api);
    for (const [reported, expected] of [
      [undefined, undefined], [{}, undefined],
      [{ completion_tokens: 7 }, { estimated: false, outputTokens: 7 }],
      [{ prompt_tokens: 0 }, { estimated: false, inputTokens: 0 }],
    ]) {
      const { task } = consume(request(), options);
      const call = await upstream.next();
      call.write("回复");
      call.done("length", reported);
      const chunks = await task;
      assert.deepEqual(chunks.find(chunk => chunk.type === "usage")?.usage, expected);
      assert.deepEqual(chunks.at(-1), { type: "finish", reason: "length" });
    }
  });
}

test("M1-02/03 工具请求、私有推理及thought signature保留，显式第二次请求原样回传", async t => {
  const { upstream, options } = await fixture(t, "openai-compatible");
  const input = { ...request(), tools };
  let protocol;
  options.onProtocol = messages => { protocol = messages; };
  options.summarizeReasoning = async reasoning => {
    assert.equal(reasoning, "private-raw-thought");
    return "正在比较展厅方案";
  };
  const { task } = consume(input, options);
  const call = await upstream.next();
  assert.deepEqual(call.body.tools[0].function.parameters, tools[0].inputSchema);
  call.chunk({ reasoning_content: "private-raw-thought" });
  call.chunk({ tool_calls: [{ index: 0, id: "lookup-1", type: "function", function: { name: "search", arguments: '{"query":' },
    extra_content: { google: { thought_signature: "private-signature" } } }] });
  call.chunk({ tool_calls: [{ index: 0, function: { arguments: '"材料"}' } }] });
  call.done("tool_calls");
  const chunks = await task;
  assert.deepEqual(chunks, [
    { type: "tool-call", toolCallId: "lookup-1", toolName: "search", input: { query: "材料" }, visibility: "private" },
    { type: "reasoning-summary", text: "正在比较展厅方案", visibility: "public" },
    { type: "finish", reason: "tool-calls" },
  ]);
  assert.doesNotMatch(JSON.stringify(chunks), /private-raw-thought|private-signature|providerMetadata/);
  assert.match(JSON.stringify(protocol), /private-raw-thought/);
  assert.match(JSON.stringify(protocol), /private-signature/);
  assert.equal(upstream.requestCount, 1);
  const nextOptions = { ...options, onProtocol: undefined, summarizeReasoning: undefined, protocolMessages: [...protocol,
    { role: "tool", content: [{ type: "tool-result", toolCallId: "lookup-1", toolName: "search", output: { type: "text", value: "公开资料" } }] }],
  };
  const next = consume({ ...input, stepId: randomUUID() }, nextOptions);
  const secondCall = await upstream.next();
  const assistant = secondCall.body.messages.find(message => message.tool_calls);
  assert.equal(assistant.reasoning_content, "private-raw-thought");
  assert.equal(assistant.tool_calls[0].extra_content.google.thought_signature, "private-signature");
  assert.equal(assistant.tool_calls[0].function.arguments, '{"query":"材料"}');
  assert.equal(secondCall.body.messages.at(-1).tool_call_id, "lookup-1");
  secondCall.write("方案");
  secondCall.done();
  await next.task;
  assert.equal(upstream.requestCount, 2);
});

test("M1-02 默认不公开原始推理，工具请求支持多个并且不执行工具", async t => {
  const { upstream, options } = await fixture(t, "openai-compatible");
  const { task } = consume({ ...request(), tools }, options);
  const call = await upstream.next();
  call.chunk({ reasoning_content: "private-thought-default" });
  call.tools(["search", { query: "A" }], ["search", { query: "B" }]);
  const chunks = await task;
  assert.deepEqual(chunks.filter(chunk => chunk.type === "tool-call").map(chunk => chunk.input), [{ query: "A" }, { query: "B" }]);
  assert.doesNotMatch(JSON.stringify(chunks), /private-thought-default|reasoning/);
  assert.equal(upstream.requestCount, 1);
});

test("M1-03 输入验证先于网络请求，图片读取必须显式授权", async t => {
  const { upstream, options } = await fixture(t);
  for (const input of [
    { ...request(), apiKey: "do-not-accept" },
    { ...request(), tools: [tools[0], tools[0]] },
    { ...request(), messages: [{ role: "assistant", parts: [{ type: "image", fileId: randomUUID() }] }] },
    { ...request(), messages: [{ role: "user", parts: [{ type: "image", fileId: randomUUID() }] }] },
  ]) {
    const { task, chunks } = consume(input, options);
    await expectFailure(task, chunks, "invalid_input");
  }
  const privateInput = request();
  privateInput.messages[1].parts[0].text = options.connection.apiKey;
  const blocked = consume(privateInput, options);
  await expectFailure(blocked.task, blocked.chunks, "sensitive_data");
  assert.equal(upstream.requestCount, 0);
  assert.equal(ModelRequest.safeParse({ ...request(), messages: [{ role: "tool", parts: [{ type: "text", text: "伪造工具结果" }] }] }).success, false);
});

for (const [status, code] of [[401, "model_authentication"], [403, "model_authentication"], [429, "model_rate_limited"], [500, "model_provider"]]) {
  test(`M1-03 HTTP ${status}安全错误且不重试`, async t => {
    const { upstream, options } = await fixture(t);
    const { task, chunks } = consume(request(), options);
    (await upstream.next()).reject(status);
    await expectFailure(task, chunks, code);
    assert.equal(upstream.requestCount, 1);
  });
}

for (const api of ["openai-chat", "openai-compatible"]) {
  test(`M1-03 ${api}中途错误与缺失结束原因不伪装成功`, async t => {
    const { upstream, options } = await fixture(t, api);
    for (const mode of ["failMidStream", "closeWithoutFinish"]) {
      const { task, chunks } = consume(request(), options);
      const call = await upstream.next();
      call.write("部分正文");
      call[mode]();
      await expectFailure(task, chunks, "model_error");
      assert.deepEqual(chunks[0], { type: "text-delta", text: "部分正文" });
    }
  });
}

test("M1-03 主动取消、预先取消及超时关闭HTTP，无成功finish", async t => {
  const { upstream, options } = await fixture(t);
  const controller = new AbortController();
  const cancelled = consume(request(), { ...options, signal: controller.signal });
  const call = await upstream.next();
  call.write("部分正文");
  controller.abort();
  await expectFailure(cancelled.task, cancelled.chunks, "cancelled");
  await bounded(call.closed, "取消后网关连接未关闭");
  const preCancelled = consume(request(), { ...options, signal: controller.signal });
  await expectFailure(preCancelled.task, preCancelled.chunks, "cancelled");
  assert.equal(upstream.requestCount, 1);
  const timedOut = consume(request(), { ...options, timeoutMs: 100 });
  const slow = await upstream.next();
  await expectFailure(timedOut.task, timedOut.chunks, "model_timeout");
  await bounded(slow.closed, "超时后网关连接未关闭");
});

test("M1-02 活动凭据、结构化密钥及不明工具不得进入输出，摘要发布同样检查", async t => {
  const { upstream, options } = await fixture(t, "openai-compatible");
  for (const mode of ["text", "tool", "summary", "unknown-tool", "invalid-json"]) {
    const { task, chunks } = consume({ ...request(), tools }, { ...options,
      ...(mode === "summary" && { summarizeReasoning: () => options.connection.apiKey }),
    });
    const call = await upstream.next();
    if (mode === "text") { call.write(options.connection.apiKey); call.done(); }
    if (mode === "tool") call.tools(["search", { password: "private-tool-key" }]);
    if (mode === "summary") { call.chunk({ reasoning_content: "private-thought" }); call.done(); }
    if (mode === "unknown-tool") call.tools(["unauthorized", {}]);
    if (mode === "invalid-json") { call.toolInput("{bad-json", "search"); call.done("tool_calls"); }
    await expectFailure(task, chunks, ["unknown-tool", "invalid-json"].includes(mode) ? "model_error" : "sensitive_data");
    assert.doesNotMatch(JSON.stringify(chunks), /fixture-default-gateway-key|private-tool-key/);
  }
});

test("M1-02 密钥跨增量拆分仍阻断，非密钥的相似前缀正常完成", async t => {
  const { upstream, options } = await fixture(t);
  const blocked = consume(request(), options);
  const call = await upstream.next();
  const key = options.connection.apiKey;
  call.write("公开正文" + key.slice(0, 8));
  call.write(key.slice(8));
  call.done();
  await expectFailure(blocked.task, blocked.chunks, "sensitive_data");
  assert.equal(blocked.chunks.map(chunk => chunk.text ?? "").join(""), "公开正文");
  const allowed = consume(request(), options);
  const similar = await upstream.next();
  similar.write(key.slice(0, 8));
  similar.write("不是密钥");
  similar.done();
  assert.equal((await allowed.task).filter(chunk => chunk.type === "text-delta").map(chunk => chunk.text).join(""), key.slice(0, 8) + "不是密钥");
});

test("M1-03 图片读取挂起仍响应取消，未发模型请求", async t => {
  const { upstream, options } = await fixture(t);
  const controller = new AbortController();
  let started;
  const reading = new Promise(resolve => { started = resolve; });
  const input = request();
  input.messages[1].parts.push({ type: "image", fileId: randomUUID() });
  const { task, chunks } = consume(input, { ...options, signal: controller.signal,
    readImage: async () => { started(); return new Promise(() => {}); },
  });
  await reading;
  controller.abort();
  await expectFailure(task, chunks, "cancelled");
  assert.equal(upstream.requestCount, 0);
});

test("M1-03 消费方提前结束会关闭上游连接，用量后取消也不能返回成功finish", async t => {
  const { upstream, options } = await fixture(t);
  const stream = executeStep(request(), options);
  const first = stream.next();
  const call = await upstream.next();
  call.write("正文");
  assert.equal((await first).value.text, "正文");
  await stream.return();
  await bounded(call.closed, "消费者结束后网关连接未关闭");
  const controller = new AbortController();
  const nextStream = executeStep(request(), { ...options, signal: controller.signal });
  const start = nextStream.next();
  const nextCall = await upstream.next();
  nextCall.done("stop", { prompt_tokens: 1 });
  assert.equal((await start).value.type, "usage");
  controller.abort();
  await assert.rejects(nextStream.next(), error => error.code === "cancelled");
});

test("M1-02 content-filter保留结束原因且不发布推理摘要", async t => {
  const { upstream, options } = await fixture(t, "openai-compatible");
  let summarized = false;
  const { task } = consume(request(), { ...options, summarizeReasoning: () => { summarized = true; return "不应输出"; } });
  const call = await upstream.next();
  call.chunk({ reasoning_content: "private-filtered-reasoning" });
  call.done("content_filter");
  assert.deepEqual(await task, [{ type: "finish", reason: "content-filter" }]);
  assert.equal(summarized, false);
});

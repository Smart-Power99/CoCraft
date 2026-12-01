import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdir, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { join } from "node:path";
import { test } from "node:test";
import { quotaClock } from "../src/hosted/models.mjs";
import { bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

const upstreamKey = "fixture-default-gateway-key";

async function fakeUpstream(t) {
  const received = [];
  let requestCount = 0;
  let resolveNext;
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + upstreamKey) {
      return res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "unexpected request" } }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    requestCount++;
    const closed = once(res, "close");
    const begin = () => {
      if (!res.headersSent) res.writeHead(200, { "Content-Type": "text/event-stream" });
    };
    const chunk = (delta, finishReason = null) => {
      begin();
      res.write("data: " + JSON.stringify({
        id: "hosted-fake", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      }) + "\n\n");
    };
    const request = {
      body, chunk, closed,
      write(text) { chunk({ role: "assistant", content: text }); },
      done(reason = "stop") {
        chunk({}, reason);
        res.end("data: [DONE]\n\n");
      },
      reject() {
        res.writeHead(401, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "private-upstream-error-fixture" } }));
      },
      failMidStream() {
        begin();
        res.end('data: {"error":{"message":"private-upstream-error-fixture"}}\n\n');
      },
    };
    if (resolveNext) {
      resolveNext(request);
      resolveNext = null;
    } else received.push(request);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return {
    get requestCount() { return requestCount; },
    next() {
      if (received.length) return Promise.resolve(received.shift());
      return bounded(new Promise(resolve => { resolveNext = resolve; }), "等待上游 AI 请求超时");
    },
    env: {
      WE_FAMILY_DEFAULT_GATEWAY_URL: `http://127.0.0.1:${server.address().port}`,
      WE_FAMILY_DEFAULT_GATEWAY_KEY: upstreamKey,
      WE_FAMILY_DEFAULT_CHAT_MODEL: "studio-chat",
    },
  };
}

const ask = (app, room, user, clientId, text, skill) => app.call(room + "/messages", "POST",
  { clientId, text, askAi: true, skill }, user.cookie);
const operate = (app, room, user, ai, operation) => app.call(`${room}/ai/${ai.id}/${operation}`, "POST", {}, user.cookie);
const usage = async (app, person) => (await app.call("/api/me", "GET", undefined, person.cookie)).data.me.model.quota.used;

async function subscribe(app, room, person, after) {
  const stream = await app.events(`${room}/events?after=${after}`, person.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  return stream;
}

async function waitFor(stream, select) {
  return bounded((async () => {
    for (let count = 0; count < 100; count++) {
      const frame = await stream.next();
      assert.ok(frame, "SSE 提前断开");
      if (select(frame)) return frame;
    }
    assert.fail("未找到预期的 SSE 事件");
  })(), "等待指定 SSE 事件超时");
}

const deltaOf = (stream, id) => waitFor(stream, frame => frame.event === "delta" && frame.data.id === id);
const reasoningOf = (stream, id) => waitFor(stream, frame => frame.event === "reasoning" && frame.data.id === id);
const finalOf = (stream, id) => waitFor(stream, frame => frame.event === "message"
  && frame.data.id === id && frame.data.status !== "streaming");

async function writeSkill(app, slug, { name = slug, description, body }) {
  await mkdir(join(app.skillsDir, slug));
  await writeFile(join(app.skillsDir, slug, "SKILL.md"),
    `---\nname: ${slug}\ndescription: ${description}\nmetadata:\n  display-name: ${name}\n---\n${body}\n`);
}

test("AI 向所有成员推送两种网关字段的思考和正文，重连恢复思考，后续上下文只含正文", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await writeSkill(app, "planning", { description: "制定计划", body: "保留原话并列出分歧。" });
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "讨论室");
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const observer = await register(app, await createInvite(app, room, owner, "viewer"), "安安");
  const streams = await Promise.all([owner, editor, observer].map(person => subscribe(app, room, person, 3)));
  const first = await app.call(room + "/messages", "POST", { clientId: "ordinary-1", text: "可以比较读书会和写作活动。" }, owner.cookie);
  assert.equal(first.status, 201);
  expectError(await ask(app, room, editor, "missing-skill", "未知技能", "not-here"), 400, "invalid_input");
  const submitted = await ask(app, room, editor, "ask-ai-plan", "比较两个方案", "planning");
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const { message, aiMessage } = submitted.data;
  assert.equal(message.askAi, true);
  assert.equal(message.skill, "planning");
  assert.equal(message.reasoning, "");
  assert.equal(message.reasoningMs, null);
  assert.equal(aiMessage.status, "streaming");
  assert.equal(aiMessage.reasoning, "");
  assert.equal(aiMessage.reasoningMs, null);
  assert.equal(aiMessage.seq, 6);
  assert.equal(aiMessage.replyTo, message.id);
  assert.equal(aiMessage.author.name, "阿周");
  expectError(await ask(app, room, owner, "ai-busy-test", "同时提问"), 409, "ai_busy");
  assert.equal((await ask(app, room, editor, "ask-ai-plan", "重复请求", "planning")).status, 200);
  for (const stream of streams) {
    assert.equal((await stream.next()).data.id, first.data.message.id);
    assert.deepEqual(await stream.next(), { id: message.rev, event: "message", data: message });
    assert.deepEqual(await stream.next(), { id: aiMessage.rev, event: "message", data: aiMessage });
  }
  const request = await up.next();
  assert.equal(request.body.model, "studio-chat");
  assert.match(request.body.messages[0].content, /讨论室.*小林（房主）、阿周（编辑）、安安（只读）/);
  assert.match(request.body.messages[0].content, /保留原话并列出分歧/);
  assert.deepEqual(request.body.messages.slice(1).map(({ role, content }) => ({ role, content })), [
    { role: "user", content: "小林：可以比较读书会和写作活动。" },
    { role: "user", content: "阿周（点名问 AI）：比较两个方案" },
  ]);
  assert.equal(request.body.tools, undefined);
  request.chunk({ reasoning: "先比较" });
  request.chunk({ reasoning_content: "两个方案。" });
  const reasoning = "先比较两个方案。";
  for (const stream of streams) assert.deepEqual(await reasoningOf(stream, aiMessage.id), {
    event: "reasoning", data: { id: aiMessage.id, text: reasoning },
  });
  const thinking = await app.call(room, "GET", undefined, observer.cookie);
  assert.equal(thinking.data.rev, 6);
  assert.deepEqual(thinking.data.messages.at(-1), { ...aiMessage, reasoning });
  assert.equal(app.withDatabase(db => db.prepare("SELECT has_text FROM ai_pending_usage").get().has_text), 1);
  const reconnected = await subscribe(app, room, editor, aiMessage.rev - 1);
  assert.deepEqual(await reconnected.next(), {
    id: aiMessage.rev, event: "message", data: { ...aiMessage, reasoning },
  });
  assert.deepEqual(await reconnected.next(), { event: "snapshot", data: { id: aiMessage.id, text: "", reasoning } });

  const all = [...streams, reconnected];
  const continued = "再考虑分工。";
  request.chunk({ reasoning: continued });
  request.write("第一");
  request.write("段");
  for (const stream of all) {
    assert.deepEqual(await reasoningOf(stream, aiMessage.id), {
      event: "reasoning", data: { id: aiMessage.id, text: continued },
    });
    assert.deepEqual(await deltaOf(stream, aiMessage.id), { event: "delta", data: { id: aiMessage.id, text: "第一段" } });
  }
  const latest = await app.call(room, "GET", undefined, observer.cookie);
  const streaming = latest.data.messages.at(-1);
  assert.equal(streaming.text, "第一段");
  assert.equal(streaming.reasoning, reasoning + continued);
  assert.ok(Number.isInteger(streaming.reasoningMs) && streaming.reasoningMs > 0);
  const persisted = () => app.withDatabase(db => db.prepare("SELECT text, reasoning, reasoning_ms FROM messages WHERE id = ?")
    .get(aiMessage.id));
  assert.deepEqual({ ...persisted() }, { text: "", reasoning: "", reasoning_ms: null });

  const later = await app.call(room + "/messages", "POST", { clientId: "ordinary-later", text: "仍可继续聊天" }, owner.cookie);
  assert.equal(later.status, 201);
  request.write("\n\n| 方案 | 特点 |\n| --- | --- |\n| 写作 | 产出一份稿件 |");
  request.done();
  const suffixes = await Promise.all(all.map(stream => deltaOf(stream, aiMessage.id)));
  const finals = await Promise.all(all.map(stream => finalOf(stream, aiMessage.id)));
  for (const [index, final] of finals.entries()) {
    assert.deepEqual(final, finals[0]);
    assert.equal(final.data.status, "done");
    assert.equal(final.data.seq, 6);
    assert.equal(final.id, 8);
    assert.equal("id" in suffixes[index], false);
    assert.equal(final.data.text, "第一段" + suffixes[index].data.text);
    assert.equal(final.data.reasoning, thinking.data.messages.at(-1).reasoning + continued);
    assert.equal(final.data.reasoningMs, streaming.reasoningMs);
  }
  const finished = finals[0].data;
  assert.deepEqual({ ...persisted() }, { text: finished.text, reasoning: finished.reasoning, reasoning_ms: finished.reasoningMs });
  assert.equal(await usage(app, editor), 1);
  assert.equal(await usage(app, owner), 0);
  const replay = await subscribe(app, room, editor, later.data.message.rev);
  assert.deepEqual(await replay.next(), finals[0]);
  await Promise.all([...all, replay].map(stream => stream.close()));

  const followUp = await ask(app, room, editor, "reasoning-follow-up", "接着给一个建议");
  const next = await up.next();
  assert.deepEqual(next.body.messages.find(message => message.role === "assistant"), { role: "assistant", content: finished.text });
  assert.doesNotMatch(JSON.stringify(next.body.messages), /先比较两个方案|再考虑分工|reasoning(?:_content)?/);
  next.write("给出一个建议。");
  next.done();
  const finalStream = await subscribe(app, room, editor, followUp.data.aiMessage.rev);
  const withoutReasoning = (await finalOf(finalStream, followUp.data.aiMessage.id)).data;
  assert.equal(withoutReasoning.reasoning, "");
  assert.equal(withoutReasoning.reasoningMs, null);
  await finalStream.close();
});

test("自动技能正文共 6000 个字符时，只请求一次并传入所有技能的完整信息", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  const planning = { name: "房间计划", description: "制定计划", body: "保留成员原话并列出分歧。" };
  const summary = { name: "讨论小结", description: "总结会议", body: "列出待办事项和负责成员。" };
  summary.body += "🧭".repeat(6000 - Array.from(planning.body + summary.body).length);
  await Promise.all([writeSkill(app, "planning", planning), writeSkill(app, "summary", summary)]);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-inline", "整理讨论中决定的后续任务");
  const request = await up.next();
  assert.equal(request.body.tools, undefined);
  const system = request.body.messages[0];
  assert.equal(system.role, "system");
  for (const { name, description, body } of [planning, summary]) {
    for (const part of [name, description, body]) assert.ok(system.content.includes(part));
  }
  assert.match(system.content, /最合适的一项，普通讨论直接回答。不要提到「技能」/);
  request.write("下周按清单推进。");
  assert.equal((await deltaOf(stream, data.aiMessage.id)).data.text, "下周按清单推进。");
  request.done();
  assert.equal((await finalOf(stream, data.aiMessage.id)).data.status, "done");
  assert.equal(up.requestCount, 1);
  await stream.close();
});

test("自动技能正文超过 6000 个字符时走工具流程，思考照常推送", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  const instructions = "保留成员原话并列出分歧。";
  await Promise.all([
    writeSkill(app, "planning", { description: "制定计划", body: instructions.padEnd(3000, "计") }),
    writeSkill(app, "summary", { description: "总结会议", body: "总".repeat(3001) }),
  ]);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-plan-test", "使用最合适的技能");
  const first = await up.next();
  assert.equal(first.body.tools[0].function.name, "load_skill");
  assert.match(first.body.messages[0].content, /planning — 制定计划/);
  assert.doesNotMatch(first.body.messages[0].content, /保留成员原话/);
  const reasoning = "先判断是否需要整理成员意见。";
  first.chunk({ reasoning_content: reasoning });
  assert.equal((await reasoningOf(stream, data.aiMessage.id)).data.text, reasoning);
  // 真实模型常在调用工具前先说一句话，这句话不能进入房间。
  first.write("I'll read the skill first.");
  first.chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-skill", type: "function",
    function: { name: "load_skill", arguments: '{"slug":"planning"}' } }] });
  first.done("tool_calls");
  const second = await up.next();
  assert.ok(!second.body.tools?.length);
  assert.match(JSON.stringify(second.body.messages.find(({ role }) => role === "tool")), /保留成员原话/);
  assert.doesNotMatch(JSON.stringify(second.body.messages), /先判断是否需要整理成员意见|reasoning_content/);
  second.write("技能已应用");
  second.done();
  const final = await finalOf(stream, data.aiMessage.id);
  assert.equal(final.data.text, "技能已应用");
  assert.equal(final.data.reasoning, reasoning);
  assert.ok(final.data.reasoningMs > 0);
  assert.equal(up.requestCount, 2);
  await stream.close();
});

test("自动技能的工具流程中，模型直接回答时首步正文照常流式推送", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await writeSkill(app, "planning", { description: "制定计划", body: "保留成员原话。".padEnd(6001, "计") });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-direct-1", "周六几点集合？");
  const first = await up.next();
  assert.equal(first.body.tools[0].function.name, "load_skill");
  first.write("周六下午两点在南门集合。\n");
  // 换行后应立即放行，不必等这一步结束
  assert.equal((await deltaOf(stream, data.aiMessage.id)).data.text, "周六下午两点在南门集合。\n");
  first.write("日落是 17:12。");
  first.done();
  assert.equal((await finalOf(stream, data.aiMessage.id)).data.text, "周六下午两点在南门集合。\n日落是 17:12。");
  assert.equal(up.requestCount, 1);
  await stream.close();
});

test("提问人和房主能停止回复，重试沿用原触发消息并扣操作者额度", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const invite = await createInvite(app, room, owner);
  const editor = await register(app, invite, "提问人");
  const other = await register(app, invite, "另一个编辑");
  const stream = await subscribe(app, room, owner, 3);
  const { data } = await ask(app, room, editor, "stop-test-ask", "需要停止的回答");
  const ai = data.aiMessage;
  const request = await up.next();
  request.write("需要保留");
  await deltaOf(stream, ai.id);
  expectError(await operate(app, room, other, ai, "stop"), 403, "forbidden");
  const stopped = await operate(app, room, editor, ai, "stop");
  assert.equal(stopped.status, 202);
  const first = (await finalOf(stream, ai.id)).data;
  assert.equal(first.status, "stopped");
  assert.equal(first.text, "需要保留");
  assert.equal(first.stoppedBy.id, editor.data.me.id);
  await bounded(request.closed, "停止后上游仍连接");
  expectError(await operate(app, room, editor, ai, "stop"), 409, "not_streaming");
  expectError(await operate(app, room, other, ai, "retry"), 403, "forbidden");
  await app.call(room + "/messages", "POST", { clientId: "posted-later", text: "重试上下文不能含这条" }, other.cookie);
  const retry = await operate(app, room, owner, ai, "retry");
  assert.equal(retry.status, 201);
  const newAi = retry.data.aiMessage;
  assert.notEqual(newAi.id, ai.id);
  assert.equal(newAi.author.id, editor.data.me.id);
  assert.equal(newAi.replyTo, ai.replyTo);
  assert.equal(newAi.skill, ai.skill);
  const later = await up.next();
  assert.doesNotMatch(JSON.stringify(later.body.messages), /重试上下文不能含这条/);
  assert.match(later.body.messages.at(-1).content, /提问人（点名问 AI）：需要停止的回答/);
  assert.equal((await operate(app, room, owner, newAi, "stop")).status, 202);
  const second = (await finalOf(stream, newAi.id)).data;
  assert.equal(second.text, "");
  assert.equal(second.status, "stopped");
  assert.equal(second.stoppedBy.id, owner.data.me.id);
  assert.equal(await usage(app, owner), 1);
  assert.equal(await usage(app, editor), 1);
  await stream.close();
});

test("思考阶段停止会保留思考和已用额度", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data: { aiMessage } } = await ask(app, room, owner, "stop-reasoning", "请先列出可行做法");
  const request = await up.next();
  const reasoning = "先梳理可行做法。";
  request.chunk({ reasoning });
  assert.equal((await reasoningOf(stream, aiMessage.id)).data.text, reasoning);
  assert.equal((await operate(app, room, owner, aiMessage, "stop")).status, 202);
  const final = (await finalOf(stream, aiMessage.id)).data;
  assert.equal(final.status, "stopped");
  assert.equal(final.text, "");
  assert.equal(final.reasoning, reasoning);
  assert.equal(final.reasoningMs, null);
  assert.equal(final.stoppedBy.id, owner.data.me.id);
  const detail = await app.call(room, "GET", undefined, owner.cookie);
  assert.deepEqual(detail.data.messages.at(-1), final);
  assert.equal(await usage(app, owner), 1);
  await bounded(request.closed, "停止后上游仍连接");
  await stream.close();
});

test("网关失败或空回复只在无思考和正文时退额度，只有思考时按字符截断保存", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const failedPost = await ask(app, room, owner, "fail-401-test", "private-message-fixture");
  const failedAi = failedPost.data.aiMessage;
  (await up.next()).reject();
  const denied = (await finalOf(stream, failedAi.id)).data;
  assert.equal(denied.status, "failed");
  assert.equal(denied.error.code, "gateway_error");
  assert.match(denied.error.message, /HTTP 401/);
  assert.equal(await usage(app, owner), 0);
  assert.doesNotMatch(app.stderr, /private-(?:upstream-error|message)-fixture|fixture-default-gateway-key/);
  // 房间列表的摘要不能只剩「AI：」
  const listed = (await app.call("/api/rooms", "GET", undefined, owner.cookie)).data.rooms[0].lastMessage;
  assert.deepEqual([listed.authorName, listed.preview], ["AI", "[回复失败]"]);

  const retry = await operate(app, room, owner, failedAi, "retry");
  (await up.next()).done();
  const empty = (await finalOf(stream, retry.data.aiMessage.id)).data;
  assert.equal(empty.error.code, "empty_reply");
  assert.equal(await usage(app, owner), 0);

  const thinkingPost = await ask(app, room, owner, "think-only-reply", "只有思考的回复");
  const thinkingAi = thinkingPost.data.aiMessage;
  const thinking = await up.next();
  const prefix = "思".repeat(31_999);
  thinking.chunk({ reasoning: prefix });
  thinking.chunk({ reasoning_content: "🔍超出上限" });
  thinking.chunk({ reasoning: "继续思考" });
  thinking.done();
  const thinkingOnly = (await finalOf(stream, thinkingAi.id)).data;
  assert.equal(thinkingOnly.status, "failed");
  assert.equal(thinkingOnly.error.code, "empty_reply");
  assert.equal(thinkingOnly.text, "");
  assert.equal(thinkingOnly.reasoning, prefix + "🔍");
  assert.equal(thinkingOnly.reasoningMs, null);
  assert.equal(await usage(app, owner), 1);

  const partialPost = await ask(app, room, owner, "partial-error", "部分回答");
  const partialAi = partialPost.data.aiMessage;
  const request = await up.next();
  request.write("已生成部分");
  await deltaOf(stream, partialAi.id);
  request.failMidStream();
  const partial = (await finalOf(stream, partialAi.id)).data;
  assert.equal(partial.status, "failed");
  assert.equal(partial.text, "已生成部分");
  assert.equal(await usage(app, owner), 2);
  await stream.close();
});

test("每日个人与全站额度、全站生成容量均在保存前检查", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, {
    ...up.env, WE_FAMILY_DAILY_LIMIT: "2", WE_FAMILY_DAILY_TOTAL_LIMIT: "2", WE_FAMILY_AI_CONCURRENCY: "1",
  });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const otherRoom = await createRoom(app, owner, "第二个房间");
  const editor = await register(app, await createInvite(app, otherRoom, owner), "另一位成员");
  const stream = await subscribe(app, room, owner, 1);
  for (let index = 0; index < 2; index++) {
    const accepted = await ask(app, room, owner, `quota-use-${index}`, "消耗一次额度");
    assert.equal(accepted.status, 201);
    const request = await up.next();
    expectError(await ask(app, otherRoom, editor, `wait-capacity-${index}`, "超过并发容量"), 503, "ai_capacity");
    request.write("完成。");
    request.done();
    assert.equal((await finalOf(stream, accepted.data.aiMessage.id)).data.status, "done");
  }
  expectError(await ask(app, room, owner, "third-quota", "第三次"), 429, "quota_exceeded");
  expectError(await ask(app, otherRoom, editor, "global-quota", "全站额度"), 429, "quota_exceeded_global");
  assert.equal((await app.call(otherRoom, "GET", undefined, editor.cookie)).data.rev, 2);
  assert.equal(await usage(app, owner), 2);
  assert.equal(await usage(app, editor), 0);
  await stream.close();
});

test("重启恢复中断的 AI 回复和 rev，已经生成思考的回复计入额度", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const firstRoom = await createRoom(app, owner);
  const secondRoom = await createRoom(app, owner, "另一个测试房间");
  const stream = await subscribe(app, secondRoom, owner, 1);
  const one = (await ask(app, firstRoom, owner, "interrupted-empty", "等待第一段文本")).data;
  const first = await up.next();
  const two = (await ask(app, secondRoom, owner, "interrupted-partial", "已经生成一部分")).data;
  const second = await up.next();
  second.chunk({ reasoning: "中断前的思考片段" });
  await reasoningOf(stream, two.aiMessage.id);
  assert.equal(await usage(app, owner), 2);
  await app.stop("SIGKILL");
  await Promise.all([bounded(first.closed, "第一个上游连接没有结束"), bounded(second.closed, "第二个上游连接没有结束")]);
  await app.start();
  for (const [room, submitted] of [[firstRoom, one], [secondRoom, two]]) {
    const detail = await app.call(room, "GET", undefined, owner.cookie);
    assert.deepEqual(detail.data.messages.at(-2), submitted.message);
    const reply = detail.data.messages.at(-1);
    assert.equal(reply.id, submitted.aiMessage.id);
    assert.equal(reply.seq, submitted.aiMessage.seq);
    assert.equal(reply.rev, submitted.aiMessage.rev + 1);
    assert.equal(reply.status, "failed");
    assert.equal(reply.error.code, "interrupted");
    const replay = await subscribe(app, room, owner, submitted.aiMessage.rev);
    assert.deepEqual(await replay.next(), { id: reply.rev, event: "message", data: reply });
    await replay.close();
  }
  assert.equal(await usage(app, owner), 1);
});

test("配额日期按配置时区重置，夏令时日的重置时间正确", () => {
  const clock = quotaClock("America/New_York");
  const time = Date.parse("2025-03-09T06:45:00.000Z");
  assert.equal(clock.dayAt(time), "2025-03-09");
  assert.equal(clock.resetsAt(time, "2025-03-09"), "2025-03-10T04:00:00.000Z");
  const changed = Date.parse("2025-03-10T04:00:00.000Z");
  assert.equal(clock.dayAt(changed), "2025-03-10");
  assert.equal(clock.resetsAt(changed, "2025-03-10"), "2025-03-11T04:00:00.000Z");
});

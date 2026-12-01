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
  let resolveNext;
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + upstreamKey) {
      return res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "unexpected request" } }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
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
const finalOf = (stream, id) => waitFor(stream, frame => frame.event === "message"
  && frame.data.id === id && frame.data.status !== "streaming");

test("个人对话隔离，聊天笔记和作品操作复用身份、权限与事件流", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, upstream.env);
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "设计讨论");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "小周");
  function get(path, person = owner) { return app.call(path, "GET", undefined, person.cookie); }
  function post(path, input, person = owner) { return app.call(path, "POST", input, person.cookie); }

  const { chat } = (await post("/api/me/chats", {})).data;
  const chatPath = "/api/rooms/" + chat.id;
  assert.equal((await get(chatPath)).data.room.privateChat, true);
  expectError(await get(chatPath, viewer), 404, "not_found");
  expectError(await post(chatPath + "/invites", { role: "editor", expiresIn: "7d" }), 404, "not_found");
  assert.deepEqual((await get("/api/me/chats", viewer)).data.chats, []);
  assert.equal((await get("/api/rooms")).data.rooms.length, 1);
  const privateStream = await subscribe(app, chatPath, owner, 0);
  const greeting = await post(chatPath + "/messages", { clientId: "private-question", text: "我的私人问题" });
  assert.equal(greeting.status, 201, JSON.stringify(greeting.data));
  const personalModel = await upstream.next();
  assert.match(personalModel.body.messages[0].content, /个人对话/);
  assert.deepEqual(personalModel.body.messages.at(-1), { role: "user", content: "我的私人问题" });
  personalModel.write("私下回复");
  personalModel.done();
  assert.equal((await finalOf(privateStream, greeting.data.aiMessage.id)).data.text, "私下回复");
  assert.equal((await get("/api/me/chats")).data.chats[0].name, "我的私人问题");
  await privateStream.close();

  const decision = (await post(room + "/messages", { clientId: "confirm-size", text: "沿用原尺寸" })).data.message;
  const source = (await post(room + "/messages", { clientId: "blue-cover", text: "封面改成蓝色" })).data.message;
  assert.equal((await post(room + "/confirmations", { messageId: decision.id })).status, 204);
  assert.deepEqual((await get(room + "/operations", viewer)).data.operations, []);
  expectError(await post(room + "/notes", { clientId: "viewer-note" }, viewer), 403, "forbidden");
  const stream = await subscribe(app, room, viewer, (await get(room)).data.rev);
  assert.equal((await post(room + "/notes", { clientId: "update-note" })).status, 202);
  const notesRequest = await upstream.next();
  assert.match(notesRequest.body.messages[0].content, /已确认事项由系统单独显示/);
  assert.ok(!JSON.stringify(notesRequest.body.messages).includes("我的私人问题"));
  notesRequest.write(`## 待办\n\n- 封面改成蓝色 [[#${source.seq}]]\n\n## 待确认问题\n\n- 蓝色选哪种？`);
  notesRequest.done();
  await waitFor(stream, frame => frame.event === "message" && frame.data.purpose === "notes" && frame.data.status === "done");
  const notes = (await get(room + "/notes", viewer)).data;
  assert.deepEqual(notes.confirmed, [{ id: decision.id, text: "沿用原尺寸", work: false }]);
  assert.deepEqual(notes.note.sources, [{ id: source.id, author: "小林", text: source.text }]);
  assert.match(notes.note.text, /待办[\s\S]*封面改成蓝色/);
  assert.deepEqual((await get(room + "/operations")).data.operations, []);

  async function finishOperation(input, output) {
    assert.equal((await post(room + "/operations", input)).status, 202);
    const request = await upstream.next();
    const { operations: [running] } = (await get(room + "/operations", viewer)).data;
    assert.equal(running.status, "streaming");
    assert.equal((await post(room + "/operations", input)).status, 200);
    if (output) { request.write(output); request.done(); }
    else request.reject();
    await finalOf(stream, running.id);
    return { operation: (await get(room + "/operations")).data.operations[0],
      input: JSON.parse(request.body.messages.at(-1).content) };
  }

  const initial = { clientId: "initial-work", text: "制作原稿" };
  expectError(await post(room + "/operations", initial, viewer), 403, "forbidden");
  const first = (await finishOperation(initial, "# 原稿")).operation;
  assert.equal(first.kind, "generate");
  const change = { clientId: "revise-cover", text: source.text, baseId: first.resultId, sourceId: source.id };
  const revision = await finishOperation(change, "# 蓝色封面");
  assert.equal(revision.operation.kind, "revise");
  assert.equal(revision.operation.sourceId, source.id);
  assert.deepEqual(revision.input, { request: source.text, source: source.text, version: "# 原稿" });
  const workPath = room + "/works/" + revision.operation.resultId;
  assert.deepEqual((await get(workPath, viewer)).data, {
    id: revision.operation.resultId, title: source.text, text: "# 蓝色封面", baseId: first.resultId, adopted: false,
  });
  assert.equal((await get(room + "/source/" + source.id, viewer)).data.id, source.id);
  const failed = (await finishOperation({ clientId: "failure-mode", text: "上游失败" }, null)).operation;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /HTTP 401/);
  expectError(await post(room + "/confirmations", { messageId: revision.operation.resultId }, viewer), 403, "forbidden");
  assert.equal((await post(room + "/confirmations", { messageId: first.resultId })).status, 204);
  assert.equal((await post(room + "/confirmations", { messageId: revision.operation.resultId })).status, 204);
  assert.equal((await get(room + "/works/" + first.resultId)).data.adopted, false);
  assert.equal((await get(workPath)).data.adopted, true);
  const exported = await post(room + "/export", {}, viewer);
  assert.match(exported.data.content, /蓝色封面/);
  assert.doesNotMatch(exported.data.content, /原稿/);
  assert.equal((await get(room + "/operations")).data.operations[0].kind, "export");
  const visible = (await get(room)).data.messages;
  assert.ok(visible.some(message => message.id === source.id));
  assert.ok(visible.every(message => !message.purpose));
  await stream.close();
  await app.stop();
  await app.start();
  assert.equal((await get(workPath)).data.adopted, true);
  assert.equal((await get(chatPath)).data.messages.at(-1).text, "私下回复");
});

test("AI 组装房间历史和指定技能，向所有成员合并推送文本，重连带快照", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"),
    "---\nname: planning\ndescription: 制定计划\n---\n保留原话并列出分歧。\n");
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
  assert.equal(aiMessage.status, "streaming");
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
  request.write("第一");
  request.write("段");
  for (const stream of streams) assert.deepEqual(await deltaOf(stream, aiMessage.id), {
    event: "delta", data: { id: aiMessage.id, text: "第一段" },
  });
  const latest = await app.call(room, "GET", undefined, observer.cookie);
  assert.equal(latest.data.rev, 6);
  assert.equal(latest.data.messages.at(-1).text, "第一段");
  assert.equal(app.withDatabase(db => db.prepare("SELECT text FROM messages WHERE id = ?").get(aiMessage.id).text), "");
  assert.equal(app.withDatabase(db => db.prepare("SELECT has_text FROM ai_pending_usage").get().has_text), 1);
  const reconnected = await subscribe(app, room, editor, latest.data.rev);
  assert.deepEqual(await reconnected.next(), { event: "snapshot", data: { id: aiMessage.id, text: "第一段" } });

  const later = await app.call(room + "/messages", "POST", { clientId: "ordinary-later", text: "仍可继续聊天" }, owner.cookie);
  assert.equal(later.status, 201);
  request.write("\n\n| 方案 | 特点 |\n| --- | --- |\n| 写作 | 产出一份稿件 |");
  request.done();
  const all = [...streams, reconnected];
  const suffixes = await Promise.all(all.map(stream => deltaOf(stream, aiMessage.id)));
  const finals = await Promise.all(all.map(stream => finalOf(stream, aiMessage.id)));
  for (const [index, final] of finals.entries()) {
    assert.deepEqual(final, finals[0]);
    assert.equal(final.data.status, "done");
    assert.equal(final.data.seq, 6);
    assert.equal(final.id, 8);
    assert.equal("id" in suffixes[index], false);
    assert.equal(final.data.text, "第一段" + suffixes[index].data.text);
  }
  assert.equal(await usage(app, editor), 1);
  assert.equal(await usage(app, owner), 0);
  const replay = await subscribe(app, room, editor, later.data.message.rev);
  assert.deepEqual(await replay.next(), finals[0]);
  await Promise.all([...all, replay].map(stream => stream.close()));
});

test("自动技能最多两步，第二步收到技能正文且关闭工具", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"),
    "---\nname: planning\ndescription: 制定计划\n---\n保留成员原话并列出分歧。\n");
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-plan-test", "使用最合适的技能");
  const first = await up.next();
  assert.equal(first.body.tools[0].function.name, "load_skill");
  assert.match(first.body.messages[0].content, /planning — 制定计划/);
  assert.doesNotMatch(first.body.messages[0].content, /保留成员原话/);
  // 真实模型常在调用工具前先说一句话，这句话不能进入房间。
  first.write("I'll read the skill first.");
  first.chunk({ role: "assistant", tool_calls: [{ index: 0, id: "call-skill", type: "function",
    function: { name: "load_skill", arguments: '{"slug":"planning"}' } }] });
  first.done("tool_calls");
  const second = await up.next();
  assert.ok(!second.body.tools?.length);
  assert.match(JSON.stringify(second.body.messages.find(({ role }) => role === "tool")), /保留成员原话/);
  second.write("技能已应用");
  second.done();
  const final = await finalOf(stream, data.aiMessage.id);
  assert.equal(final.data.text, "技能已应用");
  await stream.close();
});

test("自动技能下模型不调用工具时，第一步的文本照常流式推送", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"),
    "---\nname: planning\ndescription: 制定计划\n---\n保留成员原话。\n");
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-direct-1", "周六几点集合？");
  const first = await up.next();
  first.write("周六下午两点在南门集合。\n");
  // 换行后应立即放行，不必等这一步结束
  assert.equal((await deltaOf(stream, data.aiMessage.id)).data.text, "周六下午两点在南门集合。\n");
  first.write("日落是 17:12。");
  first.done();
  assert.equal((await finalOf(stream, data.aiMessage.id)).data.text, "周六下午两点在南门集合。\n日落是 17:12。");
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

test("网关 401、空回复和部分失败正确落库，只有无文本失败退额度", { timeout: 15_000 }, async t => {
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

  const retry = await operate(app, room, owner, failedAi, "retry");
  (await up.next()).done();
  const empty = (await finalOf(stream, retry.data.aiMessage.id)).data;
  assert.equal(empty.error.code, "empty_reply");
  assert.equal(await usage(app, owner), 0);

  const partialPost = await ask(app, room, owner, "partial-error", "部分回答");
  const partialAi = partialPost.data.aiMessage;
  const request = await up.next();
  request.write("已生成部分");
  await deltaOf(stream, partialAi.id);
  request.failMidStream();
  const partial = (await finalOf(stream, partialAi.id)).data;
  assert.equal(partial.status, "failed");
  assert.equal(partial.text, "已生成部分");
  assert.equal(await usage(app, owner), 1);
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

test("重启恢复中断的 AI 回复和 rev，按首段文本标记返还原额度", { timeout: 15_000 }, async t => {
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
  second.write("中断前片段");
  await deltaOf(stream, two.aiMessage.id);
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

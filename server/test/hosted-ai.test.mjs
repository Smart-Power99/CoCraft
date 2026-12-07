import assert from "node:assert/strict";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { createMessages } from "../src/hosted/messages.mjs";
import { quotaClock } from "../src/hosted/models.mjs";
import { bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

import { fakeUpstream } from "./hosted-upstream.mjs";

const ask = (app, room, user, clientId, text, skill) => app.call(room + "/messages", "POST",
  { clientId, text, askAi: true, skill }, user.cookie);
const operate = (app, room, user, ai, operation) => app.call(`${room}/ai/${ai.id}/${operation}`, "POST", {}, user.cookie);
const usage = async (app, person) => (await app.call("/api/me", "GET", undefined, person.cookie)).data.me.model.quota.used;

async function subscribe(app, room, person, after) {
  const stream = await app.events(`${room}/events?after=${after}`, person.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  return stream;
}

async function waitFor(stream, select, label = "指定 SSE 事件") {
  return bounded((async () => {
    for (let count = 0; count < 100; count++) {
      const frame = await stream.next();
      assert.ok(frame, "SSE 提前断开");
      if (select(frame)) return frame;
    }
    assert.fail("未找到预期的 SSE 事件");
  })(), `等待${label}超时`);
}

const deltaOf = (stream, id) => waitFor(stream, frame => frame.event === "delta" && frame.data.id === id);
const reasoningOf = (stream, id) => waitFor(stream, frame => frame.event === "reasoning" && frame.data.id === id);
const finalOf = (stream, id) => waitFor(stream, frame => frame.event === "message"
  && frame.data.id === id && frame.data.status !== "streaming");

async function writeSkill(app, { name, description, body }) {
  await mkdir(join(app.skillsDir, name));
  await writeFile(join(app.skillsDir, name + "/SKILL.md"),
    `---\nname: ${name}\ndescription: ${description}\n---\n${body}\n`);
}


test("回复分支隔离上下文，切回时恢复旧续聊，评价与分支选择可以持久化", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, upstream.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const other = await register(app, await createInvite(app, room, owner, "editor"), "小周");
  const chat = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const call = (suffix = "", method = "GET", body) => app.call(chat + suffix, method, body, owner.cookie);
  const send = (clientId, text, parentId) => call("/messages", "POST", { clientId, text, parentId, skill: "none" });
  const view = async () => (await call()).data;
  const stream = await subscribe(app, chat, owner, 0);

  const first = await send("branch-first", "第一问", null);
  const initial = await upstream.next();
  initial.write("原回复");
  initial.done();
  const original = (await finalOf(stream, first.data.aiMessage.id)).data;

  const follow = await send("branch-follow", "原回复的后续", original.id);
  const followModel = await upstream.next();
  assert.deepEqual(followModel.body.messages.slice(1).map(item => item.content), ["第一问", "原回复", "原回复的后续"]);
  followModel.write("旧分支的续聊");
  followModel.done();
  const oldTail = (await finalOf(stream, follow.data.aiMessage.id)).data;
  const before = await view();

  const rerun = await call(`/ai/${original.id}/regenerate`, "POST", {});
  assert.equal(rerun.status, 201, JSON.stringify(rerun.data));
  const alternative = rerun.data.aiMessage.id;
  const liveBranch = await waitFor(stream, frame => frame.event === "chat-branch");
  assert.deepEqual(liveBranch.data.messages.map(item => item.id), [first.data.message.id, alternative]);
  assert.deepEqual(liveBranch.data.messages.at(-1).branches,
    { index: 2, count: 2, previousId: original.id, nextId: null });
  expectError(await call(`/ai/${alternative}/select`, "POST", {}), 409, "ai_busy");
  expectError(await app.call(chat + `/ai/${original.id}/select`, "POST", {}, other.cookie), 404, "not_found");
  const switched = await call(`/ai/${original.id}/select`, "POST", {});
  assert.equal(switched.status, 200);
  assert.equal(switched.data.messages.at(-1).id, oldTail.id);
  const privateBusy = await send("private-busy", "个人对话同时只能生成一条", oldTail.id);
  expectError(privateBusy, 409, "ai_busy");
  assert.equal(privateBusy.data.error.message, "房间里已有 1 个 AI 回答在进行，请稍后再试");
  const newModel = await upstream.next();
  assert.deepEqual(newModel.body.messages.slice(1).map(item => item.content), ["第一问"]);
  newModel.write("新回复");
  newModel.done();
  await finalOf(stream, alternative);
  const resumed = await call(`/ai/${alternative}/select`, "POST", {});
  assert.equal(resumed.status, 200);
  assert.equal(resumed.data.messages.at(-1).id, alternative);

  expectError(await send("stale-branch", "来自另一个标签页", oldTail.id), 409, "branch_changed");
  const next = await send("new-branch-turn", "新回复的后续", alternative);
  const nextModel = await upstream.next();
  assert.deepEqual(nextModel.body.messages.slice(1).map(item => item.content), ["第一问", "新回复", "新回复的后续"]);
  nextModel.write("新分支的续聊");
  nextModel.done();
  const newTail = (await finalOf(stream, next.data.aiMessage.id)).data;

  const mark = vote => call(`/ai/${alternative}/feedback`, "PUT", { vote });
  assert.equal((await mark("up")).data.message.data.feedback, "up");
  assert.equal((await mark("down")).data.message.data.feedback, "down");
  const old = await call(`/ai/${original.id}/select`, "POST", {});
  assert.deepEqual(old.data.messages.map(item => item.text), ["第一问", "原回复", "原回复的后续", "旧分支的续聊"]);
  assert.deepEqual(old.data.messages[1].branches, { index: 1, count: 2, previousId: null, nextId: alternative });
  const page = (await call(`/messages?before=${oldTail.seq}&limit=2`)).data;
  assert.deepEqual(page.messages.map(item => item.text), ["原回复", "原回复的后续"]);
  assert.equal(page.hasMore, true);
  const reconnected = await subscribe(app, chat, owner, before.rev);
  assert.deepEqual((await reconnected.next()).data.messages.map(item => item.id), old.data.messages.map(item => item.id));
  await Promise.all([stream.close(), reconnected.close()]);
  await app.stop();
  await app.start();
  assert.equal((await view()).messages.at(-1).id, oldTail.id);
  const restored = await call(`/ai/${alternative}/select`, "POST", {});
  assert.equal(restored.data.messages.at(-1).id, newTail.id);
  assert.equal(restored.data.messages[1].data.feedback, "down");
  assert.equal((await mark(null)).data.message.data.feedback, undefined);
});

test("SQLite 版本 6 的模型会话迁移主线和旧重试记录，群聊工作区仍走原时间线", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const group = await createRoom(app, owner);
  const bench = (await app.call(group + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  await app.stop();
  const ids = app.withDatabase(db => {
    const messages = createMessages(db);
    const add = (id, kind, text, replyTo = null) => messages.add(id, {
      kind, text, replyTo, authorId: owner.data.me.id, status: kind === "ai" ? "done" : null,
    }).id;
    const first = add(chat, "user", "旧提问");
    const original = add(chat, "ai", "原回答", first);
    const next = add(chat, "user", "旧追问");
    const last = add(chat, "ai", "旧追问回答", next);
    const lateRetry = add(chat, "ai", "后来重试的回答", first);
    const benchQuestion = add(bench, "user", "工作区提问");
    const benchReply = add(bench, "ai", "工作区回复", benchQuestion);
    db.exec(`
      ALTER TABLE rooms DROP COLUMN model_head_id;
      ALTER TABLE rooms DROP COLUMN model_branch_rev;
      DROP INDEX message_children;
      PRAGMA user_version = 6;
    `);
    return { first, original, next, last, lateRetry, benchQuestion, benchReply };
  });
  await app.start();
  const path = "/api/rooms/" + chat;
  const migrated = (await app.call(path, "GET", undefined, owner.cookie)).data;
  assert.deepEqual(migrated.messages.map(item => item.id), [ids.first, ids.original, ids.next, ids.last]);
  assert.equal(migrated.messages[2].replyTo, ids.original);
  assert.equal(migrated.messages[1].branches.nextId, ids.lateRetry);
  const selected = (await app.call(path + `/ai/${ids.lateRetry}/select`, "POST", {}, owner.cookie)).data;
  assert.deepEqual(selected.messages.map(item => item.id), [ids.first, ids.lateRetry]);
  const workbench = (await app.call("/api/rooms/" + bench, "GET", undefined, owner.cookie)).data;
  assert.deepEqual(workbench.messages.map(item => item.id), [ids.benchQuestion, ids.benchReply]);
  assert.equal(workbench.branchRevision, undefined);
});

test("模型对话把选定档位传给网关，重试保留档位，拒绝和过滤可单独回放", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, COCRAFT_DEFAULT_REASONING_EFFORTS: "low,medium,high" });
  await app.start();
  const owner = await app.setup();
  assert.deepEqual(owner.data.me.model.reasoningEfforts, ["low", "medium", "high"]);
  const room = await createRoom(app, owner);
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const post = (target, clientId, reasoningEffort) => app.call(target + "/messages", "POST",
    { clientId, text: "示例问题", reasoningEffort, askAi: true, skill: "none" }, owner.cookie);
  expectError(await post(room, "group-effort", "low"), 400, "invalid_input");
  expectError(await post(path, "unsupported-effort", "xhigh"), 400, "invalid_input");

  const stream = await subscribe(app, path, owner, 0);
  const original = await post(path, "effort-medium", "medium");
  assert.equal(original.status, 201, JSON.stringify(original.data));
  assert.equal(original.data.aiMessage.data.reasoningEffort, "medium");
  const first = await upstream.next();
  assert.equal(first.body.reasoning_effort, "medium");
  assert.equal((await post(path, "effort-medium", "medium")).status, 200);
  expectError(await post(path, "effort-medium", "low"), 400, "invalid_input");
  first.reject();
  const failed = (await finalOf(stream, original.data.aiMessage.id)).data;
  assert.equal(failed.status, "failed");
  assert.equal(failed.data.reasoningEffort, "medium");
  assert.equal(failed.data.guardrail, undefined);

  const retry = await operate(app, path, owner, failed, "retry");
  assert.equal(retry.status, 201, JSON.stringify(retry.data));
  const second = await upstream.next();
  assert.equal(second.body.reasoning_effort, "medium");
  second.chunk({ role: "assistant", refusal: "无法完成这个请求。" });
  second.chunk({ refusal: "可以先给出公开信息。" });
  second.done("stop", { prompt_tokens: 11, completion_tokens: 19, total_tokens: 30,
    completion_tokens_details: { reasoning_tokens: 7 } });
  const refused = (await finalOf(stream, retry.data.aiMessage.id)).data;
  assert.equal(refused.status, "done");
  assert.equal(refused.text, "无法完成这个请求。可以先给出公开信息。");
  const { executionMetrics: refusedMetrics, ...refusedData } = refused.data;
  assert.deepEqual(refusedData, { reasoningEffort: "medium", reasoningTokens: 7, guardrail: "refused" });
  assert.equal(refusedMetrics.path, "legacy");
  assert.equal(refusedMetrics.outputTokens, 19);

  const next = await post(path, "default-effort");
  const third = await upstream.next();
  assert.equal(third.body.reasoning_effort, undefined);
  third.write("filtered-upstream-fixture");
  third.done("content_filter");
  const filtered = (await finalOf(stream, next.data.aiMessage.id)).data;
  assert.equal(filtered.status, "done");
  assert.equal(filtered.text, "");
  const { executionMetrics: filteredMetrics, ...filteredData } = filtered.data;
  assert.deepEqual(filteredData, { guardrail: "filtered" });
  assert.equal(filteredMetrics.outputTokens, undefined);
  const history = (await app.call(path, "GET", undefined, owner.cookie)).data.messages;
  assert.deepEqual(history.find(message => message.id === refused.id).data, refused.data);
  assert.deepEqual(history.find(message => message.id === filtered.id), filtered);
  await stream.close();
});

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
  expectError(await get(chatPath + "/events?after=0", viewer), 404, "not_found");
  expectError(await post(chatPath + "/invites", { role: "editor", expiresIn: "7d" }), 404, "not_found");
  assert.deepEqual((await get("/api/me/chats", viewer)).data.chats, []);
  assert.equal((await get("/api/rooms")).data.rooms.length, 1);
  const privateStream = await subscribe(app, chatPath, owner, 0);
  const greeting = await post(chatPath + "/messages", { clientId: "private-question", text: "我的私人问题" });
  assert.equal(greeting.status, 201, JSON.stringify(greeting.data));
  const personalModel = await upstream.next();
  assert.match(personalModel.body.messages[0].content, /个人对话/);
  assert.deepEqual(personalModel.body.messages.at(-1), { role: "user", content: "我的私人问题" });
  const id = greeting.data.aiMessage.id;
  assert.equal(greeting.data.aiMessage.data, null);
  personalModel.chunk({ role: "assistant", reasoning_content: "private-reasoning-fixture" });
  const thinking = await waitFor(privateStream, frame => frame.event === "message"
    && frame.data.id === id && frame.data.data?.reasoningStarted, "个人 Agent 思考状态");
  assert.equal(thinking.data.status, "streaming");
  assert.equal(thinking.data.text, "");
  assert.doesNotMatch(JSON.stringify(thinking.data), /private-reasoning-fixture/);
  const snapshot = (await get(chatPath)).data;
  assert.equal(snapshot.messages.find(item => item.id === id).data.reasoningStarted, true);
  const reconnected = await subscribe(app, chatPath, owner, snapshot.rev);
  assert.deepEqual(await reconnected.next(), { event: "snapshot", data: { id, text: "", reasoning: "" } });
  personalModel.write("私下");
  const delta = await waitFor(reconnected, frame => frame.event === "delta" && frame.data.id === id, "重连后的首段正文");
  assert.equal(delta.data.text, "私下");
  personalModel.write("回复");
  personalModel.done();
  const complete = await finalOf(privateStream, id);
  assert.equal(complete.data.text, "私下回复");
  assert.equal(complete.data.status, "done");
  assert.doesNotMatch(JSON.stringify(complete.data), /private-reasoning-fixture/);
  await reconnected.close();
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
  const { confirmedAt } = notes.confirmed[0];
  assert.equal(confirmedAt, new Date(confirmedAt).toISOString());
  assert.deepEqual(notes.confirmed, [{ id: decision.id, text: "沿用原尺寸", work: false, confirmedBy: "小林", confirmedAt }]);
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
  const { versions, author, origin, createdAt, autoUndo, headId, staleBase, ...work } = (await get(workPath, viewer)).data;
  assert.deepEqual(work, {
    id: revision.operation.resultId, title: "蓝色封面", text: "# 蓝色封面", baseId: first.resultId, adopted: false,
  });
  assert.equal(author, "小林");
  assert.equal(origin, "manual");
  assert.equal(createdAt, revision.operation.createdAt);
  assert.equal(autoUndo, false);
  assert.deepEqual(versions.map(item => item.id), [revision.operation.resultId, first.resultId]);
  assert.equal((await get(room + "/source/" + source.id, viewer)).data.id, source.id);
  const failed = (await finishOperation({ clientId: "failure-mode", text: "上游失败" }, null)).operation;
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /HTTP 401/);
  expectError(await post(room + "/confirmations", { messageId: revision.operation.resultId }, viewer), 403, "forbidden");
  assert.equal((await post(room + "/confirmations", { messageId: first.resultId, expectedHeadVersionId: null, clientId: "adopt-generated-root" })).status, 204);
  assert.equal((await post(room + "/confirmations", { messageId: revision.operation.resultId, expectedHeadVersionId: first.resultId, clientId: "adopt-generated-revision" })).status, 204);
  const adoption = await waitFor(stream, frame => frame.event === "message"
    && frame.data.event === "work.adopted" && frame.data.replyTo === revision.operation.resultId);
  assert.equal(adoption.data.text, "小林 采用了「蓝色封面」");
  const { operations: [adopt] } = (await get(room + "/operations")).data;
  assert.equal(adopt.kind, "adopt");
  assert.equal(adopt.text, adoption.data.text);
  assert.equal(adopt.resultId, revision.operation.resultId);
  const { confirmed: [confirmedWork] } = (await get(room + "/notes")).data;
  assert.equal(confirmedWork.work, true);
  assert.equal(confirmedWork.text, "蓝色封面");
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

test("工作台隔离个人对话，提交后舞台保留采用版和更新提案", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, upstream.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "小林");
  const get = (path, user = owner) => app.call(path, "GET", undefined, user.cookie);
  const post = (path, data, user = owner) => app.call(path, "POST", data, user.cookie);
  assert.deepEqual((await get(room + "/stage", viewer)).data, { works: [], pending: [] });
  assert.deepEqual((await get(room + "/workbench")).data, { chat: null });
  const opens = await Promise.all([post(room + "/workbench", {}), post(room + "/workbench", {})]);
  assert.equal(opens[0].status, 200);
  assert.deepEqual(opens[0].data, opens[1].data);
  const chatId = opens[0].data.chat.id;
  const chat = "/api/rooms/" + chatId;
  assert.notEqual((await post(room + "/workbench", {}, editor)).data.chat.id, chatId);
  assert.deepEqual((await get("/api/me/chats")).data, { chats: [] });
  expectError(await get(chat, editor), 404, "not_found");
  const stream = await subscribe(app, chat, owner, 0);
  async function writeDraft(clientId, text) {
    const sent = await post(chat + "/messages", { clientId, text: "仅在个人工作台可见的要求" });
    assert.equal(sent.status, 201);
    const request = await upstream.next();
    request.write(text);
    request.done();
    return (await finalOf(stream, sent.data.aiMessage.id)).data.id;
  }
  const draft = await writeDraft("private-origin", "# 野餐日程\n\n14:00 草坪集合");
  const first = { draftId: draft, clientId: "publish-first" };
  assert.deepEqual((await get(room + "/stage", viewer)).data.works, []);
  expectError(await post(room + "/works", first, editor), 404, "not_found");
  expectError(await post(room + "/works", first, viewer), 403, "forbidden");
  const foreign = await createRoom(app, owner, "其他房间");
  expectError(await post(foreign + "/works", first), 404, "not_found");
  const published = await post(room + "/works", first);
  assert.equal(published.status, 201);
  const firstId = published.data.id;
  const replay = await post(room + "/works", first);
  assert.equal(replay.status, 200);
  assert.equal(replay.data.id, firstId);
  assert.equal((await post(room + "/confirmations", { messageId: firstId, expectedHeadVersionId: null, clientId: "adopt-manual-root" })).status, 204);
  const second = await writeDraft("private-update", "# 野餐日程\n\n16:00 草坪集合");
  const proposal = await post(room + "/works", { draftId: second, baseId: firstId, clientId: "publish-next" });
  assert.equal(proposal.status, 201);
  const snapshot = (await get(room + "/stage", viewer)).data;
  assert.deepEqual(snapshot.works.map(({ id, title, preview, adopted }) => ({ id, title, preview, adopted })), [
    { id: firstId, title: "野餐日程", preview: "14:00 草坪集合", adopted: true },
    { id: proposal.data.id, title: "野餐日程", preview: "16:00 草坪集合", adopted: false },
  ]);
  const history = await get(room, viewer);
  assert.doesNotMatch(JSON.stringify(history.data.messages), /仅在个人工作台/);
  assert.equal(history.data.messages.filter(message => message.event === "work.submitted").length, 2);
  assert.equal((await get(room + "/operations", viewer)).data.operations[0].kind, "submit");
  await stream.close();
  await app.stop();
  await app.start();
  assert.equal((await get(room + "/workbench")).data.chat.id, chatId);
  assert.equal((await get(room + "/stage", viewer)).data.works.length, 2);
});

test("直接编辑同步段落和行号，私下编辑在发布前隔离，保存版本可安全重试", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "阿峰");
  const call = (suffix, method = "GET", body, user = owner) => app.call(room + suffix, method, body, user.cookie);
  const original = "# 周末野餐\n\n## 日程\n14:00 集合\n\n## 分工\n阿周带野餐垫";
  const text = original.replace("14:00", "16:00");
  expectError(await call("/works", "POST", { clientId: "private-copy", text }), 404, "not_found");
  assert.equal((await call("/workbench", "POST", {})).status, 200);
  const created = await call("/works", "POST", { clientId: "private-copy", text: original });
  assert.equal(created.status, 201);
  const baseId = created.data.id;
  const after = (await call("")).data.rev;
  const stream = await app.events(room + `/events?after=${after}&workEdits=1`, viewer.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  assert.deepEqual(await stream.next(), { event: "work-edits", data: [] });
  assert.equal((await stream.next()).event, "auto");

  const id = "editor-session";
  const start = await call("/live-edits", "POST", { id, baseId });
  assert.equal(start.status, 200);
  assert.equal((await stream.next()).data.edit.author, "小林");
  expectError(await call("/live-edits", "POST", { id: "editor-conflict", baseId }, editor), 409, "work_edit_busy");
  expectError(await call("/live-edits", "POST", { id: "viewer-session", baseId }, viewer), 403, "forbidden");
  const href = "/live-edits/" + id;
  const patch = { text, cursor: text.indexOf("16:00"), revision: 2 };
  expectError(await call(href, "PATCH", patch, editor), 409, "work_edit_expired");
  assert.equal((await call(href, "PATCH", patch)).status, 204);
  const changed = await stream.next();
  assert.equal(changed.event, "work-edit");
  assert.equal(changed.data.edit.section, "日程");
  assert.equal(changed.data.edit.line, 4);
  assert.match(changed.data.edit.preview, /16:00 集合/);
  assert.equal((await call(href, "PATCH", { ...patch, text: original, revision: 1 })).status, 204);
  const joinedLate = await app.events(room + `/events?after=${after}&workEdits=1`, editor.cookie);
  await joinedLate.next();
  assert.match((await joinedLate.next()).data[0].preview, /16:00 集合/);
  assert.equal((await call("/works/" + baseId, "GET", undefined, viewer)).data.text, original);

  const input = { text, clientId: "publish-live-edit" };
  const published = await call(href + "/publish", "POST", input);
  assert.equal(published.status, 201);
  assert.deepEqual((await call(href + "/publish", "POST", input)).data, published.data);
  const updated = (await call("/works/" + published.data.id, "GET", undefined, viewer)).data;
  assert.equal(updated.text, text);
  assert.equal(updated.baseId, baseId);
  assert.equal((await waitFor(stream, frame => frame.event === "work-edit")).data.edit, null);
  expectError(await call(href, "PATCH", patch), 409, "work_edit_expired");
  await Promise.all([stream.close(), joinedLate.close()]);
});

test("AI 组装房间历史和指定技能，向所有成员合并推送文本，重连带快照", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, { ...up.env, COCRAFT_ROOM_AI_CONCURRENCY_MAX: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"),
    "---\nname: planning\ndescription: 制定计划\n---\n保留原话并列出分歧。\n");
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "讨论室");
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const observer = await register(app, await createInvite(app, room, owner, "viewer"), "安安");
  const agent = await app.call("/api/admin/room-agent", "PUT", {
    source: "default", replyMode: "mention", cooldownSeconds: 30, disabledSkills: [],
    instructions: "务必给出推荐理由。", temperature: 0.3, maxOutputTokens: 900,
  }, owner.cookie);
  assert.equal(agent.status, 200);
  const streams = await Promise.all([owner, editor, observer].map(person => subscribe(app, room, person, 3)));
  const first = await app.call(room + "/messages", "POST", { clientId: "ordinary-1", text: "可以比较读书会和写作活动吗？" }, owner.cookie);
  assert.equal(first.status, 201);
  const submitted = await app.call(room + "/messages", "POST", { clientId: "ask-ai-plan", text: "@CoCraft AI 比较两个方案" }, editor.cookie);
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const { message, aiMessage } = submitted.data;
  assert.equal(message.askAi, true);
  assert.equal(message.skill, "auto");
  assert.equal(aiMessage.status, "streaming");
  assert.equal(aiMessage.seq, 6);
  assert.equal(aiMessage.replyTo, message.id);
  assert.equal(aiMessage.author.name, "阿周");
  expectError(await ask(app, room, owner, "ai-busy-test", "同时提问"), 409, "ai_busy");
  assert.equal((await app.call(room + "/messages", "POST", { clientId: "ask-ai-plan", text: "@CoCraft AI 比较两个方案" }, editor.cookie)).status, 200);
  for (const stream of streams) {
    assert.equal((await stream.next()).event, "auto");
    assert.equal((await stream.next()).data.id, first.data.message.id);
    assert.equal((await stream.next()).event, "auto");
    assert.deepEqual(await stream.next(), { id: message.rev, event: "message", data: message });
    assert.deepEqual(await stream.next(), { id: aiMessage.rev, event: "message", data: aiMessage });
  }
  const request = await up.next();
  assert.equal(request.body.model, "studio-chat");
  assert.match(request.system, /讨论室.*小林（房主）、阿周（编辑）、安安（只读）/);
  assert.match(request.system, /保留原话并列出分歧/);
  assert.match(request.system, /务必给出推荐理由/);
  assert.equal(request.body.temperature, 0.3);
  assert.equal(request.body.max_tokens ?? request.body.max_completion_tokens, 900);
  assert.deepEqual(request.input.messages, [
    { role: "user", content: "小林：可以比较读书会和写作活动吗？" },
    { role: "user", content: "阿周（向 CoCraft AI 提问）：比较两个方案" },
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
  assert.deepEqual(await reconnected.next(), { event: "snapshot", data: { id: aiMessage.id, text: "第一段", reasoning: "" } });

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

test("群聊助手可主动回复，操作建议需编辑者确认，重复确认只执行一次", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, { ...up.env, COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "野餐");
  const editor = await register(app, await createInvite(app, room, owner), "小周");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听");
  const get = path => app.call(room + path, "GET", undefined, owner.cookie);
  const post = (path, value, user = owner) => app.call(room + path, "POST", value, user.cookie);
  const stream = await subscribe(app, room, viewer, (await get("")).data.rev);
  const question = await post("/messages", { clientId: "open-question", text: "大家觉得怎么安排野餐？" });
  assert.equal(question.data.aiMessage, null);

  const upstream = await up.next();
  assert.equal(upstream.body.model, "studio-chat");
  assert.match(upstream.system, /主动参与/);
  assert.deepEqual(upstream.input.messages.at(-1), { role: "user", content: "小林：大家觉得怎么安排野餐？" });
  const automatic = (await waitFor(stream, frame => frame.event === "message" && frame.data.data?.automatic)).data;
  upstream.chunk({ role: "assistant", reasoning_content: "room-reasoning-fixture" });
  upstream.write("建议先定一份流程表。\n@@CO");
  assert.equal((await deltaOf(stream, automatic.id)).data.text, "建议先定一份流程表。");
  upstream.write('CRAFT_ACTION {"kind":"generate","text":"写一份周末野餐流程表"}');
  upstream.done();
  const proposed = (await finalOf(stream, automatic.id)).data;
  assert.equal(proposed.data.reasoningStarted, undefined);
  assert.equal(proposed.text, "建议先定一份流程表。");
  assert.deepEqual(proposed.data.proposal, { kind: "generate", text: "写一份周末野餐流程表" });
  assert.deepEqual((await get("/operations")).data.operations, []);
  const approve = user => post("/ai-proposals/approve", { messageId: proposed.id }, user);
  expectError(await approve(viewer), 403, "forbidden");
  const both = await Promise.all([approve(owner), approve(editor)]);
  assert.deepEqual(both.map(result => result.status).sort(), [200, 202]);
  assert.deepEqual(both[0].data.message.data.approval, both[1].data.message.data.approval);
  const approval = (await waitFor(stream, frame => frame.event === "message" && frame.data.data?.approval)).data;
  assert.deepEqual(approval, both[0].data.message);
  const operation = await up.next();
  assert.equal(operation.body.model, "studio-chat");
  assert.deepEqual(operation.input, { request: "写一份周末野餐流程表", source: proposed.text });
  const { operations: [running] } = (await get("/operations")).data;
  operation.write("# 野餐流程表\n\n- 14:00 集合");
  operation.done();
  await finalOf(stream, running.id);
  assert.equal((await get("/operations")).data.operations.length, 1);
  const { works } = (await get("/stage")).data;
  assert.equal(works.length, 1);
  assert.equal(works[0].adopted, false);

  const explicit = await post("/messages", { clientId: "request-change", text: "小周说 @CoCraft AI，集合时间改成几点？" });
  const revision = await up.next();
  assert.deepEqual(revision.input.works, [{ id: works[0].id, title: "写一份周末野餐流程表" }]);
  revision.write(`可以改到 15:00。\n@@COCRAFT_ACTION ${JSON.stringify({ kind: "revise", text: "改到 15:00", baseId: works[0].id })}`);
  revision.done();
  const update = (await finalOf(stream, explicit.data.aiMessage.id)).data;
  assert.equal(update.data.proposal.baseId, works[0].id);
  assert.equal((await get("/operations")).data.operations.length, 1);
  await stream.close();
});

test("个人对话自动技能超过 6000 字符走工具流程，第二步收到正文且关闭工具", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  const instructions = "保留成员原话并列出分歧。";
  await writeSkill(app, { name: "planning", description: "制定计划", body: instructions.padEnd(6001, "计") });
  await app.start();
  const owner = await app.setup();
  const { data: { chat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const room = "/api/rooms/" + chat.id;
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-plan-test", "使用最合适的技能", "auto");
  const first = await up.next();
  assert.equal(first.body.tools[0].function.name, "load_skill");
  assert.match(first.body.messages[0].content, /planning — 制定计划/);
  assert.doesNotMatch(first.body.messages[0].content, /保留成员原话/);
  // 真实模型常在调用工具前先说一句话，这句话不能进入对话。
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
  assert.equal(up.requestCount, 2);
  await stream.close();
});
test("技能停用只作用于当前账号，自动选择排除停用项，默认技能参与实际回复", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"),
    "---\nname: planning\ndescription: 制定计划\n---\n把目标写成步骤。\n");
  await app.start();
  const owner = await app.setup();
  const publicRoom = await createRoom(app, owner);
  const { data: { chat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const room = "/api/rooms/" + chat.id;
  const editor = await register(app, await createInvite(app, publicRoom, owner), "阿周");
  const stream = await subscribe(app, room, owner, 0);
  const settings = (disabled, defaultSkill) => app.call("/api/me/skills", "PUT", { disabled, defaultSkill }, owner.cookie);
  expectError(await settings(["planning"], "planning"), 400, "invalid_input");
  assert.equal((await settings(["planning"], null)).status, 200);
  const getPreferences = async user => (await app.call("/api/me", "GET", undefined, user.cookie)).data.me.skillPreferences;
  assert.deepEqual(await getPreferences(owner), { disabled: ["planning"], defaultSkill: null });
  assert.deepEqual(await getPreferences(editor), { disabled: [], defaultSkill: null });
  expectError(await ask(app, room, owner, "disabled-skill-1", "手动使用停用技能", "planning"), 400, "invalid_input");

  const automatic = await ask(app, room, owner, "disabled-skill-2", "自动选择", "auto");
  assert.equal(automatic.status, 201);
  const first = await up.next();
  assert.equal(first.body.tools, undefined);
  assert.doesNotMatch(first.system, /制定计划/);
  first.write("普通回复");
  first.done();
  await finalOf(stream, automatic.data.aiMessage.id);

  assert.equal((await settings([], "planning")).status, 200);
  const explicitDefault = await ask(app, room, owner, "default-skill-1", "新任务");
  assert.equal(explicitDefault.data.message.skill, "planning");
  const second = await up.next();
  assert.match(second.system, /把目标写成步骤/);
  second.write("分步回复");
  second.done();
  await finalOf(stream, explicitDefault.data.aiMessage.id);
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
  const { data: { chat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const room = "/api/rooms/" + chat.id;
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-direct-1", "周六几点集合？", "auto");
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
  assert.doesNotMatch(JSON.stringify(later.input.messages), /重试上下文不能含这条/);
  assert.match(later.input.messages.at(-1).content, /提问人（向 CoCraft AI 提问）：需要停止的回答/);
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
    ...up.env, COCRAFT_DAILY_LIMIT: "2", COCRAFT_DAILY_TOTAL_LIMIT: "2", COCRAFT_AI_CONCURRENCY: "1",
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

test("同房间并发回复各自流式完成，房间和全站上限分别生效", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, { ...up.env, COCRAFT_AI_CONCURRENCY: "3" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const otherRoom = await createRoom(app, owner, "第二个房间");
  const get = () => app.call(room, "GET", undefined, owner.cookie);
  const { aiConcurrency, rev } = (await get()).data;
  assert.equal(aiConcurrency, 3);
  const stream = await subscribe(app, room, owner, rev);

  const posted = await Promise.all(Array.from({ length: aiConcurrency + 1 }, (_, index) =>
    ask(app, room, owner, `parallel-ask-${index}`, `并发提问 ${index}`)));
  const active = posted.filter(item => item.status === 201).map(item => item.data)
    .sort((left, right) => left.message.seq - right.message.seq);
  assert.equal(active.length, aiConcurrency);
  const extra = posted.find(item => item.status !== 201);
  expectError(extra, 409, "ai_busy");
  assert.equal(extra.data.error.message, "房间里已有 3 个 AI 回答在进行，请稍后再试");
  expectError(await ask(app, otherRoom, owner, "global-busy", "全站并发已满"), 503, "ai_capacity");
  expectError(await app.call(room + "/notes", "POST", { clientId: "parallel-notes" }, owner.cookie), 409, "ai_busy");

  const running = [];
  for (const _ of active) {
    const request = await up.next();
    const asked = active.find(({ message }) => request.input.messages.at(-1).content.endsWith(message.text));
    assert.ok(asked);
    assert.deepEqual(request.input.messages, active.filter(item => item.message.seq <= asked.message.seq)
      .map(({ message }) => ({
        role: "user", content: (message.id === asked.message.id ? "房主（向 CoCraft AI 提问）：" : "房主：") + message.text,
      })));
    const id = asked.aiMessage.id;
    const prefix = `正在回答 ${asked.message.text}`;
    request.write(prefix);
    assert.equal((await deltaOf(stream, id)).data.text, prefix);
    running.push({ request, id, prefix });
  }
  const { messages, rev: latestRev } = (await get()).data;
  const live = Object.fromEntries(messages.filter(item => item.status === "streaming")
    .map(({ id, text }) => [id, text]));
  assert.deepEqual(live, Object.fromEntries(running.map(({ id, prefix }) => [id, prefix])));
  const reconnected = await subscribe(app, room, owner, latestRev);
  for (const { aiMessage } of active) {
    const frame = await waitFor(reconnected, item => item.event === "snapshot");
    assert.deepEqual(frame.data, { id: aiMessage.id, text: live[aiMessage.id], reasoning: "" });
  }
  await reconnected.close();

  for (const { request, id, prefix } of running.reverse()) {
    request.write("，已完成。");
    request.done();
    const { data } = await finalOf(stream, id);
    assert.equal(data.status, "done");
    assert.equal(data.text, prefix + "，已完成。");
  }
  assert.equal((await get()).data.messages.filter(item => item.status === "done").length, aiConcurrency);
  await stream.close();
});

test("并发时按回复停止和重试，降低房间上限只限制后续任务", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const get = () => app.call(room, "GET", undefined, owner.cookie);
  const stream = await subscribe(app, room, owner, (await get()).data.rev);
  const first = await ask(app, room, editor, "parallel-first", "需要停止的回复");
  assert.equal(first.status, 201);
  const firstId = first.data.aiMessage.id;
  const firstModel = await up.next();
  const second = await ask(app, room, owner, "parallel-second", "保持生成的回复");
  assert.equal(second.status, 201);
  const two = second.data.aiMessage;
  const secondModel = await up.next();

  const setLimit = aiConcurrency => app.call(room, "PATCH", { aiConcurrency }, owner.cookie);
  assert.equal((await setLimit(1)).status, 200);
  const busy = await ask(app, room, owner, "parallel-third", "当前上限已满");
  expectError(busy, 409, "ai_busy");
  assert.equal(busy.data.error.message, "房间里已有 2 个 AI 回答在进行，请稍后再试");
  expectError(await operate(app, room, owner, two, "retry"), 409, "cannot_retry");
  expectError(await operate(app, room, editor, two, "stop"), 403, "forbidden");
  firstModel.write("保留这段");
  await deltaOf(stream, firstId);
  const firstAi = first.data.aiMessage;
  assert.equal((await operate(app, room, editor, firstAi, "stop")).status, 202);
  const stopped = (await finalOf(stream, firstId)).data;
  assert.equal(stopped.status, "stopped");
  assert.equal(stopped.text, "保留这段");
  await bounded(firstModel.closed, "停止后上游仍连接");
  assert.equal((await get()).data.messages.find(item => item.id === two.id).status, "streaming");
  expectError(await operate(app, room, editor, firstAi, "retry"), 409, "ai_busy");

  assert.equal((await setLimit(2)).status, 200);
  const retry = await operate(app, room, editor, firstAi, "retry");
  assert.equal(retry.status, 201);
  assert.equal(retry.data.aiMessage.replyTo, firstAi.replyTo);
  const retryModel = await up.next();
  assert.doesNotMatch(JSON.stringify(retryModel.input), /保持生成的回复/);
  secondModel.write("第二条完成");
  secondModel.done();
  assert.equal((await finalOf(stream, two.id)).data.text, "第二条完成");
  retryModel.write("重试完成");
  retryModel.done();
  assert.equal((await finalOf(stream, retry.data.aiMessage.id)).data.text, "重试完成");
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

test("公开回复流式推送思考与正文，重连恢复思考，后续上下文只含正文", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "讨论室");
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const streams = await Promise.all([owner, editor].map(person => subscribe(app, room, person, 2)));
  const submitted = await app.call(room + "/messages", "POST",
    { clientId: "ask-think", text: "@CoCraft AI 比较两个方案" }, editor.cookie);
  assert.equal(submitted.status, 201, JSON.stringify(submitted.data));
  const { message, aiMessage } = submitted.data;
  assert.equal(message.reasoning, "");
  assert.equal(message.reasoningMs, null);
  assert.equal(aiMessage.reasoning, "");
  assert.equal(aiMessage.reasoningMs, null);
  for (const stream of streams) {
    assert.equal((await stream.next()).event, "auto");
    assert.deepEqual(await stream.next(), { id: message.rev, event: "message", data: message });
    assert.deepEqual(await stream.next(), { id: aiMessage.rev, event: "message", data: aiMessage });
  }
  const request = await up.next();
  request.chunk({ reasoning: "先比较" });
  request.chunk({ reasoning_content: "两个方案。" });
  const reasoning = "先比较两个方案。";
  for (const stream of streams) assert.deepEqual(await reasoningOf(stream, aiMessage.id), {
    event: "reasoning", data: { id: aiMessage.id, text: reasoning },
  });
  assert.equal(app.withDatabase(db => db.prepare("SELECT has_text FROM ai_pending_usage").get().has_text), 1);
  const reconnected = await subscribe(app, room, editor, message.rev);
  assert.deepEqual(await reconnected.next(), { id: aiMessage.rev, event: "message", data: { ...aiMessage, reasoning } });
  assert.deepEqual(await reconnected.next(), { event: "snapshot", data: { id: aiMessage.id, text: "", reasoning } });

  const all = [...streams, reconnected];
  request.write("第一段");
  for (const stream of all) assert.deepEqual(await deltaOf(stream, aiMessage.id),
    { event: "delta", data: { id: aiMessage.id, text: "第一段" } });
  const latest = await app.call(room, "GET", undefined, owner.cookie);
  const streaming = latest.data.messages.at(-1);
  assert.equal(streaming.text, "第一段");
  assert.equal(streaming.reasoning, reasoning);
  assert.ok(Number.isInteger(streaming.reasoningMs) && streaming.reasoningMs > 0);
  const persisted = () => app.withDatabase(db =>
    db.prepare("SELECT text, reasoning, reasoning_ms FROM messages WHERE id = ?").get(aiMessage.id));
  assert.deepEqual({ ...persisted() }, { text: "", reasoning: "", reasoning_ms: null });
  request.done();
  const finals = await Promise.all(all.map(stream => finalOf(stream, aiMessage.id)));
  for (const final of finals) {
    assert.equal(final.data.status, "done");
    assert.equal(final.data.text, "第一段");
    assert.equal(final.data.reasoning, reasoning);
    assert.equal(final.data.reasoningMs, streaming.reasoningMs);
  }
  assert.deepEqual({ ...persisted() }, { text: "第一段", reasoning, reasoning_ms: streaming.reasoningMs });
  assert.equal(await usage(app, editor), 1);
  await Promise.all(all.map(stream => stream.close()));

  const followUp = await app.call(room + "/messages", "POST",
    { clientId: "reasoning-follow-up", text: "@CoCraft AI 接着给一个建议" }, editor.cookie);
  const next = await up.next();
  assert.match(JSON.stringify(next.input.messages), /第一段/);
  assert.doesNotMatch(JSON.stringify(next.body), /先比较两个方案|reasoning(?:_content)?/);
  next.write("给出一个建议。");
  next.done();
  const finalStream = await subscribe(app, room, editor, followUp.data.message.rev);
  const withoutReasoning = (await finalOf(finalStream, followUp.data.aiMessage.id)).data;
  assert.equal(withoutReasoning.reasoning, "");
  assert.equal(withoutReasoning.reasoningMs, null);
  await finalStream.close();
});

test("个人对话自动技能正文共 6000 个字符时，只请求一次并传入完整技能", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  const planning = { name: "planning", description: "制定计划", body: "保留成员原话并列出分歧。" };
  const summary = { name: "summary", description: "总结会议", body: "列出待办事项和负责成员。" };
  summary.body += "🧭".repeat(6000 - Array.from(planning.body + summary.body).length);
  await writeSkill(app, planning);
  await writeSkill(app, summary);
  await app.start();
  const owner = await app.setup();
  const { data: { chat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const room = "/api/rooms/" + chat.id;
  const stream = await subscribe(app, room, owner, 1);
  const { data } = await ask(app, room, owner, "auto-inline", "整理讨论中决定的后续任务", "auto");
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

test("思考阶段停止会保留思考和已用额度", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data: { aiMessage } } = await ask(app, room, owner, "stop-reasoning", "@CoCraft AI 请先列出可行做法");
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

test("只有思考的回复按 32000 字符截断保存且计入额度", { timeout: 12_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const stream = await subscribe(app, room, owner, 1);
  const { data: { aiMessage } } = await ask(app, room, owner, "think-only-reply", "@CoCraft AI 只有思考的回复");
  const thinking = await up.next();
  const prefix = "思".repeat(31_999);
  thinking.chunk({ reasoning: prefix });
  thinking.chunk({ reasoning_content: "🔍超出上限" });
  thinking.chunk({ reasoning: "继续思考" });
  thinking.done();
  const thinkingOnly = (await finalOf(stream, aiMessage.id)).data;
  assert.equal(thinkingOnly.status, "failed");
  assert.equal(thinkingOnly.error.code, "empty_reply");
  assert.equal(thinkingOnly.text, "");
  assert.equal(thinkingOnly.reasoning, prefix + "🔍");
  assert.equal(thinkingOnly.reasoningMs, null);
  assert.equal(await usage(app, owner), 1);
  await stream.close();
});

test("重启恢复中断的回复，已经生成思考的回复计入额度", { timeout: 15_000 }, async t => {
  const up = await fakeUpstream(t);
  const app = await hosted(t, up.env);
  await app.start();
  const owner = await app.setup();
  const firstRoom = await createRoom(app, owner);
  const secondRoom = await createRoom(app, owner, "另一个测试房间");
  const stream = await subscribe(app, secondRoom, owner, 1);
  const one = (await ask(app, firstRoom, owner, "interrupted-empty", "@CoCraft AI 等待第一段文本")).data;
  const first = await up.next();
  const two = (await ask(app, secondRoom, owner, "interrupted-partial", "@CoCraft AI 已经生成一部分")).data;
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

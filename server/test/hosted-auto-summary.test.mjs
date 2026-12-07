import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { likelyRelevant } from "../src/hosted/auto-summary.mjs";
import { autoSummaryMarker } from "../src/hosted/auto-patch-editor.mjs";
import { readConfig } from "../src/hosted/config.mjs";
import { quotaClock } from "../src/hosted/models.mjs";
import { createInvite, createRoom, expectError, hosted, register, testSecret } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const call = (app, room, user, path = "", method = "GET", data) =>
  app.call(room + path, method, data, user.cookie);
const roomId = room => room.split("/").at(-1);

async function chat(app, room, user, clientId, text, askAi = false) {
  const result = await call(app, room, user, "/messages", "POST", { clientId, text, askAi });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data;
}

async function subscribe(app, room, user) {
  const { data: before } = await call(app, room, user);
  const stream = await app.events(room + "/events?after=" + before.rev, user.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  assert.deepEqual(await stream.next(), { event: "auto", data: before.auto });
  return stream;
}

async function through(stream, match) {
  const frames = [];
  while (frames.length < 100) {
    const frame = await stream.next();
    assert.ok(frame, "实时连接提前关闭");
    frames.push(frame);
    if (match(frame)) return frames;
  }
  assert.fail("没有收到预期事件");
}

async function done(stream, outcome) {
  const frames = await through(stream, frame => frame.event === "auto.done");
  const last = frames.at(-1);
  assert.equal(last.data.outcome, outcome);
  assert.equal("id" in last, false);
  return frames;
}

function context(request, name) {
  assert.ok(request.system.startsWith(autoSummaryMarker), request.system);
  const prefix = name + "（JSON）\n";
  const message = request.body.messages.find(m => m.role === "user" && m.content.startsWith(prefix));
  assert.ok(message);
  return JSON.parse(message.content.slice(prefix.length));
}

function usage(app, room) {
  return app.withDatabase(db => db.prepare("SELECT day, count FROM auto_usage WHERE room_id = ? ORDER BY day")
    .all(roomId(room)).map(row => ({ ...row })));
}

function roomRow(app, room) {
  return app.withDatabase(db => db.prepare("SELECT auto_seq, auto_enabled FROM rooms WHERE id = ?").get(roomId(room)));
}

async function fixture(t, env = {}) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, COCRAFT_AUTO_BATCH_SIZE: "1", ...env });
  await app.start();
  const owner = await app.setup("阿王");
  const room = await createRoom(app, owner, "上海出行");
  return { app, upstream, owner, room };
}

test("AI 总结配置兼容旧前缀，likelyRelevant 只标记像安排的聊天", () => {
  const defaults = readConfig({ COCRAFT_SECRET: testSecret });
  assert.deepEqual([defaults.autoIdleMs, defaults.autoMaxWaitMs, defaults.autoBatchSize, defaults.autoDailyLimit, defaults.autoReasoningEffort],
    [1500, 10000, 6, 150, undefined]);
  const config = readConfig({
    COCRAFT_SECRET: testSecret, WE_FAMILY_AUTO_IDLE_MS: "20", COCRAFT_AUTO_IDLE_MS: "30",
    WE_FAMILY_AUTO_REASONING_EFFORT: "high", WE_FAMILY_AUTO_DAILY_LIMIT: "0",
  });
  assert.equal(config.autoIdleMs, 30);
  assert.equal(config.autoReasoningEffort, "high");
  assert.equal(config.autoDailyLimit, 0);
  assert.throws(() => readConfig({ COCRAFT_SECRET: testSecret, COCRAFT_AUTO_REASONING_EFFORT: "max" }), /AUTO_REASONING_EFFORT/);
  for (const text of ["今 天 一 起", "星期四碰头", "给一百元和两张票", "讨论 AA 费用", "推迟半点"]) assert.equal(likelyRelevant(text), true);
  for (const text of ["好呀", "九 点", "哈哈笑死了", "😀😀😀"]) assert.equal(likelyRelevant(text), false);
});

test("v9 迁移跳过旧聊天，重复迁移保留游标、开关和次数", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room } = await fixture(t, { COCRAFT_AUTO_DAILY_LIMIT: "0" });
  const old = await chat(app, room, owner, "old-version", "原来讨论周五在北站集合");
  await app.stop();
  app.withDatabase(db => db.exec(`
    ALTER TABLE rooms DROP COLUMN auto_seq;
    ALTER TABLE rooms DROP COLUMN auto_enabled;
    DROP TABLE auto_usage;
    PRAGMA user_version = 8;
  `));
  app.env.COCRAFT_AUTO_DAILY_LIMIT = "150";
  await app.start();
  assert.equal(roomRow(app, room).auto_seq, old.message.seq);
  assert.equal(roomRow(app, room).auto_enabled, 1);
  const stream = await subscribe(app, room, owner);
  const fresh = await chat(app, room, owner, "new-version", "周六改到虹桥站集合");
  const request = await upstream.next();
  assert.deepEqual(context(request, "新消息").map(row => row.text), [fresh.message.text]);
  assert.deepEqual(context(request, "已整理的聊天背景").map(row => row.text), [old.message.text]);
  request.tools(["submit", { no_change: "测试结束" }]);
  await done(stream, "no_change");
  assert.equal(roomRow(app, room).auto_seq, fresh.message.seq);
  const toggled = await call(app, room, owner, "/auto", "PUT", { enabled: false });
  assert.equal(toggled.status, 200);
  await call(app, room, owner, "", "PATCH", { name: "迁移后的房间" });
  await app.stop();
  app.withDatabase(db => db.exec("PRAGMA user_version = 8;"));
  await app.start();
  assert.equal(roomRow(app, room).auto_seq, fresh.message.seq);
  assert.equal(roomRow(app, room).auto_enabled, 0);
  assert.equal(usage(app, room)[0].count, 1);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), 10);
});

test("AI 总结满足空闲时间、最长等待或批量阈值后启动", { timeout: 12_000 }, async t => {
  for (const scenario of [
    { name: "空闲", idle: 350, max: 9000, size: 6, count: 2, wait: 350 },
    { name: "最长等待", idle: 9000, max: 160, size: 6, count: 1, wait: 160 },
    { name: "条数", idle: 9000, max: 9000, size: 3, count: 3, wait: 0 },
  ]) {
    await t.test(scenario.name, async subtest => {
      const { app, upstream, owner, room } = await fixture(subtest, {
        COCRAFT_AUTO_IDLE_MS: String(scenario.idle),
        COCRAFT_AUTO_MAX_WAIT_MS: String(scenario.max),
        COCRAFT_AUTO_BATCH_SIZE: String(scenario.size),
      });
      const stream = await subscribe(app, room, owner);
      const batch = [];
      for (let i = 0; i < scenario.count; i++) {
        if (i) await delay(40);
        const { message } = await chat(app, room, owner, "debounce-" + i, `明天第 ${i} 组集合`);
        batch.push(message);
      }
      const request = await upstream.next();
      const { name, at } = context(request, "新消息")[0];
      assert.equal(name, "阿王");
      assert.ok(at);
      assert.deepEqual(context(request, "新消息").map(row => row.text), batch.map(message => message.text));
      assert.ok(request.receivedAt >= Date.parse(batch.at(-1).createdAt) + scenario.wait - 5);
      request.tools(["submit", { no_change: "只测试调度" }]);
      assert.deepEqual((await done(stream, "no_change")).at(-1).data.messageIds, batch.map(message => message.id));
      assert.equal(upstream.requestCount, 1);
    });
  }
});

test("预筛推进游标，长闲聊照常判断，房间次数按配置日期独立计费", { timeout: 12_000 }, async t => {
  const timeZone = "Pacific/Honolulu";
  const { app, upstream, owner, room } = await fixture(t, {
    COCRAFT_AUTO_DAILY_LIMIT: "1", COCRAFT_DAILY_LIMIT: "0", COCRAFT_TIMEZONE: timeZone,
  });
  const stream = await subscribe(app, room, owner);
  const day = quotaClock(timeZone).dayAt(Date.now());
  const short = await chat(app, room, owner, "short-msg", "好\u3000啊");
  const skipped = await through(stream, frame => frame.event === "auto" && frame.data.status === "idle");
  assert.deepEqual(skipped.map(frame => frame.event), ["message", "auto", "auto"]);
  assert.deepEqual(skipped[1].data.messageIds, [short.message.id]);
  assert.equal(skipped[1].data.likely, false);
  assert.equal(roomRow(app, room).auto_seq, short.message.seq);
  assert.deepEqual(usage(app, room), []);
  assert.equal(upstream.requestCount, 0);
  app.withDatabase(db => db.prepare("INSERT INTO auto_usage VALUES (?, ?, 1)").run(roomId(room), "2000-01-01"));

  const long = await chat(app, room, owner, "long-chat", "哈哈笑死了");
  const request = await upstream.next();
  assert.deepEqual(context(request, "新消息").map(row => row.text), [long.message.text]);
  request.write('```json\n{"no_change":"是随口聊天"}\n```');
  request.done();
  const frames = await done(stream, "no_change");
  assert.equal(frames.find(frame => frame.event === "auto" && frame.data.phase === "waiting").data.likely, false);
  assert.equal(roomRow(app, room).auto_seq, long.message.seq);
  const limit = (await through(stream, frame => frame.event === "auto" && frame.data.status === "limit")).at(-1).data;
  assert.equal(limit.enabled, true);
  assert.deepEqual(limit.messageIds, []);
  assert.deepEqual(usage(app, room), [{ day: "2000-01-01", count: 1 }, { day, count: 1 }]);
  assert.equal((await app.call("/api/me", "GET", undefined, owner.cookie)).data.me.model.quota.used, 0);
  await chat(app, room, owner, "after-max", "明天上午九点集合");
  assert.equal((await call(app, room, owner)).data.auto.status, "limit");
  assert.equal(upstream.requestCount, 1);
  assert.equal(roomRow(app, room).auto_seq, long.message.seq);
});

test("AI 总结推送阶段和稳定的流式预览，先落版本与时间线再推完成", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room } = await fixture(t, { WE_FAMILY_AUTO_REASONING_EFFORT: "low" });
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "访客");
  const stream = await subscribe(app, room, viewer);
  const { message } = await chat(app, room, editor, "meeting-place", "明天九点虹桥站集合");
  assert.deepEqual(await stream.next(), { event: "message", id: message.rev, data: message });
  assert.deepEqual(await stream.next(), { event: "auto", data: {
    enabled: true, status: "pending", phase: "waiting", messageIds: [message.id],
    likely: true, startedAt: null, workId: null,
  } });
  const reading = await stream.next();
  assert.equal(reading.event, "auto");
  assert.equal(reading.data.phase, "reading");
  assert.equal(reading.data.status, "working");
  assert.ok(Number.isFinite(Date.parse(reading.data.startedAt)));
  const request = await upstream.next();
  assert.equal(request.body.reasoning_effort, "low");
  assert.equal(request.body.tools[0].function.name, "submit");
  assert.equal(context(request, "当前方案"), null);
  assert.deepEqual(context(request, "新消息").map(row => row.name), ["阿周"]);
  request.chunk({ reasoning_content: "先读聊天" });
  assert.deepEqual(await stream.next(), { event: "auto", data: { ...reading.data, phase: "thinking" } });
  request.toolInput('{"title":"上海行程","ops":[{"op":"insert","text":"9 点', "submit");
  assert.deepEqual(await stream.next(), { event: "auto", data: { ...reading.data, phase: "writing" } });
  const first = await stream.next();
  const firstAt = performance.now();
  const id = "P0000001";
  assert.deepEqual(first, { event: "auto.preview", data: {
    workId: null, title: "上海行程", typingId: id, blocks: [{ id, text: "9 点", state: "new" }],
  } });
  request.toolInput("虹桥站");
  request.toolInput("集合");
  const second = await stream.next();
  assert.ok(performance.now() - firstAt >= 115, "预览推送过密");
  assert.deepEqual(second, { ...first, data: { ...first.data, blocks: [{ id, text: "9 点虹桥站集合", state: "new" }] } });
  request.toolInput('"}],"summary":"记录集合安排"}');
  request.done("tool_calls");
  const committed = await done(stream, "changed");
  assert.deepEqual(committed.map(frame => frame.event), ["message", "message", "message", "auto.done"]);
  const [trigger, version, timeline, end] = committed.map(frame => frame.data);
  assert.equal(trigger.kind, "user");
  assert.equal(trigger.purpose, "operation");
  assert.equal(trigger.author.id, owner.data.me.id);
  assert.deepEqual(trigger.data, { origin: "auto", sourceMessages: [message.id], summary: "记录集合安排" });
  assert.equal(version.status, "done");
  assert.equal(version.purpose, "operation");
  assert.equal(version.replyTo, trigger.id);
  assert.equal(version.text, "# 上海行程\n\n9 点虹桥站集合");
  assert.equal(timeline.kind, "system");
  assert.equal(timeline.event, "work.auto");
  assert.equal(timeline.replyTo, version.id);
  assert.equal(timeline.text, "CoCraft AI 把 1 条聊天总结进「上海行程」：记录集合安排");
  assert.deepEqual(timeline.data, { sourceMessages: [message.id], previousAdoptedId: null, title: "上海行程", summary: "记录集合安排" });
  assert.deepEqual(end, { messageIds: [message.id], outcome: "changed", versionId: version.id, title: "上海行程", summary: "记录集合安排" });
  const selection = app.withDatabase(db => db.prepare("SELECT message_id, work_root, confirmed_by FROM room_confirmations").get());
  assert.deepEqual({ ...selection }, { message_id: version.id, work_root: version.id, confirmed_by: owner.data.me.id });
  assert.equal(roomRow(app, room).auto_seq, message.seq);
  assert.equal((await call(app, room, viewer)).data.messages.at(-1).id, timeline.id);

  const replay = await app.events(room + "/events?after=" + message.rev, viewer.cookie);
  assert.deepEqual(await replay.next(), { retry: 3000 });
  for (const frame of committed.slice(0, 3)) assert.deepEqual(await replay.next(), frame);
  assert.equal((await replay.next()).data.status, "idle");
  await replay.close();

  const undo = user => call(app, room, user, "/auto/undo", "POST", { versionId: version.id });
  expectError(await undo(viewer), 403, "forbidden");
  expectError(await undo(editor), 403, "forbidden");
  assert.equal((await undo(owner)).status, 204);
  const undone = (await through(stream, frame => frame.data?.event === "work.auto.undone")).at(-1).data;
  assert.equal(undone.replyTo, version.id);
  assert.equal(undone.text, `${owner.data.me.name} 撤回了 AI 总结的「上海行程」`);
  assert.equal((await call(app, room, viewer, "/works/" + version.id)).data.adopted, false);
  const stale = await undo(owner);
  expectError(stale, 409, "conflict");
  assert.equal(stale.data.error.message, "这一版之后已经有新的改动");
  assert.equal(upstream.requestCount, 1);
});

test("总结期间采用了人工新版，补丁在人工版上重应用并可撤回", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room } = await fixture(t);
  const publish = async (clientId, text, baseId) => {
    const result = await call(app, room, owner, "/works", "POST", { clientId, text, baseId });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.id;
  };
  const adopt = async (messageId, expectedHead = null, replaceStale = false) => {
    assert.equal((await call(app, room, owner, "/confirmations", "POST", { messageId, expectedHeadVersionId: expectedHead, replaceStale, clientId: `adopt-${messageId}` })).status, 204);
  };
  assert.equal((await call(app, room, owner, "/workbench", "POST", {})).status, 200);
  const baseId = await publish("base-work", "# 原稿\n\n地点在上海\n\n集合待定\n\n原来的预算\n\n带身份证");
  await adopt(baseId);
  const stream = await subscribe(app, room, owner);
  const { message } = await chat(app, room, owner, "rebase-msg", "早上 9 点集合，记得带公交卡");
  const request = await upstream.next();
  const base = context(request, "当前方案");
  const [heading, place, time, budget, item] = base.blocks;
  assert.equal(base.title, "原稿");
  const manualText = "# 人工行程\n\n地点在苏州\n\n集合待定\n\n预算每人九百元\n\n带身份证\n\n自备水";
  const manualId = await publish("manual-work", manualText, baseId);
  await adopt(manualId, baseId);
  request.tools(["submit", { title: "AI 行程", summary: "补充出行安排", ops: [
    { op: "replace", id: place.id, text: "带公交卡" },
    { op: "replace", id: time.id, text: "早上 9 点集合" },
    { op: "delete", id: budget.id },
  ] }]);
  const frames = await done(stream, "changed");
  assert.equal(frames.find(frame => frame.data?.phase === "waiting").data.workId, baseId);
  const preview = frames.find(frame => frame.event === "auto.preview").data;
  assert.equal(preview.workId, baseId);
  assert.deepEqual(preview.blocks.map(({ id, state }) => [id, state]), [
    [heading.id, "changed"], [place.id, "changed"], [time.id, "changed"], [budget.id, "removed"], [item.id, "same"],
  ]);
  const timeline = frames.find(frame => frame.data?.event === "work.auto").data;
  assert.equal(timeline.data.previousAdoptedId, manualId);
  assert.equal(timeline.data.title, "人工行程");
  assert.deepEqual(timeline.data.sourceMessages, [message.id]);
  const { versionId } = frames.at(-1).data;
  const version = (await call(app, room, owner, "/works/" + versionId)).data;
  assert.equal(version.baseId, manualId);
  assert.equal(version.adopted, true);
  assert.equal(version.text, manualText.replace("集合待定", "早上 9 点集合") + "\n\n带公交卡");

  const otherId = await publish("later-work", "# 人工行程\n\n改到下午集合", versionId);
  await adopt(otherId, versionId);
  const undo = () => call(app, room, owner, "/auto/undo", "POST", { versionId });
  expectError(await undo(), 409, "conflict");
  assert.equal((await call(app, room, owner, "/works/" + otherId)).data.adopted, true);
  await adopt(versionId, otherId, true);
  assert.equal((await undo()).status, 204);
  assert.equal((await call(app, room, owner, "/works/" + versionId)).data.adopted, false);
  assert.equal((await call(app, room, owner, "/works/" + manualId)).data.adopted, true);
});

test("房间 AI 总结独立于聊天容量，同房间的下一批等待上一批结束", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room } = await fixture(t, {
    COCRAFT_AI_CONCURRENCY: "1", COCRAFT_AUTO_REASONING_EFFORT: "high",
  });
  const stream = await subscribe(app, room, owner);
  const asked = await chat(app, room, owner, "ask-regular", "请解释会议怎么签到", true);
  assert.ok(asked.aiMessage);
  const reply = await upstream.next();
  assert.match(reply.system, /^你是 CoCraft AI/);
  assert.equal(reply.body.reasoning_effort, undefined);
  const first = await chat(app, room, owner, "auto-regular", "明早九点在虹桥集合");
  const firstSummary = await upstream.next();
  assert.equal(firstSummary.body.reasoning_effort, "high");
  assert.deepEqual(context(firstSummary, "新消息").map(row => row.text), [first.message.text]);
  const following = await chat(app, room, owner, "queued-ordinary", "阿周负责买地铁票");
  assert.deepEqual((await call(app, room, owner)).data.auto.messageIds, [first.message.id]);
  await delay(60);
  assert.equal(upstream.requestCount, 2);

  firstSummary.tools(["submit", { no_change: "测试第一批" }]);
  assert.deepEqual((await done(stream, "no_change")).at(-1).data.messageIds, [first.message.id]);
  const nextSummary = await upstream.next();
  assert.deepEqual(context(nextSummary, "新消息").map(row => row.text), [following.message.text]);
  assert.deepEqual(context(nextSummary, "已整理的聊天背景").map(row => row.text), [first.message.text]);
  nextSummary.tools(["submit", { no_change: "测试第二批" }]);
  assert.deepEqual((await done(stream, "no_change")).at(-1).data.messageIds, [following.message.id]);
  assert.equal((await call(app, room, owner)).data.messages.find(item => item.id === asked.aiMessage.id).status, "streaming");
  reply.write("到场后在前台登记。");
  reply.done();
  await through(stream, frame => frame.data?.id === asked.aiMessage.id && frame.data.status === "done");
  assert.equal((await app.call("/api/me", "GET", undefined, owner.cookie)).data.me.model.quota.used, 1);

  const { data: { chat: privateChat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const privateRoom = "/api/rooms/" + privateChat.id;
  assert.equal((await call(app, privateRoom, owner)).data.auto, undefined);
  expectError(await call(app, privateRoom, owner, "/auto", "PUT", { enabled: true }), 404, "not_found");
  assert.equal(upstream.requestCount, 3);
});

test("AI 总结失败后重试一次并保留聊天，房主关闭时取消正在处理的批次", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room } = await fixture(t);
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  const stream = await subscribe(app, room, owner);
  const initialSeq = roomRow(app, room).auto_seq;
  const first = await chat(app, room, owner, "failed-round", "明天准备四个水杯");
  const failed = await upstream.next();
  failed.reject();
  const retry = await upstream.next();
  assert.ok(retry.receivedAt - failed.receivedAt >= 1450);
  assert.deepEqual(context(retry, "新消息"), context(failed, "新消息"));
  retry.failMidStream();
  assert.deepEqual((await done(stream, "failed")).at(-1).data.messageIds, [first.message.id]);
  assert.equal(roomRow(app, room).auto_seq, initialSeq);
  assert.equal(usage(app, room)[0].count, 1);
  await delay(80);
  assert.equal(upstream.requestCount, 2);

  const second = await chat(app, room, editor, "trigger-retry", "阿周带四瓶饮料");
  const recovered = await upstream.next();
  assert.deepEqual(context(recovered, "新消息").map(row => row.text), [first.message.text, second.message.text]);
  recovered.tools(["submit", { no_change: "测试重试后正常结束" }]);
  assert.deepEqual((await done(stream, "no_change")).at(-1).data.messageIds, [first.message.id, second.message.id]);
  assert.equal(roomRow(app, room).auto_seq, second.message.seq);

  const cancelled = await chat(app, room, editor, "running-cancel", "把集合调到十点");
  const held = await upstream.next();
  const toggle = (user, enabled) => call(app, room, user, "/auto", "PUT", { enabled });
  expectError(await toggle(editor, false), 403, "forbidden");
  expectError(await toggle(owner, "false"), 400, "invalid_input");
  assert.equal((await toggle(owner, false)).data.enabled, false);
  assert.deepEqual((await done(stream, "cancelled")).at(-1).data.messageIds, [cancelled.message.id]);
  await held.closed;
  const disabled = (await through(stream, frame => frame.event === "auto" && !frame.data.enabled)).at(-1).data;
  assert.equal(disabled.status, "idle");
  await chat(app, room, owner, "while-disabled", "关闭期间有人改了安排");
  assert.equal(upstream.requestCount, 4);
  assert.equal((await toggle(owner, true)).data.enabled, true);
  const latest = await chat(app, room, owner, "after-enable", "带好出门用的资料");
  const current = await upstream.next();
  assert.deepEqual(context(current, "新消息").map(row => row.text), [latest.message.text]);
  current.tools(["submit", { no_change: "测试开关恢复" }]);
  assert.deepEqual((await done(stream, "no_change")).at(-1).data.messageIds, [latest.message.id]);
  assert.equal(upstream.requestCount, 5);
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { fakeKey, fakeModel, startFakeLiteLLM } from "../scripts/fake-litellm.mjs";
import { likelyRelevant } from "../src/hosted/artifacts/auto-organize.mjs";
import { readConfig } from "../src/hosted/config.mjs";
import { quotaClock } from "../src/hosted/models.mjs";
import { bounded, createInvite, createRoom, expectError, hosted, register, testSecret } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

function success(result, status = 200) {
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
}

async function fixture(t, env = {}) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, {
    ...upstream.env, WE_FAMILY_AUTO_DAILY_LIMIT: "60", WE_FAMILY_AUTO_IDLE_MS: "40", WE_FAMILY_AUTO_MAX_WAIT_MS: "100",
    ...env,
  });
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "出游筹备");
  const roomId = room.split("/").at(-1);
  const call = (path, method, body, person = owner) => app.call(path, method, body, person.cookie);
  let nextId = 0;
  const send = (text, extra = {}) => call(room + "/messages", "POST", {
    clientId: `auto-chat-${++nextId}`, text, ...extra,
  });
  const detail = async () => success(await call(room));
  const cursor = () => app.withDatabase(db => db.prepare("SELECT auto_seq FROM rooms WHERE id = ?").get(roomId).auto_seq);
  const artifacts = async () => success(await call(room + "/artifacts")).artifacts;
  const create = async title => {
    const { artifact } = success(await call(room + "/artifacts", "POST", { title, source: "empty" }), 201);
    const path = `/api/artifacts/${artifact.id}`;
    return { artifact, path, head: success(await call(path)).head };
  };
  return { upstream, app, owner, room, roomId, call, send, detail, cursor, artifacts, create };
}

async function eventually(check) {
  const end = performance.now() + 3500;
  while (performance.now() < end) {
    if (await check()) return;
    await delay(10);
  }
  assert.fail("未在时限内观察到自动整理结果");
}

function context(request, label) {
  const prefix = `${label}（JSON）\n`;
  const content = request.body.messages.find(({ role, content }) =>
    role === "user" && typeof content === "string" && content.startsWith(prefix))?.content;
  assert.ok(content, `缺少 ${label}`);
  return JSON.parse(content.slice(prefix.length));
}

const newTexts = request => context(request, "新消息").map(({ text }) => text);
const autoEvent = (status, overrides) => ({
  event: "auto",
  data: { status, artifactId: null, enabled: true, phase: null, messageIds: [], likely: false, startedAt: null, ...overrides },
});
const pendingEvent = (messageIds, likely) => autoEvent("pending", { phase: "waiting", messageIds, likely });
const doneEvent = (messageIds, outcome, artifactId = null, versionId = null) => ({
  event: "auto.done", data: { messageIds, outcome, artifactId, versionId },
});
const noChange = request => request.tools(["submit", { no_change: "没有已明确的信息" }]);
const insertTop = (title, text) => ["submit", { title, ops: [{ op: "insert", after: null, type: "paragraph", text }], summary: text }];

async function readingEvent(detail, messageIds, artifactId = null, likely = true) {
  const { auto } = await detail();
  assert.equal(new Date(auto.startedAt).toISOString(), auto.startedAt);
  const frame = autoEvent("working", { phase: "reading", artifactId, messageIds, likely, startedAt: auto.startedAt });
  assert.deepEqual(auto, frame.data);
  return frame;
}

test("即时提示按去空白后的字数、数字、时间词和安排词判断", () => {
  for (const text of ["明天去上海", "编号为42", "九　点可以", "半 天以后", "原价两元", "星期六可以", "大后天也行", "月底合适吗", "我们AA吧", "计划取消吧"]) {
    assert.equal(likelyRelevant(text), true, text);
  }
  for (const text of ["", "去 上海", "去 😊😀", "两　元", "一言为定", "大家早上好", "天气真不错", "哈哈今天好累"]) {
    assert.equal(likelyRelevant(text), false, text);
  }
});

test("自动整理默认停顿 1.5 秒、最长等待 10 秒、每日 150 次，推理强度选填", () => {
  const env = { WE_FAMILY_SECRET: testSecret };
  const { autoIdleMs, autoMaxWaitMs, autoDailyLimit, autoReasoningEffort } = readConfig(env);
  assert.deepEqual({ autoIdleMs, autoMaxWaitMs, autoDailyLimit, autoReasoningEffort }, {
    autoIdleMs: 1500, autoMaxWaitMs: 10000, autoDailyLimit: 150, autoReasoningEffort: "",
  });
  for (const value of ["", "low", "medium", "high"]) {
    assert.equal(readConfig({ ...env, WE_FAMILY_AUTO_REASONING_EFFORT: value }).autoReasoningEffort, value);
  }
  assert.throws(() => readConfig({ ...env, WE_FAMILY_AUTO_REASONING_EFFORT: "invalid" }), /WE_FAMILY_AUTO_REASONING_EFFORT/);
});

test("静默期结束触发整理，预筛和 no_change 推进游标且不改方案", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, call, send, detail, cursor, create } = await fixture(t, {
    WE_FAMILY_AUTO_IDLE_MS: "45", WE_FAMILY_AUTO_MAX_WAIT_MS: "60000",
  });
  const { artifact, path } = await create("行程方案");
  const { rev } = await detail();
  const stream = await app.events(`${room}/events?after=${rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const short = success(await send("好　嗯🙂"), 201).message;
  assert.equal((await stream.next()).data.id, short.id);
  assert.deepEqual(await stream.next(), pendingEvent([short.id], false));
  assert.deepEqual(await stream.next(), autoEvent("idle"));
  await eventually(() => cursor() === short.seq);
  assert.equal(upstream.requestCount, 0);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS count FROM auto_usage").get().count), 0);

  const sent = success(await send("大家有什么想去的地方？"), 201).message;
  const request = await upstream.next();
  assert.ok(request.receivedAt - Date.parse(sent.createdAt) >= 45);
  assert.equal(Object.hasOwn(request.body, "reasoning_effort"), false);
  assert.deepEqual(newTexts(request), [sent.text]);
  const [background] = context(request, "已整理的聊天背景");
  assert.equal(background.text, short.text);
  assert.equal(background.name, "小林");
  assert.match(background.at, /\d{2}:\d{2}:\d{2}/);
  const reading = await readingEvent(detail, [sent.id], artifact.id);
  assert.equal((await stream.next()).data.id, sent.id);
  assert.deepEqual(await stream.next(), pendingEvent([sent.id], true));
  assert.deepEqual(await stream.next(), reading);
  noChange(request);
  assert.deepEqual(await stream.next(), autoEvent("working", { ...reading.data, phase: "writing" }));
  assert.deepEqual(await stream.next(), doneEvent([sent.id], "no_change"));
  assert.deepEqual(await stream.next(), autoEvent("idle"));
  await eventually(() => cursor() === sent.seq);
  assert.deepEqual(success(await call(path + "/versions")).versions.map(({ n }) => n), [1]);
  await stream.close();
});

test("自动整理的模型和推理强度配置只用于自动整理请求", { timeout: 12_000 }, async t => {
  const { upstream, send, cursor } = await fixture(t, {
    WE_FAMILY_AUTO_MODEL: "fast-organizer", WE_FAMILY_AUTO_REASONING_EFFORT: "low",
  });
  const message = success(await send("周六九点南门集合"), 201).message;
  const request = await upstream.next();
  assert.equal(request.body.model, "fast-organizer");
  assert.equal(request.body.reasoning_effort, "low");
  noChange(request);
  await eventually(() => cursor() === message.seq);

  success(await send("帮我看看还缺什么", { askAi: true }), 201);
  const ask = await upstream.next();
  assert.notEqual(ask.body.model, "fast-organizer");
  assert.equal(Object.hasOwn(ask.body, "reasoning_effort"), false);
  ask.done();
});

test("首条消息到最长等待时间立即整理", { timeout: 12_000 }, async t => {
  const { upstream, send, cursor } = await fixture(t, { WE_FAMILY_AUTO_IDLE_MS: "60000", WE_FAMILY_AUTO_MAX_WAIT_MS: "55" });
  const message = success(await send("预算共计两百元"), 201).message;
  const request = await upstream.next();
  assert.ok(request.receivedAt - Date.parse(message.createdAt) >= 55);
  assert.deepEqual(newTexts(request), [message.text]);
  noChange(request);
  await eventually(() => cursor() === message.seq);
});

test("每条普通消息都即时发布待整理状态，等待房间锁时也更新消息列表", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, send, detail, cursor } = await fixture(t);
  const { aiMessage } = success(await send("帮我看看今天的安排", { askAi: true }), 201);
  const busy = await upstream.next();
  const { rev, auto } = await detail();
  assert.deepEqual(auto, autoEvent("idle").data);
  const stream = await app.events(`${room}/events?after=${rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  assert.deepEqual(await stream.next(), { event: "snapshot", data: { id: aiMessage.id, text: "", reasoning: "" } });

  const first = success(await send("天气真不错"), 201).message;
  assert.deepEqual(await stream.next(), { event: "message", id: first.rev, data: first });
  assert.deepEqual(await stream.next(), pendingEvent([first.id], false));
  const second = success(await send("明天去上海"), 201).message;
  assert.deepEqual(await stream.next(), { event: "message", id: second.rev, data: second });
  const pending = pendingEvent([first.id, second.id], true);
  assert.deepEqual(await stream.next(), pending);
  assert.deepEqual((await detail()).auto, pending.data);
  assert.equal(upstream.requestCount, 1);

  busy.write("可以讨论一下。");
  busy.done();
  noChange(await upstream.next());
  await eventually(() => cursor() === second.seq);
  await stream.close();
});

test("第六条普通消息触发整理，问 AI 期间排队且问答不会进入批次", { timeout: 12_000 }, async t => {
  const { upstream, send, detail, cursor } = await fixture(t, {
    WE_FAMILY_AUTO_IDLE_MS: "60000", WE_FAMILY_AUTO_MAX_WAIT_MS: "60000", WE_FAMILY_AI_CONCURRENCY: "1",
  });
  success(await send("请 AI 整理备选安排", { askAi: true }), 201);
  const chat = await upstream.next();
  assert.equal(chat.body.tools, undefined);
  const sent = [];
  for (let i = 1; i <= 5; i++) sent.push(success(await send(`周末分工安排 ${i}`), 201).message);
  const duplicate = success(await send("重试第一条", { clientId: sent[0].clientId }), 200);
  assert.equal(duplicate.message.id, sent[0].id);
  chat.write("可以先讨论备选安排。");
  chat.done();
  await eventually(async () => (await detail()).messages.find(({ kind }) => kind === "ai")?.status === "done");
  await delay(60);
  assert.equal(upstream.requestCount, 1);
  assert.equal(cursor(), 0);

  success(await send("继续问 AI", { askAi: true }), 201);
  const busy = await upstream.next();
  sent.push(success(await send("最后一项由小林带水"), 201).message);
  await delay(60);
  assert.equal(upstream.requestCount, 2);
  assert.deepEqual((await detail()).auto, pendingEvent(sent.map(({ id }) => id), true).data);
  busy.write("收到。");
  busy.done();
  const automatic = await upstream.next();
  assert.deepEqual(newTexts(automatic), sent.map(({ text }) => text));
  expectError(await send("整理时问 AI", { askAi: true }), 409, "ai_busy");
  noChange(automatic);
  await eventually(() => cursor() === sent.at(-1).seq);
  assert.equal(upstream.requestCount, 3);
});

test("从聊天新建空白 v1 后提交自动版本，向全房间发送状态和时间线", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, call, send, detail, cursor, artifacts } = await fixture(t, { WE_FAMILY_DAILY_LIMIT: "0" });
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "阿周");
  const { rev, auto } = await detail();
  assert.deepEqual(auto, autoEvent("idle").data);
  const streams = await Promise.all([owner, viewer].map(person => app.events(`${room}/events?after=${rev}`, person.cookie)));
  for (const stream of streams) assert.deepEqual(await stream.next(), { retry: 3000 });

  const sent = success(await send("明天去上海"), 201).message;
  const request = await upstream.next();
  assert.deepEqual(context(request, "当前方案"), null);
  assert.deepEqual(newTexts(request), [sent.text]);
  assert.deepEqual(await artifacts(), []);
  const reading = await readingEvent(detail, [sent.id]);
  for (const stream of streams) {
    assert.deepEqual(await stream.next(), { event: "message", id: sent.rev, data: sent });
    assert.deepEqual(await stream.next(), pendingEvent([sent.id], true));
    assert.deepEqual(await stream.next(), reading);
  }
  request.chunk({ role: "assistant", reasoning_content: "这段思考不应该进入 SSE" });
  const thinking = autoEvent("working", { ...reading.data, phase: "thinking" });
  for (const stream of streams) assert.deepEqual(await stream.next(), thinking);
  assert.deepEqual((await detail()).auto, thinking.data);
  request.chunk({ reasoning_content: "第二段思考也不应该进入 SSE" });
  request.tools(insertTop("行程方案", "明天去上海"));
  const writing = autoEvent("working", { ...reading.data, phase: "writing" });
  for (const stream of streams) {
    assert.deepEqual(await stream.next(), writing);
    assert.deepEqual(await stream.next(), {
      event: "auto.preview", data: {
        artifactId: null, baseVersionId: null, title: "行程方案",
        blocks: [{ id: "P0000001", type: "paragraph", text: "明天去上海" }],
        newIds: ["P0000001"], changedIds: [], removedIds: [], typingId: "P0000001",
      },
    });
  }
  const frame = await streams[0].next();
  assert.equal(frame.event, "message");
  assert.equal(frame.id, sent.seq + 1);
  assert.equal(frame.data.event, "artifact.auto");
  assert.equal(frame.data.kind, "system");
  assert.equal(frame.data.author, null);
  assert.equal(frame.data.reasoning, "");
  assert.equal(frame.data.text, "AI 根据聊天新建了方案「行程方案」");
  assert.deepEqual(await streams[1].next(), frame);
  for (const stream of streams) {
    assert.deepEqual(await stream.next(), doneEvent([sent.id], "changed", frame.data.data.artifactId, frame.data.data.versionId));
    assert.deepEqual(await stream.next(), autoEvent("idle"));
  }

  const [artifact] = await artifacts();
  const path = `/api/artifacts/${artifact.id}`;
  const { head } = success(await call(path));
  const v1 = success(await call(path + "/versions/1")).version;
  assert.deepEqual(v1.blocks, []);
  assert.equal(v1.origin, "create");
  assert.deepEqual(v1.sourceMessages, []);
  assert.deepEqual(artifact.createdBy, { id: owner.data.me.id, name: "小林" });
  assert.equal(head.parentId, v1.id);
  assert.equal(head.authorKind, "ai");
  assert.equal(head.author, null);
  assert.equal(head.origin, "auto");
  assert.equal(head.message, "明天去上海");
  assert.deepEqual(head.sourceMessages, [sent.id]);
  assert.deepEqual(head.blocks.map(({ text }) => text), ["明天去上海"]);
  assert.equal(head.n, 2);
  assert.equal(cursor(), sent.seq);
  assert.deepEqual(frame.data.data, {
    artifactId: artifact.id, versionId: head.id, n: 2, summary: head.message,
    stats: { added: 1, removed: 0, changed: 0 }, messageIds: [sent.id], created: true,
  });

  const replay = await app.events(`${room}/events?after=${sent.rev}`, viewer.cookie);
  assert.deepEqual(await replay.next(), { retry: 3000 });
  assert.deepEqual(await replay.next(), frame);
  const { version: undone } = success(await call(path + "/versions/2/undo", "POST", {}), 201);
  assert.equal(undone.message, "撤回 v2（AI 自动整理）");
  assert.equal(undone.origin, "undo");
  assert.deepEqual(success(await call(path)).head.blocks, []);
  assert.equal((await replay.next()).data.event, "artifact.version");
  assert.equal(success(await call("/api/me")).me.model.quota.used, 0);
  await Promise.all([...streams, replay].map(stream => stream.close()));
});

test("新建方案的预览在模型写出标题前标题为空，不拿小节名顶替", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, send, detail } = await fixture(t);
  const { rev } = await detail();
  const stream = await app.events(`${room}/events?after=${rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  success(await send("明天去上海"), 201);
  const request = await upstream.next();
  const nextPreview = async () => {
    for (;;) {
      const frame = await stream.next();
      if (frame.event === "auto.preview") return frame.data;
    }
  };
  request.toolInput('{"ops":[{"op":"insert","after":null,"type":"heading","text":"## 时间"}', "submit");
  assert.equal((await nextPreview()).title, "");
  await delay(160);
  request.toolInput(',{"op":"insert","after":null,"type":"paragraph","text":"明天"}],"title":"上海之行"');
  assert.equal((await nextPreview()).title, "上海之行");
  request.toolInput("}");
  request.done("tool_calls");
  await stream.close();
});

test("边写边预览节流并合并最新参数，块 id 稳定且正式提交前主线不变", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, call, send, detail, create } = await fixture(t);
  const { artifact, path, head: initial } = await create("行程方案");
  const heading = { ...initial.blocks[0], id: "heading1" };
  const removed = { id: "removed1", type: "paragraph", text: "旧的集合地点" };
  const kept = { id: "keep0001", type: "paragraph", text: "原有分工" };
  success(await call(path + "/draft", "PUT", { baseVersionId: initial.id, title: initial.title, blocks: [heading, removed, kept] }));
  const { version: base } = success(await call(path + "/push", "POST", { expectedHead: initial.id }), 201);
  const { rev } = await detail();
  const stream = await app.events(`${room}/events?after=${rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const sent = success(await send("明天高铁虹桥站集合"), 201).message;
  const request = await upstream.next();
  const reading = await readingEvent(detail, [sent.id], artifact.id);
  assert.equal((await stream.next()).data.id, sent.id);
  assert.deepEqual(await stream.next(), pendingEvent([sent.id], true));
  assert.deepEqual(await stream.next(), reading);

  // 块 id 只收到一半时，还对不上任何块，不发预览，但已经进入 writing。
  request.toolInput('{"ops":[{"op":"delete","id":"remov', "submit");
  const writing = autoEvent("working", { ...reading.data, phase: "writing" });
  assert.deepEqual(await stream.next(), writing);
  assert.deepEqual((await detail()).auto, writing.data);

  const burstAt = performance.now();
  request.toolInput('ed1"},{"op":"replace","id":"heading1","text":"# 新行程"},{"op":"insert","after":null,"type":"paragraph","text":"高铁');
  request.toolInput("虹桥");
  request.toolInput("站集合");
  const preview = text => ({
    event: "auto.preview", data: {
      artifactId: artifact.id, baseVersionId: base.id, title: base.title,
      blocks: [{ id: "P0000001", type: "paragraph", text }, { ...heading, text: "# 新行程" }, kept],
      newIds: ["P0000001"], changedIds: [heading.id], removedIds: [removed.id], typingId: "P0000001",
    },
  });
  assert.deepEqual(await stream.next(), preview("高铁"));
  assert.deepEqual(await stream.next(), preview("高铁虹桥站集合"));
  assert.ok(performance.now() - burstAt >= 150);
  assert.equal(success(await call(path)).head.id, base.id);

  request.toolInput('"}],"summary":"按新行程');
  await delay(180);
  request.toolInput('集合"}');
  request.done("tool_calls");
  const committed = await stream.next();
  assert.equal(committed.event, "message");
  assert.equal(committed.data.event, "artifact.auto");
  const { head } = success(await call(path));
  assert.notEqual(head.blocks[0].id, "P0000001");
  assert.deepEqual(head.blocks, preview("高铁虹桥站集合").data.blocks.with(0, {
    id: head.blocks[0].id, type: "paragraph", text: "高铁虹桥站集合",
  }));
  assert.deepEqual(await stream.next(), doneEvent([sent.id], "changed", artifact.id, head.id));
  assert.deepEqual(await stream.next(), autoEvent("idle"));
  await stream.close();
});

test("整理最新作品时遇到并发推送，保留人的冲突改动和 AI 的独立改动", { timeout: 12_000 }, async t => {
  const { app, upstream, send, detail, cursor, create, call } = await fixture(t);
  const older = await create("旧方案");
  const { artifact, path, head: base } = await create("当前方案");
  const sent = success(await send("改为北门碰面，回来一起吃饭"), 201).message;
  const request = await upstream.next();
  assert.deepEqual(context(request, "当前方案"), { title: base.title, blocks: base.blocks });
  // 单请求编辑：只有一个 submit 工具，一次交回全部改动
  assert.deepEqual(request.body.tools.map(({ function: { name } }) => name), ["submit"]);
  await readingEvent(detail, [sent.id], artifact.id);
  const human = { ...base.blocks[0], text: "# 在南门碰面" };
  success(await call(path + "/draft", "PUT", { baseVersionId: base.id, title: "小林定下的方案", blocks: [human] }));
  const { version: pushed } = success(await call(path + "/push", "POST", { expectedHead: base.id }), 201);
  request.tools(["submit", {
    title: "AI 改的标题",
    ops: [{ op: "replace", id: human.id, text: "# 在北门碰面" }, { op: "insert", after: human.id, type: "paragraph", text: "回来一起吃饭" }],
    summary: "改到北门，回来一起吃饭",
  }]);
  await eventually(() => cursor() === sent.seq);
  const { head } = success(await call(path));
  assert.equal(head.n, 3);
  assert.equal(head.parentId, pushed.id);
  assert.equal(head.merged, true);
  assert.equal(head.title, pushed.title);
  assert.equal(head.origin, "auto");
  assert.deepEqual(head.sourceMessages, [sent.id]);
  assert.deepEqual(head.blocks[0], human);
  assert.equal(head.blocks[1].text, "回来一起吃饭");
  assert.equal(head.message, "新增 1 块");
  assert.equal(success(await call(older.path)).head.n, 1);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS count FROM blocks WHERE text = ?").get("# 在北门碰面").count), 0);
  const timeline = (await detail()).messages.at(-1);
  assert.equal(timeline.event, "artifact.auto");
  assert.equal(timeline.text, "AI 根据聊天更新了「小林定下的方案」v3：新增 1 块");
  assert.deepEqual(timeline.data, {
    artifactId: artifact.id, versionId: head.id, n: 3, summary: head.message,
    stats: { added: 1, removed: 0, changed: 0 }, messageIds: [sent.id], created: false,
  });
});

test("每日额度按房间和时区统计，额度用尽后保留未处理的消息", { timeout: 12_000 }, async t => {
  const timeZone = "Pacific/Auckland";
  const clock = quotaClock(timeZone);
  const { app, upstream, owner, roomId, send, detail, cursor, call } = await fixture(t, {
    WE_FAMILY_TIMEZONE: timeZone, WE_FAMILY_AUTO_DAILY_LIMIT: "1", WE_FAMILY_DAILY_LIMIT: "0",
  });
  const first = success(await send("明天早上出发"), 201).message;
  const request = await upstream.next();
  noChange(request);
  await eventually(() => cursor() === first.seq);
  assert.deepEqual((await detail()).auto, autoEvent("limit").data);
  app.withDatabase(db => {
    const usage = db.prepare("SELECT day, count FROM auto_usage WHERE room_id = ?").get(roomId);
    assert.equal(usage.day, clock.dayAt(request.receivedAt));
    assert.equal(usage.count, 1);
  });

  const pending = success(await send("预算提高到了两百元"), 201).message;
  await delay(120);
  assert.equal(upstream.requestCount, 1);
  assert.equal(cursor(), first.seq);
  const other = await createRoom(app, owner, "另一个房间");
  success(await call(other + "/messages", "POST", { clientId: "second-room-chat", text: "五点到南门" }), 201);
  const otherRequest = await upstream.next();
  assert.deepEqual(newTexts(otherRequest), ["五点到南门"]);
  noChange(otherRequest);
  await eventually(async () => success(await call(other)).auto.status === "limit");

  // Make the recorded usage belong to a past local day without real-time waiting until midnight.
  app.withDatabase(db => db.prepare("UPDATE auto_usage SET day = ? WHERE room_id = ?").run(clock.dayAt(Date.now() - 172_800_000), roomId));
  const resumed = success(await send("小林负责买票"), 201).message;
  const newDay = await upstream.next();
  assert.deepEqual(newTexts(newDay), [pending.text, resumed.text]);
  noChange(newDay);
  await eventually(() => cursor() === resumed.seq);
  assert.equal(success(await call("/api/me")).me.model.quota.used, 0);
});

test("整理期间人工建档会成为写入目标，随后发的聊天单独处理", { timeout: 12_000 }, async t => {
  const { upstream, call, send, detail, cursor, artifacts, create } = await fixture(t);
  const first = success(await send("明天去上海"), 201).message;
  const started = await upstream.next();
  const { artifact, path, head: v1 } = await create("小林的周末方案");
  const later = success(await send("预算提高到了两百元"), 201).message;
  await readingEvent(detail, [first.id]);
  started.tools(insertTop("行程方案", first.text));

  const next = await upstream.next();
  assert.deepEqual(newTexts(next), [later.text]);
  assert.equal(cursor(), first.seq);
  assert.deepEqual((await artifacts()).map(({ id }) => id), [artifact.id]);
  const { head } = success(await call(path));
  assert.equal(head.title, v1.title);
  assert.equal(head.parentId, v1.id);
  assert.equal(head.origin, "auto");
  assert.deepEqual(head.sourceMessages, [first.id]);
  assert.ok(head.blocks.some(block => block.text === first.text));
  assert.ok(head.blocks.some(block => block.id === v1.blocks[0].id));
  const timeline = (await detail()).messages.find(({ event }) => event === "artifact.auto");
  assert.equal(timeline.data.created, false);
  assert.deepEqual(timeline.data.messageIds, [first.id]);
  noChange(next);
  await eventually(() => cursor() === later.seq);
});

test("仅房主能切换自动整理，关闭取消正在整理的批次", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, call, send, detail, cursor, artifacts } = await fixture(t);
  const editor = await register(app, await createInvite(app, room, owner), "阿周");
  expectError(await call(room, "PATCH", { autoOrganize: false }, editor), 403, "forbidden");
  expectError(await call(room, "PATCH", { autoOrganize: "false" }), 400, "invalid_input");
  const sent = success(await send("明天去上海"), 201).message;
  const running = await upstream.next();
  const stream = await app.events(`${room}/events?after=${sent.rev}`, editor.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  success(await call(room, "PATCH", { autoOrganize: false }));
  const switchedOff = await stream.next();
  assert.equal(switchedOff.event, "message");
  assert.equal(switchedOff.data.event, "room.auto_organize_changed");
  assert.equal(switchedOff.data.text, "小林 关闭了自动整理");
  assert.deepEqual(switchedOff.data.data, { by: { id: owner.data.me.id, name: "小林" }, autoOrganize: false });
  assert.deepEqual(await stream.next(), doneEvent([sent.id], "cancelled"));
  assert.deepEqual(await stream.next(), autoEvent("idle", { enabled: false }));
  await bounded(running.closed, "关闭开关后上游仍未结束");
  assert.deepEqual((await detail()).auto, autoEvent("idle", { enabled: false }).data);
  const ignored = success(await send("关闭时聊了十点集合"), 201).message;
  await delay(120);
  assert.deepEqual(await artifacts(), []);
  assert.equal(cursor(), sent.seq);
  assert.equal(upstream.requestCount, 1);
  assert.equal((await stream.next()).data.id, ignored.id);

  success(await call(room, "PATCH", { autoOrganize: true }));
  const switchedOn = await stream.next();
  assert.equal(switchedOn.data.text, "小林 打开了自动整理");
  assert.deepEqual(await stream.next(), autoEvent("idle"));
  const resumed = success(await send("重新开始讨论分工"), 201).message;
  const next = await upstream.next();
  assert.deepEqual(newTexts(next), [resumed.text]);
  noChange(next);
  await eventually(() => cursor() === resumed.seq);
  assert.equal(upstream.requestCount, 2);
  await stream.close();
});

test("重启不主动补跑，下一条普通消息会和上次未完成的批次一起整理", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, send, detail, cursor } = await fixture(t);
  const pending = success(await send("先定下集合地点"), 201).message;
  const interrupted = await upstream.next();
  const stream = await app.events(`${room}/events?after=${pending.rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const stopping = app.stop();
  assert.deepEqual(await stream.next(), doneEvent([pending.id], "cancelled"));
  await stopping;
  await stream.close();
  await bounded(interrupted.closed, "重启后上游仍未结束");
  await app.start();
  assert.deepEqual((await detail()).auto, autoEvent("idle").data);
  await delay(120);
  assert.equal(upstream.requestCount, 1);
  assert.equal(cursor(), 0);
  const later = success(await send("决定在北门集合"), 201).message;
  const resumed = await upstream.next();
  assert.deepEqual(newTexts(resumed), [pending.text, later.text]);
  noChange(resumed);
  await eventually(() => cursor() === later.seq);
});

test("默认模型缺失时房间状态为 unavailable，也不会预先消耗聊天", { timeout: 12_000 }, async t => {
  const { upstream, send, detail, cursor, artifacts } = await fixture(t, { WE_FAMILY_DEFAULT_CHAT_MODEL: "" });
  assert.deepEqual((await detail()).auto, autoEvent("unavailable").data);
  success(await send("明天去上海"), 201);
  await delay(120);
  assert.deepEqual((await detail()).auto, autoEvent("unavailable").data);
  assert.deepEqual(await artifacts(), []);
  assert.equal(cursor(), 0);
  assert.equal(upstream.requestCount, 0);
});

test("上游瞬时失败会重试一次并写入方案", { timeout: 12_000 }, async t => {
  const { upstream, send, cursor, artifacts } = await fixture(t);
  const sent = success(await send("明天去上海"), 201).message;
  (await upstream.next()).reject();
  const retried = await upstream.next();
  assert.deepEqual(newTexts(retried), [sent.text]);
  retried.tools(insertTop("行程方案", sent.text));
  await eventually(() => cursor() === sent.seq);
  assert.equal((await artifacts()).length, 1);
  assert.equal(upstream.requestCount, 2);
});

test("上游连续失败将批次留给下次触发，日志不包含聊天和网关凭据", { timeout: 12_000 }, async t => {
  const { app, upstream, owner, room, send, detail, cursor } = await fixture(t);
  const pending = success(await send("只用于上游失败测试的聊天"), 201).message;
  const failed = await upstream.next();
  const stream = await app.events(`${room}/events?after=${pending.rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  failed.reject();
  (await upstream.next()).reject();
  assert.deepEqual(await stream.next(), doneEvent([pending.id], "failed"));
  assert.deepEqual(await stream.next(), autoEvent("idle"));
  await eventually(async () => (await detail()).auto.status === "idle" && app.stderr.includes("Hosted 自动整理未能完成"));
  assert.equal(cursor(), 0);
  for (const privateValue of [pending.text, upstream.env.WE_FAMILY_DEFAULT_GATEWAY_KEY, "private-upstream-error-fixture"]) {
    assert.equal(app.stderr.includes(privateValue), false);
  }
  const later = success(await send("小林负责带水"), 201).message;
  const next = await upstream.next();
  assert.deepEqual(newTexts(next), [pending.text, later.text]);
  noChange(next);
  await eventually(() => cursor() === later.seq);
  assert.equal(upstream.requestCount, 3);
  await stream.close();
});

test("开发假网关会跳过闲聊，并流式预览从聊天创建和更新方案", { timeout: 12_000 }, async t => {
  const gateway = await startFakeLiteLLM();
  t.after(gateway.stop);
  const app = await hosted(t, {
    WE_FAMILY_DEFAULT_GATEWAY_URL: gateway.baseURL, WE_FAMILY_DEFAULT_GATEWAY_KEY: fakeKey,
    WE_FAMILY_DEFAULT_CHAT_MODEL: fakeModel, WE_FAMILY_AUTO_DAILY_LIMIT: "60",
    WE_FAMILY_AUTO_IDLE_MS: "40", WE_FAMILY_AUTO_MAX_WAIT_MS: "90",
  });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const call = (path, method, input) => app.call(path, method, input, owner.cookie);
  const cursor = () => app.withDatabase(db => db.prepare("SELECT auto_seq FROM rooms").get().auto_seq);
  let nextId = 0;
  async function send(text) {
    const { message } = success(await call(room + "/messages", "POST", { clientId: `demo-chat-${++nextId}`, text }), 201);
    await eventually(() => cursor() === message.seq);
    return message;
  }

  await send("早上好，大家好");
  assert.deepEqual(success(await call(room + "/artifacts")).artifacts, []);
  const { rev } = success(await call(room));
  const stream = await app.events(`${room}/events?after=${rev}`, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const sent = await send("明天去上海，上午九点在虹桥站集合，阿周负责订高铁票，小林带充电宝。");
  assert.equal((await stream.next()).data.id, sent.id);
  assert.deepEqual(await stream.next(), pendingEvent([sent.id], true));
  const reading = await stream.next();
  assert.equal(reading.data.phase, "reading");
  assert.deepEqual(await stream.next(), autoEvent("working", { ...reading.data, phase: "thinking" }));
  assert.deepEqual(await stream.next(), autoEvent("working", { ...reading.data, phase: "writing" }));
  const early = await stream.next();
  const later = await stream.next();
  assert.equal(early.event, "auto.preview");
  assert.equal(later.event, "auto.preview");
  const firstText = early.data.blocks[0].text;
  const laterText = later.data.blocks[0].text;
  assert.ok(laterText.startsWith(firstText) && laterText.length > firstText.length);
  assert.equal(early.data.typingId, later.data.typingId);
  await stream.close();
  const [artifact] = success(await call(room + "/artifacts")).artifacts;
  assert.equal(artifact.title, "行程方案");
  const path = `/api/artifacts/${artifact.id}`;
  const { head: first } = success(await call(path));
  assert.equal(first.n, 2);
  assert.equal(first.blocks[0].text, sent.text);
  await send("后天去杭州");
  const { head } = success(await call(path));
  assert.equal(head.n, 3);
  assert.equal(head.parentId, first.id);
  assert.deepEqual(head.blocks, [{ ...first.blocks[0], text: "后天去杭州" }]);
});

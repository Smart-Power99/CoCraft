import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

test("版本 1 升级保留房间旧消息，并为消息补齐思考字段", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const sent = await app.call(room + "/messages", "POST", { clientId: "legacy-message", text: "数据库升级前发出的消息" }, owner.cookie);
  assert.equal(sent.status, 201);
  await app.stop();
  app.withDatabase(db => db.exec(`
    DROP INDEX files_by_uploader;
    DROP INDEX files_pending;
    DROP TABLE upload_usage_daily;
    DROP TABLE files;
    ALTER TABLE messages DROP COLUMN attachments;
    ALTER TABLE messages DROP COLUMN reasoning;
    ALTER TABLE messages DROP COLUMN reasoning_ms;
    ALTER TABLE users DROP COLUMN gateway_vision;
    DROP INDEX message_children;
    ALTER TABLE rooms DROP COLUMN model_head_id;
    ALTER TABLE rooms DROP COLUMN model_branch_rev;
    ALTER TABLE users DROP COLUMN gateway_reasoning;
    DROP TABLE room_agent;
    DROP TABLE room_workbenches;
    ALTER TABLE users DROP COLUMN default_skill;
    ALTER TABLE users DROP COLUMN disabled_skills;
    ALTER TABLE users DROP COLUMN gateway_models;
    DROP TABLE room_confirmations;
    DROP INDEX room_content_by_purpose;
    DROP INDEX private_chats_by_owner;
    ALTER TABLE messages DROP COLUMN purpose;
    ALTER TABLE rooms DROP COLUMN private_chat;
    ALTER TABLE rooms DROP COLUMN ai_concurrency;
    PRAGMA user_version = 1;
  `));

  await app.start();
  const detail = await app.call(room, "GET", undefined, owner.cookie);
  assert.equal(detail.status, 200);
  assert.equal(detail.data.rev, 2);
  assert.deepEqual(detail.data.messages.at(-1), sent.data.message);
  assert.deepEqual(detail.data.messages.map(({ kind, reasoning, reasoningMs }) => ({ kind, reasoning, reasoningMs })), [
    { kind: "system", reasoning: "", reasoningMs: null },
    { kind: "user", reasoning: "", reasoningMs: null },
  ]);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), 10);
});

test("房间并发迁移支持 v8 和 v9，重复升级保留房主设置", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const detail = () => app.call(room, "GET", undefined, owner.cookie);
  const version = () => app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version);
  for (const previous of [8, 9]) {
    await app.stop();
    app.withDatabase(db => db.exec(`ALTER TABLE rooms DROP COLUMN ai_concurrency; PRAGMA user_version = ${previous};`));
    await app.start();
    assert.equal(version(), 10);
    const { status, data } = await detail();
    assert.equal(status, 200);
    assert.equal(data.aiConcurrency, 3);
    assert.equal(data.aiConcurrencyMax, 8);
  }
  assert.equal((await app.call(room, "PATCH", { aiConcurrency: 5 }, owner.cookie)).status, 200);
  await app.stop();
  app.withDatabase(db => db.exec("PRAGMA user_version = 9"));
  await app.start();
  assert.equal(version(), 10);
  assert.equal((await detail()).data.aiConcurrency, 5);
});

test("三人并发发送 60 条消息，seq 连续，三条 SSE 顺序相同且可断点重放", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const invite = await createInvite(app, room, owner);
  const people = [owner, await register(app, invite, "成员甲"), await register(app, invite, "成员乙")];
  const streams = await Promise.all(people.map(person => app.events(room + "/events?after=3", person.cookie)));
  for (const stream of streams) assert.deepEqual(await stream.next(), { retry: 3000 });
  const calls = people.flatMap((person, user) => Array.from({ length: 20 }, (_, index) => app.call(room + "/messages", "POST",
    { clientId: `message-${index}`, text: `成员${user} 消息${index}` }, person.cookie)));
  const results = await Promise.all(calls);
  for (const result of results) {
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.aiMessage, null);
    assert.equal(result.data.message.seq, result.data.message.rev);
  }
  const readAll = async stream => {
    const frames = [];
    while (frames.length < 60) {
      const frame = await stream.next();
      assert.ok(frame);
      if (frame.event === "message") frames.push(frame);
      else assert.equal(frame.event, "auto");
    }
    return frames;
  };
  const [timeline, second, third] = await Promise.all(streams.map(readAll));
  assert.deepEqual(second, timeline);
  assert.deepEqual(third, timeline);
  assert.deepEqual(timeline.map(frame => frame.id), Array.from({ length: 60 }, (_, index) => index + 4));
  assert.ok(timeline.every(frame => frame.event === "message" && frame.data.seq === frame.id));
  assert.equal(new Set(timeline.map(({ data }) => data.id)).size, 60);

  await streams[1].close();
  const replay = await app.events(room + "/events?after=0", people[1].cookie, { "Last-Event-ID": "58" });
  assert.deepEqual(await replay.next(), { retry: 3000 });
  for (const frame of timeline.slice(-5)) assert.deepEqual(await replay.next(), frame);
  const original = results[0].data.message;
  const duplicate = await app.call(room + "/messages", "POST", { clientId: original.clientId, text: "重复提交" }, owner.cookie);
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.data, { message: original, aiMessage: null });
  expectError(await app.call(room + "/messages", "POST", { clientId: "message-20", text: "超过限额" }, owner.cookie),
    429, "rate_limited");
  const current = await app.call(room, "GET", undefined, owner.cookie);
  assert.equal(current.data.rev, 63);
  assert.equal(current.data.hasMore, true);
  assert.equal(current.data.messages.length, 50);
  const history = await app.call(room + "/messages?before=14&limit=100", "GET", undefined, owner.cookie);
  assert.equal(history.data.hasMore, false);
  assert.deepEqual(history.data.messages.map(({ seq }) => seq), Array.from({ length: 13 }, (_, index) => index + 1));
  await Promise.all([streams[0].close(), streams[2].close(), replay.close()]);
});

test("只读成员可以查看和标记已读；写入受角色、字段限制和模型前置条件约束", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "访客");
  const input = { clientId: "room-message-1", text: "示例" };
  expectError(await app.call(room + "/messages", "POST", input, viewer.cookie), 403, "forbidden");
  expectError(await app.call(room + "/messages", "POST", { ...input, askAi: true }, owner.cookie), 422, "room_ai_unavailable");
  expectError(await app.call(room + "/messages", "POST", { ...input, text: " " }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(room + "/messages", "POST", { ...input, text: "🎉".repeat(4001) }, owner.cookie), 400, "invalid_input");
  assert.equal((await app.call(room, "GET", undefined, owner.cookie)).data.rev, 2);
  const sent = await app.call(room + "/messages", "POST",
    { ...input, text: "  第一行\n" + "字".repeat(100) + "  ", skill: "ignored" }, owner.cookie);
  assert.equal(sent.status, 201);
  assert.equal(sent.data.message.text, "第一行\n" + "字".repeat(100));
  assert.equal(sent.data.message.skill, null);
  const detail = await app.call(room, "GET", undefined, viewer.cookie);
  assert.equal(detail.data.role, "viewer");
  assert.deepEqual(detail.data.messages.at(-1), sent.data.message);
  const summary = async () => (await app.call("/api/rooms", "GET", undefined, viewer.cookie)).data.rooms[0];
  assert.equal((await summary()).unread, true);
  assert.equal((await summary()).lastMessage.preview, "第一行 " + "字".repeat(76));
  assert.equal((await app.call(room + "/read", "POST", { seq: 3 }, viewer.cookie)).status, 204);
  assert.equal((await app.call(room + "/read", "POST", { seq: 1 }, viewer.cookie)).status, 204);
  assert.equal((await summary()).unread, false);
  assert.equal((await app.call(room + "/members/" + viewer.data.me.id, "DELETE", {}, owner.cookie)).status, 204);
  expectError(await app.call(room + "/messages", "POST", input, viewer.cookie), 403, "not_member");
});

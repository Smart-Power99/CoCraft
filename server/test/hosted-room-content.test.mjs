import assert from "node:assert/strict";
import { test } from "node:test";
import { transaction } from "../src/hosted/db.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

async function contentRoom(t) {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const call = (path = "", method = "GET", body, user = owner) => app.call(room + path, method, body, user.cookie);
  return { app, owner, room, call };
}

async function nextMessage(stream) {
  for (let frame = await stream.next(); frame; frame = await stream.next()) {
    if (frame.event === "message") return frame;
  }
  assert.fail("SSE 提前断开");
}

test("编辑可以取消房主确认的讨论消息，并发重试只产生一次修订", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const editor = await register(app, await createInvite(app, room, owner), "阿王");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "小林");
  const posted = await call("/messages", "POST", { clientId: "cancel-note", text: "九点集合" });
  assert.equal(posted.status, 201);
  const { id } = posted.data.message;
  const path = `/confirmations/${id}`;
  assert.equal((await call("/confirmations", "POST", { messageId: id })).status, 204);

  const foreign = await createRoom(app, owner, "其他房间");
  assert.equal((await app.call(foreign + path, "DELETE", undefined, owner.cookie)).status, 204);
  expectError(await app.call(foreign + path, "DELETE", undefined, editor.cookie), 403, "not_member");
  expectError(await call(path, "DELETE", undefined, viewer), 403, "forbidden");
  assert.deepEqual((await call("/notes")).data.confirmed.map(item => item.id), [id]);

  const { rev } = (await call()).data;
  const stream = await app.events(`${room}/events?after=${rev}`, viewer.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const replies = await Promise.all([call(path, "DELETE", undefined, editor), call(path, "DELETE", undefined, editor)]);
  assert.deepEqual(replies.map(reply => [reply.status, reply.data]), [[204, ""], [204, ""]]);
  const { id: eventRev, data: event } = await nextMessage(stream);
  assert.equal(eventRev, rev + 1);
  assert.equal(event.rev, eventRev);
  assert.equal(event.event, "notes.unconfirmed");
  assert.equal(event.purpose, "notes");
  assert.equal(event.replyTo, id);
  assert.equal(event.text, "阿王 取消了一条结论");
  assert.deepEqual((await call("/notes")).data.confirmed, []);
  assert.equal((await call()).data.rev, eventRev);
  expectError(await call(path, "DELETE", undefined, viewer), 403, "forbidden");
  await stream.close();
});

test("取消采用只移除当前采用版，旧采用版不恢复且导出只包含有效记录", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "小林");
  assert.equal((await call("/workbench", "POST", {})).status, 200);
  const first = await call("/works", "POST", { clientId: "adopt-first", text: "# 冬游计划\n\n先去水边" });
  assert.equal(first.status, 201);
  const firstId = first.data.id;
  const next = await call("/works", "POST", { clientId: "adopt-next", text: "# 冬游计划\n\n改去公园", baseId: firstId });
  assert.equal(next.status, 201);
  const nextId = next.data.id;
  const chat = await call("/messages", "POST", { clientId: "keep-note", text: "九点集合" });
  assert.equal(chat.status, 201);
  const noteId = chat.data.message.id;
  for (const messageId of [noteId, firstId, nextId]) {
    assert.equal((await call("/confirmations", "POST", { messageId })).status, 204);
  }

  const { rev } = (await call()).data;
  const stream = await app.events(`${room}/events?after=${rev}`, viewer.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  assert.equal((await call(`/confirmations/${firstId}`, "DELETE")).status, 204);
  const path = `/confirmations/${nextId}`;
  expectError(await call(path, "DELETE", undefined, viewer), 403, "forbidden");
  assert.deepEqual((await call("/notes")).data.confirmed.map(item => item.id), [nextId, noteId]);
  assert.equal((await call(path, "DELETE")).status, 204);
  assert.equal((await call(path, "DELETE")).status, 204);

  const { id: eventRev, data: event } = await nextMessage(stream);
  assert.equal(eventRev, rev + 1);
  assert.equal(event.event, "work.unadopted");
  assert.equal(event.purpose, "operation");
  assert.equal(event.replyTo, nextId);
  assert.equal(event.text, "房主 取消采用「冬游计划」");
  assert.equal((await call()).data.rev, eventRev);
  const { operations: [unadopt] } = (await call("/operations")).data;
  assert.equal(unadopt.kind, "unadopt");
  assert.equal(unadopt.resultId, nextId);
  assert.equal(unadopt.text, event.text);
  assert.equal((await call(`/works/${firstId}`)).data.adopted, false);
  assert.equal((await call(`/works/${nextId}`)).data.adopted, false);
  assert.deepEqual((await call("/notes")).data.confirmed.map(item => item.id), [noteId]);
  const exported = await call("/export", "POST", {}, viewer);
  assert.equal(exported.status, 200);
  assert.equal(exported.data.content, "# 测试房间\n\n---\n\n九点集合");
  await stream.close();
});

test("操作记录展示 AI 总结与撤回，并合并同一次总结的版本和事件", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const roomId = room.split("/").at(-1);
  const authorId = owner.data.me.id;
  const { version, auto, undo } = app.withDatabase(db => {
    const messages = createMessages(db);
    return transaction(db, () => {
      const trigger = messages.add(roomId, {
        kind: "user", authorId, purpose: "operation", text: "野餐", data: { origin: "auto" },
      });
      const version = messages.add(roomId, {
        kind: "ai", authorId, purpose: "operation", text: "## 野餐\n\n九点集合", status: "done", replyTo: trigger.id,
      });
      const auto = messages.add(roomId, {
        kind: "system", authorId: null, event: "work.auto", replyTo: version.id,
        text: "CoCraft AI 把 1 条聊天总结进「野餐」：记录集合时间",
      });
      const undo = messages.add(roomId, {
        kind: "system", authorId, purpose: "operation", event: "work.auto.undone", replyTo: version.id,
        text: "房主 撤回了 AI 总结的「野餐」",
      });
      return { version, auto, undo };
    });
  });
  const result = await call("/operations");
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.operations.map(({ id, kind, status, author, text, resultId }) =>
    ({ id, kind, status, author, text, resultId })), [
    { id: undo.id, kind: "undo", status: "done", author: "房主", text: undo.text, resultId: version.id },
    { id: auto.id, kind: "auto", status: "done", author: "CoCraft AI", text: auto.text, resultId: version.id },
  ]);
});

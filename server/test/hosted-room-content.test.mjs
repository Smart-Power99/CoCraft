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

function addVersion(messages, roomId, authorId, { title, text, baseId, origin }) {
  const trigger = messages.add(roomId, {
    kind: "user", authorId, purpose: "operation", text: title, data: { baseId, origin },
  });
  return messages.add(roomId, {
    kind: "ai", authorId, purpose: "operation", text, status: "done", replyTo: trigger.id,
  });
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
  for (const [messageId, expectedHead] of [[noteId, undefined], [firstId, null], [nextId, firstId]]) {
    assert.equal((await call("/confirmations", "POST", { messageId,
      ...(expectedHead !== undefined && { expectedHeadVersionId: expectedHead, clientId: `adopt-${messageId}` }),
    })).status, 204);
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
      const version = addVersion(messages, roomId, authorId, {
        title: "野餐", text: "## 野餐\n\n九点集合", origin: "auto",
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

test("舞台返回采用版全文与元数据，并保留同根的最新待采用版", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const editor = await register(app, await createInvite(app, room, owner), "阿王");
  assert.equal((await call("/workbench", "POST", {})).status, 200);
  const opening = "前言\n\n```sh\n# 命令注释\n```\n\n## 展览日程 ##\n\n";
  const text = opening + "日".repeat(30_000 - opening.length - 1) + "终";
  const publish = async (clientId, text, baseId) => {
    const result = await call("/works", "POST", { clientId, text, baseId });
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const firstId = await publish("stage-first", text);
  await publish("stage-middle", "# 旧提案\n\n旧方案", firstId);
  const newestId = await publish("stage-newest", "# 更新提案\n\n新方案", firstId);
  const adopt = async (messageId, expectedHead) => {
    assert.equal((await call("/confirmations", "POST", { messageId, expectedHeadVersionId: expectedHead, clientId: `adopt-${messageId}` })).status, 204);
  };

  await adopt(firstId, null);
  const { confirmed: [confirmation] } = (await call("/notes")).data;
  const result = await call("/stage");
  assert.equal(result.status, 200);
  const { works: [first, newest], pending } = result.data;
  assert.equal(result.data.works.length, 2);
  assert.deepEqual(pending, []);
  assert.equal(first.id, firstId);
  assert.equal(first.title, "展览日程");
  assert.equal(first.text, text);
  assert.equal(first.preview.length, 2400);
  assert.match(first.preview, /# 命令注释/);
  assert.doesNotMatch(first.preview, /## 展览日程/);
  assert.equal(first.createdAt, new Date(first.createdAt).toISOString());
  assert.equal(first.rootId, firstId);
  assert.equal(first.author, "房主");
  assert.equal(first.origin, "manual");
  assert.equal(first.adopted, true);
  assert.equal(confirmation.confirmedBy, "房主");
  assert.equal(first.adoptedBy, confirmation.confirmedBy);
  assert.equal(first.adoptedAt, confirmation.confirmedAt);
  assert.equal(first.versionCount, 3);
  assert.deepEqual(newest, {
    id: newestId, rootId: firstId, title: "更新提案", author: "房主", origin: "manual", adopted: false,
    preview: "新方案", createdAt: new Date(newest.createdAt).toISOString(), adoptedAt: null, adoptedBy: null, versionCount: 3,
  });
  await adopt(newestId, firstId);
  assert.deepEqual((await call("/stage")).data.works.map(item => [item.id, item.adopted]), [[newestId, true]]);
});

test("舞台先按作品根筛选并保留 12 张卡片，版本历史只返回最新 50 版", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const roomId = room.split("/").at(-1);
  const authorId = owner.data.me.id;
  const { roots, revisions } = app.withDatabase(db => {
    const messages = createMessages(db);
    return transaction(db, () => {
      const roots = Array.from({ length: 13 }, (_, i) =>
        addVersion(messages, roomId, authorId, { title: `计划 ${i + 1}`, text: "正文" }));
      const revisions = [roots[0]];
      for (let i = 0; i < 65; i++) {
        revisions.push(addVersion(messages, roomId, authorId, {
          title: "更新计划", text: "新版正文", baseId: revisions.at(-1).id,
        }));
      }
      return { roots, revisions };
    });
  });
  const { works } = (await call("/stage")).data;
  assert.deepEqual(works.map(work => work.id), [revisions.at(-1).id, ...roots.slice(-11).reverse().map(root => root.id)]);
  assert.equal(works[0].title, "更新计划");
  assert.equal(works[0].versionCount, 66);
  const details = await call(`/works/${roots[0].id}`);
  assert.equal(details.status, 200);
  assert.deepEqual(details.data.versions.map(version => version.id), revisions.slice(-50).reverse().map(version => version.id));
});

test("作品详情包含同根各分支，且只有当前采用的 AI 总结版本可撤回", { timeout: 15_000 }, async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const roomId = room.split("/").at(-1);
  const authorId = owner.data.me.id;
  const { root, manual, auto } = app.withDatabase(db => {
    const messages = createMessages(db);
    return transaction(db, () => {
      const root = addVersion(messages, roomId, authorId, { title: "野餐", text: "在湖边集合" });
      const manual = addVersion(messages, roomId, authorId, { title: "野餐", text: "在草坪集合", baseId: root.id });
      const auto = addVersion(messages, roomId, authorId, {
        title: "总结请求", text: "# 野餐\n\n九点在湖边集合", baseId: root.id, origin: "auto",
      });
      addVersion(messages, roomId, authorId, { title: "独立方案", text: "另一件事" });
      return { root, manual, auto };
    });
  });
  const readWork = async id => {
    const result = await call(`/works/${id}`);
    assert.equal(result.status, 200);
    return result.data;
  };
  assert.equal((await readWork(auto.id)).autoUndo, false);
  assert.equal((await call("/confirmations", "POST", { messageId: auto.id, expectedHeadVersionId: null, replaceStale: true, clientId: "adopt-fixture-auto" })).status, 204);
  const autoDetails = await readWork(auto.id);
  assert.deepEqual(autoDetails, {
    id: auto.id, title: "野餐", text: auto.text, baseId: root.id, origin: "auto", author: "CoCraft AI",
    createdAt: auto.createdAt, adopted: true, autoUndo: true, headId: auto.id,
    versions: [
      { id: auto.id, createdAt: auto.createdAt, origin: "auto", author: "CoCraft AI", adopted: true },
      { id: manual.id, createdAt: manual.createdAt, origin: "manual", author: "房主", adopted: false },
      { id: root.id, createdAt: root.createdAt, origin: "manual", author: "房主", adopted: false },
    ],
  });
  assert.deepEqual((await readWork(manual.id)).versions, autoDetails.versions);
  const { works: [current] } = (await call("/stage")).data;
  assert.equal(current.id, auto.id);
  assert.equal(current.text, auto.text);
  assert.equal(current.origin, "auto");
  assert.equal(current.author, "CoCraft AI");
  assert.equal(current.adoptedBy, "房主");
  assert.equal(current.versionCount, 3);

  assert.equal((await call("/confirmations", "POST", { messageId: manual.id, expectedHeadVersionId: auto.id, replaceStale: true, clientId: "adopt-fixture-manual" })).status, 204);
  assert.equal((await readWork(auto.id)).autoUndo, false);
  const manualDetails = await readWork(manual.id);
  assert.equal(manualDetails.adopted, true);
  assert.equal(manualDetails.autoUndo, false);
  assert.deepEqual(manualDetails.versions.map(version => version.adopted), [false, true, false]);
});

test("候选列表保留历史采用、并行待审和固定版本；房主审阅，提交者撤回", async t => {
  const { app, owner, room, call } = await contentRoom(t);
  const editor = await register(app, await createInvite(app, room, owner), "提交者");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "读者");
  const other = await createRoom(app, owner, "其他房间");
  assert.deepEqual((await call("/candidates")).data, { candidates: [], nextBefore: null });
  await call("/workbench", "POST", {}, editor);
  const publish = async (clientId, baseId) => {
    const result = await call("/works", "POST", { clientId, baseId, text: "# " + clientId }, editor);
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const head = await publish("old-head");
  const next = await publish("next-head", head);
  const a = await publish("proposal-a", head);
  const b = await publish("proposal-b", head);
  const pending = await publish("proposal-c", head);
  const adopt = (id, expectedHead, replaceStale = false) => call("/confirmations", "POST", {
    messageId: id, expectedHeadVersionId: expectedHead, replaceStale, clientId: `adopt-${id}`,
  });
  assert.equal((await adopt(head, null)).status, 204);
  assert.equal((await adopt(next, head)).status, 204);
  const decide = (id, status, actor) => call(`/candidates/${id}`, "PATCH", { status }, actor);
  expectError(await decide(a, "withdrawn", owner), 403, "forbidden");
  expectError(await decide(b, "declined", editor), 403, "forbidden");
  expectError(await decide(b, "declined", viewer), 403, "forbidden");
  expectError(await app.call(other + '/candidates/' + a, 'PATCH', { status: 'declined' }, owner.cookie), 404, 'not_found');
  expectError(await decide(next, "declined", owner), 409, "conflict");
  assert.equal((await decide(a, "withdrawn", editor)).status, 204);
  assert.equal((await decide(a, "withdrawn", editor)).status, 204);
  assert.equal((await decide(b, "declined", owner)).status, 204);
  expectError(await decide(a, "declined", owner), 409, "conflict");
  for (const id of [a, b]) expectError(await adopt(id, next, true), 409, "conflict");
  await app.stop(); await app.start();
  const { candidates } = (await call('/candidates', 'GET', undefined, viewer)).data;
  assert.deepEqual(candidates.map(row => [row.id, row.status]), [[pending,'pending'],[b,'declined'],[a,'withdrawn'],[next,'adopted'],[head,'adopted']]);
  assert.ok(candidates.every(row => !row.canWithdraw && !row.canDecline));
  assert.equal((await call('/works/' + a)).data.text, '# proposal-a');
  assert.equal((await call('/works/' + head)).data.adopted, false);
  await decide(pending, 'withdrawn', editor);
  assert.deepEqual((await call('/stage')).data.works.map(row => row.id), [next]);
  const race = await publish('race-candidate', next);
  const attempts = await Promise.all([decide(race, 'withdrawn', editor), adopt(race, next)]);
  assert.deepEqual(attempts.map(r => r.status).sort(), [204,409]);
});

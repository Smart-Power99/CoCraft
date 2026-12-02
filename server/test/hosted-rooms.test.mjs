import assert from "node:assert/strict";
import { test } from "node:test";
import { tokenHash } from "../src/hosted/secrets.mjs";
import { createInvite, createRoom, expectError, hosted, inviteApi, password, register } from "./hosted-helpers.mjs";

test("房间和邀请的创建、预览、注册、加入、过期、撤销与人数上限", { timeout: 15_000 }, async t => {
  const app = await hosted(t, { COCRAFT_ROOM_MAX_MEMBERS: "3" });
  await app.start();
  const owner = await app.setup("小林");
  const room = await createRoom(app, owner, "  协作空间  ");
  const detail = await app.call(room, "GET", undefined, owner.cookie);
  assert.equal(detail.data.room.name, "协作空间");
  assert.equal(detail.data.role, "owner");
  assert.equal(detail.data.rev, 1);
  assert.equal(detail.data.messages[0].event, "room.created");
  assert.deepEqual(detail.data.messages[0].data, { by: { id: owner.data.me.id, name: "小林" } });
  expectError(await app.call("/api/rooms/does-not-exist", "GET", undefined, owner.cookie), 404, "not_found");
  expectError(await app.call(room), 401, "unauthenticated");

  const editorInvite = await createInvite(app, room, owner, "editor", "1d");
  const viewerInvite = await createInvite(app, room, owner, "viewer", "30d");
  const peek = await app.call(inviteApi(editorInvite));
  assert.deepEqual(peek.data.invite, {
    status: "valid", room: { name: "协作空间", memberCount: 1 }, inviter: "小林",
    role: "editor", expiresAt: editorInvite.expiresAt, alreadyMember: false, roomId: null,
  });
  expectError(await app.call("/api/invites/invalid"), 404, "invite_invalid");
  const token = editorInvite.path.split("/").at(-1);
  app.withDatabase(db => {
    const row = db.prepare("SELECT token_hash, token_enc FROM invites WHERE id = ?").get(editorInvite.id);
    assert.equal(row.token_hash, tokenHash(token));
    assert.match(row.token_enc, /^v1\./);
    assert.ok(!row.token_enc.includes(token));
  });
  const registration = nickname => app.call(inviteApi(editorInvite) + "/register", "POST", { nickname, password });
  expectError(await registration("小林"), 409, "nickname_taken");
  expectError(await registration("ＡＩ"), 400, "nickname_reserved");
  const editor = await register(app, editorInvite, "阿周");
  assert.equal((await app.call(room, "GET", undefined, editor.cookie)).data.role, "editor");
  const editorCreated = await createInvite(app, room, editor);
  const editorList = await app.call(room + "/invites", "GET", undefined, editor.cookie);
  assert.deepEqual(editorList.data.invites.map(({ id }) => id), [editorCreated.id]);
  expectError(await app.call(`${room}/invites/${viewerInvite.id}`, "DELETE", {}, editor.cookie), 403, "forbidden");

  const other = await createRoom(app, owner, "另一个房间");
  const secondInvite = await createInvite(app, other, owner, "viewer");
  const viewer = await register(app, secondInvite, "安安");
  expectError(await app.call(room, "GET", undefined, viewer.cookie), 403, "not_member");
  const accept = await app.call(inviteApi(viewerInvite) + "/accept", "POST", {}, viewer.cookie);
  assert.equal(accept.status, 200);
  assert.deepEqual(accept.data, { roomId: editor.data.roomId });
  const already = await app.call(inviteApi(viewerInvite), "GET", undefined, viewer.cookie);
  assert.equal(already.data.invite.alreadyMember, true);
  assert.equal(already.data.invite.roomId, editor.data.roomId);
  assert.equal((await app.call(inviteApi(viewerInvite) + "/accept", "POST", {}, viewer.cookie)).status, 200);
  assert.equal((await app.call(inviteApi(viewerInvite))).data.invite.status, "full");
  expectError(await registration("满员注册"), 409, "room_full");
  assert.equal((await app.call(other, "GET", undefined, editor.cookie)).status, 403);
  expectError(await app.call(room + "/invites", "GET", undefined, viewer.cookie), 403, "forbidden");
  expectError(await app.call(room + "/invites", "POST", { role: "viewer", expiresIn: "7d" }, viewer.cookie), 403, "forbidden");
  const ownerList = await app.call(room + "/invites", "GET", undefined, owner.cookie);
  assert.equal(ownerList.data.invites.find(({ id }) => id === viewerInvite.id).uses, 1);

  app.withDatabase(db => db.prepare("UPDATE invites SET expires_at = ? WHERE id = ?")
    .run("2000-01-01T00:00:00.000Z", editorInvite.id));
  assert.equal((await app.call(inviteApi(editorInvite))).data.invite.status, "expired");
  expectError(await registration("过期注册"), 410, "invite_expired");
  assert.equal((await app.call(`${room}/invites/${editorCreated.id}`, "DELETE", {}, editor.cookie)).status, 204);
  assert.equal((await app.call(inviteApi(editorCreated))).data.invite.status, "revoked");
  expectError(await app.call(inviteApi(editorCreated) + "/accept", "POST", {}, viewer.cookie), 410, "invite_revoked");
  const active = await app.call(room + "/invites", "GET", undefined, owner.cookie);
  assert.deepEqual(active.data.invites.map(({ id }) => id), [viewerInvite.id]);
});

test("角色、房名和离开写入时间线，移除及时撤销事件流及房间权限", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const invite = await createInvite(app, room, owner);
  const editor = await register(app, invite, "编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "访客");
  const editMember = `${room}/members/${editor.data.me.id}`;
  expectError(await app.call(editMember, "PATCH", { role: "viewer" }, editor.cookie), 403, "forbidden");
  expectError(await app.call(room + "/members/" + owner.data.me.id, "DELETE", {}, owner.cookie), 409, "owner_cannot_leave");
  expectError(await app.call(room, "PATCH", { name: "没权限改名" }, editor.cookie), 403, "forbidden");
  const before = (await app.call(room, "GET", undefined, owner.cookie)).data.room;
  const renamed = await app.call(room, "PATCH", { name: "重命名房间" }, owner.cookie);
  assert.deepEqual(renamed.data, { room: { ...before, name: "重命名房间" } });
  assert.equal((await app.call(editMember, "PATCH", { role: "viewer" }, owner.cookie)).data.member.role, "viewer");

  const ownerEvents = await app.events(room + "/events?after=5", owner.cookie);
  const editorEvents = await app.events(room + "/events?after=5", editor.cookie);
  const viewerEvents = await app.events(room + "/events?after=5", viewer.cookie);
  for (const stream of [ownerEvents, editorEvents, viewerEvents]) {
    assert.deepEqual(await stream.next(), { retry: 3000 });
    assert.equal((await stream.next()).event, "auto");
  }
  assert.equal((await app.call(`${room}/invites/${invite.id}`, "DELETE", {}, owner.cookie)).status, 204);
  assert.equal((await app.call(editMember, "DELETE", {}, owner.cookie)).status, 204);
  assert.deepEqual(await editorEvents.next(), { event: "revoked", data: { reason: "removed" } });
  assert.equal(await editorEvents.next(), null);
  expectError(await app.call(room, "GET", undefined, editor.cookie), 403, "not_member");
  expectError(await app.call(room + "/read", "POST", { seq: 6 }, editor.cookie), 403, "not_member");
  expectError(await app.call(room + "/events", "GET", undefined, editor.cookie), 403, "not_member");
  expectError(await app.call(inviteApi(invite) + "/accept", "POST", {}, editor.cookie), 410, "invite_revoked");

  const [ownerRemoved, viewerRemoved] = await Promise.all([ownerEvents.next(), viewerEvents.next()]);
  assert.deepEqual(ownerRemoved, viewerRemoved);
  assert.equal(ownerRemoved.id, 6);
  assert.equal(ownerRemoved.data.event, "member.removed");
  assert.deepEqual(ownerRemoved.data.data.user, { id: editor.data.me.id, name: "编辑" });
  const leave = await app.call(`${room}/members/${viewer.data.me.id}`, "DELETE", {}, viewer.cookie);
  assert.equal(leave.status, 204);
  assert.deepEqual(await viewerEvents.next(), { event: "revoked", data: { reason: "left" } });
  assert.equal(await viewerEvents.next(), null);
  assert.equal((await ownerEvents.next()).data.event, "member.left");
  const newer = await app.call(room + "/messages?before=6&limit=2", "GET", undefined, owner.cookie);
  assert.equal(newer.data.hasMore, true);
  assert.deepEqual(newer.data.messages.map(({ event }) => event), ["room.renamed", "member.role_changed"]);
  const summary = (await app.call("/api/rooms", "GET", undefined, owner.cookie)).data.rooms[0];
  assert.equal(summary.memberCount, 1);
  assert.equal(summary.unread, false);
  assert.equal(summary.lastMessage.authorName, null);
  await ownerEvents.close();
});

test("房主可在部署限定范围内修改 AI 并发并广播，个人对话固定为 1", { timeout: 15_000 }, async t => {
  const app = await hosted(t, { COCRAFT_ROOM_AI_CONCURRENCY_MAX: "5" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "访客");
  const get = (person = owner) => app.call(room, "GET", undefined, person.cookie);
  const patch = (input, person = owner) => app.call(room, "PATCH", input, person.cookie);
  const initial = (await get(viewer)).data;
  assert.equal(initial.aiConcurrency, 3);
  assert.equal(initial.aiConcurrencyMax, 5);
  for (const person of [editor, viewer]) {
    expectError(await patch({ aiConcurrency: 2 }, person), 403, "forbidden");
  }
  for (const aiConcurrency of [0, 6, 2.5, "2"]) {
    expectError(await patch({ name: "不能部分保存", aiConcurrency }), 400, "invalid_input");
  }
  expectError(await patch({ name: "", aiConcurrency: 4 }), 400, "invalid_input");
  assert.equal((await get()).data.rev, initial.rev);
  assert.equal((await get()).data.room.name, initial.room.name);

  const stream = await app.events(`${room}/events?after=${initial.rev}`, viewer.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const updated = await patch({ aiConcurrency: 5 });
  assert.equal(updated.status, 200);
  assert.deepEqual(updated.data, { room: initial.room, aiConcurrency: 5, aiConcurrencyMax: 5 });
  let frame;
  do { frame = await stream.next(); } while (frame && frame.event !== "message");
  assert.equal(frame.id, initial.rev + 1);
  assert.equal(frame.data.event, "room.ai_concurrency_changed");
  assert.deepEqual(frame.data.data, { by: { id: owner.data.me.id, name: "房主" }, aiConcurrency: 5 });
  assert.equal((await get(editor)).data.aiConcurrency, 5);
  const unchanged = await patch({ aiConcurrency: 5 });
  assert.equal(unchanged.status, 200);
  assert.deepEqual(unchanged.data, updated.data);
  assert.equal((await get()).data.rev, frame.id);

  const combined = await patch({ name: "新房名", aiConcurrency: 4 });
  assert.equal(combined.status, 200);
  assert.equal(combined.data.room.name, "新房名");
  assert.equal(combined.data.aiConcurrency, 4);
  await stream.close();
  await app.stop();
  app.env.COCRAFT_ROOM_AI_CONCURRENCY_MAX = "2";
  await app.start();
  const clamped = (await get(viewer)).data;
  assert.equal(clamped.aiConcurrency, 2);
  assert.equal(clamped.aiConcurrencyMax, 2);

  const { chat } = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data;
  const chatPath = "/api/rooms/" + chat.id;
  const privateRoom = (await app.call(chatPath, "GET", undefined, owner.cookie)).data;
  assert.equal(privateRoom.aiConcurrency, 1);
  assert.equal(privateRoom.aiConcurrencyMax, 1);
  expectError(await app.call(chatPath, "PATCH", { aiConcurrency: 2 }, owner.cookie), 404, "not_found");
});

test("SSE 重放尊重 Last-Event-ID，落后超过 500 条时 reset，每人最多六条连接", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  await app.call(room, "PATCH", { name: "第二个名字" }, owner.cookie);
  const replay = await app.events(room + "/events?after=2", owner.cookie, { "Last-Event-ID": "1" });
  assert.deepEqual(await replay.next(), { retry: 3000 });
  assert.equal((await replay.next()).id, 2);
  await replay.close();

  app.withDatabase(db => {
    const id = room.split("/").at(-1);
    db.prepare(`WITH RECURSIVE counter(seq) AS (SELECT 3 UNION ALL SELECT seq + 1 FROM counter WHERE seq < 501)
      INSERT INTO messages (id, room_id, seq, rev, kind, created_at, updated_at)
      SELECT 'history-' || seq, ?, seq, seq, 'system', ?, ? FROM counter`)
      .run(id, "2025-01-01T00:00:00.000Z", "2025-01-01T00:00:00.000Z");
    db.prepare("UPDATE rooms SET seq = 501 WHERE id = ?").run(id);
  });
  const reset = await app.events(room + "/events", owner.cookie);
  assert.deepEqual(await reset.next(), { retry: 3000 });
  assert.deepEqual(await reset.next(), { event: "reset", data: { reason: "too_far_behind" } });
  assert.equal(await reset.next(), null);
  const connections = await Promise.all(Array.from({ length: 6 }, () => app.events(room + "/events?after=501", owner.cookie)));
  expectError(await app.call(room + "/events?after=501", "GET", undefined, owner.cookie), 429, "rate_limited");
  await Promise.all(connections.map(stream => stream.close()));
});

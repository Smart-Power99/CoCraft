import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { createRun } from "../src/harness/core/run.mjs";
import { RunInput, Scope } from "../src/harness/schemas/contracts.mjs";
import { migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createRooms } from "../src/hosted/rooms.mjs";
import { bounded, createInvite, createRoom, expectError, hosted, inviteApi, password, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function fixture(t) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("领域甲");
  const room = await createRoom(app, owner, "共同建造展厅");
  const editor = await register(app, await createInvite(app, room, owner), "领域乙");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听者");
  const call = (path = "", method = "GET", body, actor = owner) => app.call(room + path, method, body, actor.cookie);
  for (const actor of [owner, editor]) assert.equal((await call("/workbench", "POST", {}, actor)).status, 200);
  async function publish(clientId, text, baseId, actor = owner) {
    const result = await call("/works", "POST", { clientId, text, baseId }, actor);
    assert.equal(result.status, 201);
    return result.data.id;
  }
  return { app, upstream, owner, editor, viewer, room, roomId: room.split("/").at(-1), call, publish };
}

async function until(stream, predicate) {
  return bounded((async () => {
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame, "预期事件前SSE断开");
      if (predicate(frame)) return frame;
    }
  })(), "等待领域基线事件超时");
}

test("M0-28 房间及工作区引用必须有匹配水位，输入不能声明采用权或伪造主体", () => {
  const scope = { sessionId: randomUUID(), roomId: randomUUID(), roomContextRevision: 7, visibility: "private" };
  assert.deepEqual(Scope.parse(scope), scope);
  for (const field of ["roomId", "roomContextRevision"]) {
    const broken = { ...scope };
    delete broken[field];
    assert.equal(Scope.safeParse(broken).success, false);
  }
  const input = { clientRequestId: "domain-contract", scope, message: { text: "续做作品" }, artifactId: randomUUID(), baseVersionId: randomUUID() };
  assert.equal(RunInput.safeParse(input).success, true);
  assert.equal(RunInput.safeParse({ ...input, artifactId: undefined }).success, false);
  for (const field of ["actorId", "adopt", "adoptedVersionId", "expectedHead", "role"]) {
    assert.equal(RunInput.safeParse({ ...input, [field]: randomUUID() }).success, false);
  }
  assert.equal(RunInput.safeParse({ ...input, taskId: randomUUID() }).success, true, "仅验证可选引用类型，不声称已有任务表");
});

test("M0-28/29/G0-5 真实房间和私人工作区可绑定并持久化Run，创建Run不改变采用事实", { timeout: 15_000 }, async t => {
  const { app, owner, editor, roomId, call, publish } = await fixture(t);
  const artifactId = await publish("binding-artifact", "# 共享作品\n\n共同基线");
  const baseVersionId = await publish("binding-version", "# 共享作品\n\n第二版", artifactId);
  assert.equal((await call("/confirmations", "POST", { messageId: artifactId, expectedHeadVersionId: null, clientId: "adopt-binding-root" })).status, 204);
  const sessionId = (await call("/workbench")).data.chat.id;
  const editorSession = (await call("/workbench", "GET", undefined, editor)).data.chat.id;
  assert.notEqual(sessionId, editorSession);
  const db = new DatabaseSync(app.database);
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  migrateHarness(db);
  const rooms = createRooms(db, createMessages(db));
  const member = rooms.requireMember(roomId, owner.data.me.id);
  const linked = db.prepare("SELECT * FROM room_workbenches WHERE chat_id=?").get(sessionId);
  assert.equal(linked.user_id, owner.data.me.id);
  assert.equal(linked.room_id, roomId);
  const original = db.prepare("SELECT * FROM room_confirmations WHERE room_id=?").all(roomId);
  const originalMessageCount = db.prepare("SELECT count(*) AS n FROM messages").get().n;
  // Test principal is authenticated by the real HTTP setup. This is a contract
  // consumer, not a production Runtime adapter or a public event authorization policy.
  const repository = createSQLiteRepositories(db, { authorize: access => {
    const current = rooms.requireMember(access.scope.sessionId, owner.data.me.id);
    return access.actorId === owner.data.me.id && current.role !== "viewer"
      && (access.scope.visibility === "private" ? Boolean(current.private_chat) : !current.private_chat);
  } });
  const agent = { id: "domain-workspace", version: 1, kind: "workspace", systemPrompt: "按共享版本引用续做",
    model: { connectionId: "platform-default", modelId: "studio-chat" }, tools: [], skills: [] };
  const input = { clientRequestId: "binding-shared-run", scope: { sessionId: roomId, roomId, visibility: "room", roomContextRevision: member.seq },
    artifactId, baseVersionId, message: { text: "为公共版本生成候选" } };
  const shared = (await repository.runs.create(createRun(input, agent, { actorId: owner.data.me.id, trigger: { kind: "workspace" } }))).run;
  const privateInput = { ...input, clientRequestId: "binding-private-run", scope: { ...input.scope, sessionId, visibility: "private" },
    message: { text: "PRIVATE-DOMAIN-RUN" } };
  const draft = (await repository.runs.create(createRun(privateInput, agent, { actorId: owner.data.me.id, trigger: { kind: "workspace" } }))).run;
  for (const run of [shared, draft]) {
    assert.deepEqual(await repository.runs.get({ runId: run.id }), run);
    const [created] = await repository.events.read({ runId: run.id, afterSeq: 0, limit: 10 });
    assert.deepEqual(created.scope, run.input.scope);
    assert.equal(created.actorId, owner.data.me.id);
    assert.equal(run.input.artifactId, artifactId);
    assert.equal(run.input.baseVersionId, baseVersionId);
    assert.equal(run.input.taskId, undefined);
  }
  assert.throws(() => createRun(input, agent, { actorId: owner.data.me.id, parent: draft, trigger: { kind: "subagent" } }), error => error.code === "forbidden");
  assert.deepEqual(db.prepare("SELECT * FROM room_confirmations WHERE room_id=?").all(roomId), original);
  assert.equal(db.prepare("SELECT count(*) AS n FROM messages").get().n, originalMessageCount);
  assert.equal(rooms.requireMember(roomId, owner.data.me.id).seq, member.seq);
  assert.doesNotMatch(JSON.stringify((await call()).data), /PRIVATE-DOMAIN-RUN/);
  expectError(await app.call(`/api/rooms/${sessionId}`, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(`/api/rooms/${editorSession}`, "GET", undefined, owner.cookie), 404, "not_found");
});

test("R2-06 两个房主会话同基线采用只有一项成功，候选和归因保留", { timeout: 15_000 }, async t => {
  const { app, owner, editor, viewer, roomId, call, publish } = await fixture(t);
  const root = await publish("conflict-root", "# 根作品\n\n原始版本");
  const candidates = [await publish("conflict-owner", "# 候选甲\n\n甲的版本", root),
    await publish("conflict-editor", "# 候选乙\n\n乙的版本", root, editor)];
  assert.equal((await call("/confirmations", "POST", { messageId: root, expectedHeadVersionId: null, clientId: "adopt-conflict-root" })).status, 204);
  const snapshots = await Promise.all([owner, editor].map(actor => call("/stage", "GET", undefined, actor)));
  for (const snapshot of snapshots) assert.equal(snapshot.data.works.find(work => work.adopted).id, root);
  const login = await app.call("/api/session", "POST", { nickname: owner.data.me.name, password });
  assert.equal(login.status, 200);
  const inputs = candidates.map(messageId => ({ messageId, expectedHeadVersionId: root, clientId: `adopt-${messageId}` }));
  expectError(await call("/confirmations", "POST", inputs[1], editor), 403, "forbidden");
  expectError(await call("/confirmations", "POST", { messageId: candidates[0] }), 400, "invalid_input");
  const results = await Promise.all(inputs.map((input, i) => call("/confirmations", "POST", input, [owner, login][i])));
  assert.deepEqual(results.map(result => result.status).sort(), [204, 409]);
  expectError(results.find(result => result.status === 409), 409, "head_changed");
  const rows = app.withDatabase(db => ({
    head: db.prepare("SELECT message_id,confirmed_by FROM room_confirmations WHERE room_id=? AND work_root=?").all(roomId, root),
    events: db.prepare("SELECT seq,reply_to,author_id FROM messages WHERE room_id=? AND event='work.adopted' ORDER BY seq").all(roomId),
  }));
  assert.equal(rows.head.length, 1);
  assert.equal(rows.events.length, 2);
  assert.equal(rows.head[0].message_id, rows.events.at(-1).reply_to);
  assert.equal(rows.head[0].confirmed_by, rows.events.at(-1).author_id);
  const beforeDenied = (await call()).data.rev;
  expectError(await call("/confirmations", "POST", { messageId: root }, viewer), 403, "forbidden");
  expectError(await call("/works", "POST", { clientId: "viewer-denied", text: "非法候选" }, viewer), 403, "forbidden");
  assert.equal((await call()).data.rev, beforeDenied);
  assert.equal((await call("/works/" + root)).data.text, "# 根作品\n\n原始版本");
  for (const [i, versionId] of candidates.entries()) {
    const version = (await call("/works/" + versionId)).data;
    assert.equal(version.baseId, root);
    assert.equal(version.author, ["领域甲", "领域乙"][i]);
    assert.equal(version.versions.length, 3);
  }
  const otherRoom = await createRoom(app, owner, "其他作品房间");
  expectError(await app.call(otherRoom + "/works/" + root, "GET", undefined, owner.cookie), 404, "not_found");
  const winner = inputs.find(input => input.messageId === rows.head[0].message_id);
  const loser = inputs.find(input => input !== winner);
  expectError(await call("/confirmations", "POST", { ...loser, expectedHeadVersionId: winner.messageId }), 409, "stale_base");
  expectError(await call("/confirmations", "POST", { ...winner, messageId: loser.messageId }), 400, "invalid_input");
  assert.equal((await call("/confirmations", "POST", winner)).status, 204);
  assert.equal((await call()).data.rev, beforeDenied, "同一提交重试不产生重复记录");
  expectError(await call("/confirmations/" + winner.messageId, "DELETE", undefined, editor), 403, "forbidden");
  assert.equal((await call("/confirmations", "POST", { ...loser, expectedHeadVersionId: winner.messageId, replaceStale: true })).status, 204);
  assert.equal((await call("/confirmations", "POST", winner)).status, 204);
  assert.equal((await call("/works/" + loser.messageId)).data.headId, loser.messageId);
});

test("M0-30 断线与重新加入按独立公共游标补读，私有草稿不广播，移除断流且旧贡献保留", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, viewer, room, roomId, call, publish } = await fixture(t);
  const root = await publish("rejoin-root", "# 展厅\n\n初始版本");
  const cursor = (await call()).data.rev;
  const disconnected = await app.events(`${room}/events?after=${cursor}`, editor.cookie);
  await disconnected.close();
  const version = await publish("rejoin-candidate", "# 展厅\n\n乙的贡献", root, editor);
  assert.equal((await call("/confirmations", "POST", { messageId: version, expectedHeadVersionId: null, replaceStale: true, clientId: "adopt-rejoin-candidate" })).status, 204);
  const target = (await call()).data.rev;
  const expected = app.withDatabase(db => db.prepare("SELECT id,rev FROM messages WHERE room_id=? AND rev>? ORDER BY rev").all(roomId, cursor));
  // Header wins over the intentionally newer query cursor, as in browser reconnection.
  const reconnected = await app.events(`${room}/events?after=${target}`, editor.cookie, { "Last-Event-ID": String(cursor) });
  const received = [];
  await until(reconnected, frame => {
    if (frame.event === "message") received.push([frame.data.id, frame.id]);
    return frame.event === "message" && frame.id === target;
  });
  assert.deepEqual(received, expected.map(row => [row.id, row.rev]));
  assert.equal(new Set(received.map(([id]) => id)).size, received.length);
  const ownWorkbench = (await call("/workbench", "GET", undefined, editor)).data.chat.id;
  const privatePath = `/api/rooms/${ownWorkbench}`;
  const privateStream = await app.events(privatePath + "/events?after=0", editor.cookie);
  const draft = await app.call(privatePath + "/messages", "POST", { clientId: "domain-private-draft", text: "PRIVATE-DOMAIN-DRAFT", skill: "none" }, editor.cookie);
  assert.equal(draft.status, 201);
  const privateRequest = await upstream.next();
  privateRequest.write("PRIVATE-DOMAIN-DRAFT-RESULT");
  privateRequest.done();
  await until(privateStream, frame => frame.event === "message" && frame.data.id === draft.data.aiMessage.id && frame.data.status === "done");
  await privateStream.close();
  assert.equal((await call()).data.rev, target, "私人生成不能推进公共房间游标");
  assert.doesNotMatch(JSON.stringify((await call()).data), /PRIVATE-DOMAIN-DRAFT/);
  expectError(await app.call(`/api/rooms/${ownWorkbench}/events`, "GET", undefined, owner.cookie), 404, "not_found");
  expectError(await app.call(`/api/rooms/${ownWorkbench}/events`, "GET", undefined, viewer.cookie), 404, "not_found");
  assert.equal((await call(`/members/${editor.data.me.id}`, "DELETE", {}, owner)).status, 204);
  const revoked = await until(reconnected, frame => {
    assert.doesNotMatch(JSON.stringify(frame), /PRIVATE-DOMAIN-DRAFT/);
    assert.ok(![draft.data.message.id, draft.data.aiMessage.id].includes(frame.data?.id), "私人消息或增量不能进入公共SSE");
    return frame.event === "revoked";
  });
  assert.equal(revoked.data.reason, "removed");
  assert.equal(await reconnected.next(), null);
  expectError(await call("/events", "GET", undefined, editor), 403, "not_member");
  expectError(await call("/works/" + version, "GET", undefined, editor), 403, "not_member");
  assert.equal((await app.call(privatePath, "GET", undefined, editor.cookie)).status, 200, "既有私人副本所有权不随父房间移除而删除");
  assert.equal((await call("/works/" + version)).data.author, "领域乙");
  const invitation = await createInvite(app, room, owner);
  assert.equal((await app.call(inviteApi(invitation) + "/accept", "POST", {}, editor.cookie)).status, 200);
  assert.equal((await call("/works/" + version, "GET", undefined, editor)).data.adopted, true);
  const resumed = await app.events(`${room}/events?after=${target}`, editor.cookie);
  const joined = await until(resumed, frame => frame.event === "message" && frame.data.event === "member.joined");
  assert.equal(joined.data.data.user.id, editor.data.me.id);
  assert.equal((await call(`/members/${editor.data.me.id}`, "DELETE", {}, editor)).status, 204);
  assert.equal((await until(resumed, frame => frame.event === "revoked")).data.reason, "left");
  assert.equal((await call("/works/" + version)).data.author, "领域乙");
  await resumed.close();
});

test("M0-30 在途撤权缺口基线：移除后禁止新请求，但旧生成仍提交原归因公共候选", { timeout: 15_000 }, async t => {
  const { app, upstream, owner, editor, room, call, publish } = await fixture(t);
  const root = await publish("revocation-root", "# 展厅\n\n共同版本");
  const cursor = (await call()).data.rev;
  const stream = await app.events(`${room}/events?after=${cursor}`, owner.cookie);
  assert.equal((await call("/operations", "POST", { clientId: "revocation-inflight", baseId: root, text: "乙提交候选" }, editor)).status, 202);
  const request = await upstream.next();
  assert.equal((await call(`/members/${editor.data.me.id}`, "DELETE", {}, owner)).status, 204);
  expectError(await call("/operations", "POST", { clientId: "revocation-denied", baseId: root, text: "再次提交" }, editor), 403, "not_member");
  request.write("# 迟到候选\n\n既有在途任务的结果");
  request.done();
  const done = await until(stream, frame => frame.event === "message" && frame.data.purpose === "operation" && frame.data.kind === "ai" && frame.data.status === "done");
  assert.equal(done.data.author.id, editor.data.me.id);
  const result = (await call("/works/" + done.data.id)).data;
  assert.equal(result.baseId, root);
  assert.equal(result.adopted, false);
  assert.equal(result.author, "领域乙");
  await stream.close();
});

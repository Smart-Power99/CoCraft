import assert from "node:assert/strict";
import { dirname } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { adopt, bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function fixture(t, harness = "1") {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: harness, COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("甲");
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "乙");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听");
  const roomId = room.split("/").at(-1);
  const get = async (actor, path = room) => (await app.call(path, "GET", undefined, actor.cookie)).data;
  const post = (actor, path, input, method = "POST") => app.call(path, method, input, actor.cookie);
  const subscribe = (actor, after, headers) => app.events(room + "/events?cursor=room&after=" + after, actor.cookie, headers);
  async function submit(actor, sessionId, clientId, text) {
    const result = await post(actor, "/api/agent/runs", { sessionId, clientId, text });
    assert.equal(result.status, 202, JSON.stringify(result.data));
    return result.data;
  }
  return { app, upstream, owner, editor, viewer, room, roomId, get, post, subscribe, submit };
}

async function waitFor(get, match, message) {
  return bounded((async () => {
    for (;;) {
      const value = await get();
      if (match(value)) return value;
      await delay(20);
    }
  })(), message);
}

async function through(stream, after, head) {
  const events = [];
  for (let expected = after + 1; expected <= head;) {
    const event = await stream.next();
    assert.ok(event, "SSE 早于预期结束");
    if (event.event !== "room-event") {
      assert.notEqual(event.event, "reset", JSON.stringify(event));
      continue;
    }
    assert.equal(event.id, expected);
    assert.equal(event.data.seq, expected++);
    events.push(event.data);
  }
  return events;
}

test("M2-23～26 并行公开 Run、两会话断线期间的贡献与采用、独立游标及私人隔离", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, viewer, room, roomId, post, get, subscribe, submit } = await fixture(t);
  const privatePath = (await post(owner, room + "/workbench", {})).data.chat.id;
  const privateRun = await submit(owner, privatePath, "journal-private", "仅工作区知道的输入");
  const privateCall = await upstream.next();
  privateCall.write("仅工作区知道的草稿"); privateCall.done();
  await waitFor(() => get(owner, "/api/agent/runs/" + privateRun.runId), x => x.run?.status === "COMPLETED", "私人 Run 未完成");
  expectError(await app.call("/api/rooms/" + privatePath + "/events?cursor=room&after=0", "GET", undefined, editor.cookie), 404, "not_found");
  const first = await submit(owner, roomId, "room-first-parallel", "@CoCraft AI 甲的任务");
  const firstCall = await upstream.next();
  const second = await submit(editor, roomId, "room-second-parallel", "@CoCraft AI 乙的任务");
  const secondCall = await upstream.next();
  for (const call of [firstCall, secondCall]) assert.doesNotMatch(JSON.stringify(call.body), /仅工作区知道/);
  const snapshot = await get(editor);
  assert.deepEqual(new Set(snapshot.activeRuns.map(run => run.runId)), new Set([first.runId, second.runId]));
  assert.equal(snapshot.activeRuns.every(run => run.visibility === "room" && run.sessionId === roomId), true);
  assert.doesNotMatch(JSON.stringify(snapshot), /仅工作区知道|systemPrompt|traceId|toolCall/);

  const connected = await subscribe(owner, snapshot.roomEventSeq);
  const disconnected = await subscribe(editor, snapshot.roomEventSeq);
  await disconnected.next(); await disconnected.close();
  const contribution = await post(owner, room + "/messages", { clientId: "owner-offline-contribution", text: "断线期间的公共贡献" });
  assert.equal(contribution.status, 201);
  const published = await post(owner, room + "/works", { clientId: "first-journal-version", text: "# 共享快照\n\n最初采用版" });
  assert.equal(published.status, 201, JSON.stringify(published.data));
  assert.equal((await post(owner, room + "/confirmations", { messageId: published.data.id, expectedHeadVersionId: null, clientId: "adopt-first-journal" })).status, 204);
  const revised = await post(owner, room + "/works", { clientId: "next-journal-version", text: "# 共享快照\n\n最终采用版", baseId: published.data.id });
  assert.equal(revised.status, 201);
  assert.equal((await post(owner, room + "/confirmations", { messageId: revised.data.id, expectedHeadVersionId: published.data.id, clientId: "adopt-next-journal" })).status, 204);
  assert.equal((await get(viewer, room + "/works/" + revised.data.id)).baseId, published.data.id);
  firstCall.chunk({ reasoning_content: "PRIVATE_RAW_REASONING" });
  secondCall.chunk({ reasoning_content: "PRIVATE_RAW_REASONING" });
  firstCall.write("甲持久输出。"); secondCall.write("乙持久输出。");
  const beforeAttach = await waitFor(() => get(editor), snap =>
    snap.messages.filter(message => /持久输出/.test(message.text)).length === 2, "并行 Run 正文未提交");
  const resumed = await subscribe(editor, 0, { "Last-Event-ID": String(snapshot.roomEventSeq) });
  const [onlineFrames, resumeFrames] = await Promise.all([
    through(connected, snapshot.roomEventSeq, beforeAttach.roomEventSeq),
    through(resumed, snapshot.roomEventSeq, beforeAttach.roomEventSeq),
  ]);
  assert.ok(resumeFrames.some(frame => frame.message?.id === contribution.data.message.id));
  assert.ok(resumeFrames.some(frame => frame.output?.text === "甲持久输出。" || frame.message?.text === "甲持久输出。"));
  const adopted = [{ rootId: published.data.id, versionId: revised.data.id }];
  assert.deepEqual(resumeFrames.filter(frame => frame.adoptedVersions).at(-1).adoptedVersions, adopted);
  for (const data of [onlineFrames, resumeFrames, beforeAttach]) {
    assert.doesNotMatch(JSON.stringify(data), /仅工作区知道|PRIVATE_RAW_REASONING|systemPrompt|traceId|toolCall|draftFingerprint/);
  }
  assert.notEqual(beforeAttach.rev, beforeAttach.roomEventSeq, "Room journal is independent from business revisions");
  assert.equal(resumeFrames.every(frame => frame.roomId === roomId), true);

  firstCall.write("甲终段。"); firstCall.done();
  secondCall.write("乙终段。"); secondCall.done();
  const final = await waitFor(() => get(owner), snap =>
    snap.messages.filter(msg => [first.aiMessageId, second.aiMessageId].includes(msg.id) && msg.status === "done").length === 2, "回复未完成");
  await Promise.all([through(connected, beforeAttach.roomEventSeq, final.roomEventSeq), through(resumed, beforeAttach.roomEventSeq, final.roomEventSeq)]);
  assert.deepEqual(final.adoptedVersions, adopted);
  assert.deepEqual(final.activeRuns, []);
  const after = await get(editor);
  assert.deepEqual(after.messages, final.messages);
  assert.deepEqual(after.adoptedVersions, final.adoptedVersions);
  assert.equal(upstream.requestCount, 3);
  await Promise.all([connected.close(), resumed.close()]);
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT count(*) n FROM room_events WHERE room_id=?").get(privatePath).n, 0);
    assert.equal(db.prepare("SELECT count(*) n FROM room_events WHERE room_id=? AND kind='output'").get(roomId).n >= 2, true);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 10);
  });
});

test("M2-23/24 事务回滚不产生事件，损坏游标重同步，重启仍能从同一水位回放", { timeout: 20_000 }, async t => {
  const { app, owner, editor, room, roomId, post, get, subscribe } = await fixture(t);
  const snap = await get(owner);
  // A real failed SQLite transaction must roll its journal insert and head forward together.
  app.withDatabase(db => {
    db.exec("BEGIN IMMEDIATE");
    db.prepare("UPDATE messages SET rev=rev+1000 WHERE id=?").run(snap.messages[0].id);
    assert.equal(db.prepare("SELECT seq FROM room_event_heads WHERE room_id=?").get(roomId).seq, snap.roomEventSeq + 1);
    db.exec("ROLLBACK");
    assert.equal(db.prepare("SELECT seq FROM room_event_heads WHERE room_id=?").get(roomId).seq, snap.roomEventSeq);
  });
  await post(owner, room + "/messages", { clientId: "journal-restart-first", text: "重启保留" });
  await post(editor, room + "/messages", { clientId: "journal-restart-second", text: "重启后可见" });
  const fresh = await get(owner);
  await app.stop("SIGKILL"); await app.start();
  const replay = await subscribe(editor, snap.roomEventSeq);
  assert.deepEqual((await through(replay, snap.roomEventSeq, fresh.roomEventSeq)).map(e => e.message?.text), ["重启保留", "重启后可见"]);
  await replay.close();
  const invalid = await subscribe(editor, fresh.roomEventSeq + 1);
  await invalid.next();
  assert.deepEqual(await invalid.next(), { event: "reset", data: { reason: "room_history_unavailable" } });
  assert.equal(await invalid.next(), null);
  app.withDatabase(db => db.prepare("DELETE FROM room_events WHERE room_id=? AND seq=?").run(roomId, fresh.roomEventSeq));
  const corrupt = await subscribe(owner, snap.roomEventSeq);
  await corrupt.next();
  assert.equal((await corrupt.next()).event, "reset");
  assert.equal(await corrupt.next(), null);
  const recovered = await get(owner);
  assert.equal(recovered.roomEventSeq, fresh.roomEventSeq);
  assert.equal(recovered.messages.at(-1).text, "重启后可见");
  await post(owner, room + "/messages", { clientId: "journal-reset-continue", text: "重同步后继续" });
  const repairing = await subscribe(owner, recovered.roomEventSeq);
  assert.equal((await through(repairing, recovered.roomEventSeq, recovered.roomEventSeq + 1))[0].message.text, "重同步后继续");
  await repairing.close();

  const tail = (await get(owner)).messages.at(-1);
  app.withDatabase(db => {
    db.exec("BEGIN IMMEDIATE");
    const write = db.prepare("UPDATE messages SET rev=rev+1 WHERE id=?");
    for (let i = 0; i < 520; i++) write.run(tail.id);
    db.exec("COMMIT");
    const { n, first, last } = db.prepare("SELECT count(*) n,min(seq) first,max(seq) last FROM room_events WHERE room_id=?").get(roomId);
    assert.equal(n, 512);
    assert.equal(last - first + 1, 512);
  });
  const trimmed = await subscribe(owner, recovered.roomEventSeq + 1);
  await trimmed.next();
  assert.equal((await trimmed.next()).event, "reset");
  assert.equal(await trimmed.next(), null);
});

test("M2-25 撤权后关闭公开流并阻止在途写入，观众保留读取且仅可授权取消", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, viewer, room, roomId, post, get, subscribe, submit } = await fixture(t);
  const snapshot = await get(editor);
  const publicStream = await subscribe(editor, snapshot.roomEventSeq);
  const ownerRun = await submit(owner, roomId, "room-owner-retains", "@CoCraft AI 房主任务");
  const ownerCall = await upstream.next();
  const memberRun = await submit(editor, roomId, "room-editor-revoked", "@CoCraft AI 编辑任务");
  const memberCall = await upstream.next();
  const memberEvents = await app.events("/api/agent/runs/" + memberRun.runId + "/events", editor.cookie);
  expectError(await post(editor, "/api/agent/runs/" + ownerRun.runId + "/cancel", {}), 403, "forbidden");
  expectError(await post(viewer, "/api/agent/runs/" + memberRun.runId + "/cancel", {}), 403, "forbidden");
  assert.equal((await post(owner, room + "/members/" + editor.data.me.id, {}, "DELETE")).status, 204);
  const remaining = [];
  for (;;) { const frame = await publicStream.next(); if (!frame) break; remaining.push(frame); }
  assert.equal(remaining.at(-1).event, "revoked");
  while (await memberEvents.next()) { /* authorization closes this Run stream */ }
  expectError(await app.call(room, "GET", undefined, editor.cookie), 403, "not_member");
  expectError(await app.call(room + "/events?cursor=room&after=0", "GET", undefined, editor.cookie), 403, "not_member");
  expectError(await app.call("/api/agent/runs/" + memberRun.runId, "GET", undefined, editor.cookie), 403, "not_member");
  expectError(await post(editor, room + "/messages", { clientId: "revoked-contribution", text: "未授权的新增" }), 403, "not_member");
  memberCall.write("撤权后迟到回复"); memberCall.done();
  ownerCall.write("房主正常完成"); ownerCall.done();
  const final = await waitFor(() => get(viewer), snap =>
    snap.messages.some(msg => msg.id === memberRun.aiMessageId && msg.status === "failed")
    && snap.messages.some(msg => msg.id === ownerRun.aiMessageId && msg.status === "done"), "两条回复未结算");
  assert.equal(final.messages.find(m => m.id === memberRun.aiMessageId).error.code, "forbidden");
  assert.doesNotMatch(JSON.stringify(final), /撤权后迟到回复|未授权的新增/);
  assert.equal(final.messages.find(m => m.id === ownerRun.aiMessageId).text, "房主正常完成");
});

test("M2-25 Hosted 1 的兼容作品生成在编辑降为旁听后停止，固定源版本仍可授权读取", { timeout: 15_000 }, async t => {
  const { app, upstream, owner, editor, room, post, get, subscribe } = await fixture(t);
  assert.equal((await post(owner, room + "/workbench", {})).status, 200);
  const base = await post(owner, room + "/works", { clientId: "legacy-base-version", text: "# 原始固定版\n\n固定内容" });
  assert.equal(base.status, 201);
  const latest = await post(owner, room + "/works", { clientId: "legacy-adopted-later",
    text: "# 更新采用版\n\n另一版内容", baseId: base.data.id });
  assert.equal(latest.status, 201);
  await post(owner, room + "/confirmations", { messageId: latest.data.id, expectedHeadVersionId: null, replaceStale: true, clientId: "adopt-later-legacy" });
  const editId = "revoked-live-edit";
  assert.equal((await post(editor, room + "/live-edits", { id: editId, baseId: latest.data.id })).status, 200);
  const rev = await post(editor, room + "/operations", { clientId: "legacy-start-revise", text: "从固定版修改", baseId: base.data.id });
  assert.equal(rev.status, 202, JSON.stringify(rev.data));
  const request = await upstream.next();
  assert.match(JSON.stringify(request.body), /固定内容/);
  request.write("撤权前尚未完成的草稿。");
  const snap = await get(editor);
  const events = await subscribe(editor, snap.roomEventSeq);
  const role = await post(owner, room + "/members/" + editor.data.me.id, { role: "viewer" }, "PATCH");
  assert.equal(role.status, 200);
  expectError(await post(editor, room + "/live-edits/" + editId, { text: "继续编辑", cursor: 0, revision: 1 }, "PATCH"), 403, "forbidden");
  assert.equal((await post(owner, room + "/live-edits", { id: "owner-new-edit", baseId: latest.data.id })).status, 200);
  request.write("撤权后迟到的草稿。"); request.done();
  const list = await waitFor(() => get(editor, room + "/operations"), response =>
    response.operations.some(op => op.baseId === base.data.id && op.status === "failed"), "旧任务未收敛");
  assert.ok(list.operations.some(op => op.status === "failed" && op.error.includes("权限")));
  assert.equal((await get(editor)).role, "viewer");
  assert.equal((await get(editor, room + "/works/" + base.data.id)).text, "# 原始固定版\n\n固定内容");
  const next = await get(editor);
  assert.ok((await through(events, snap.roomEventSeq, next.roomEventSeq)).some(e => e.message?.event === "member.role_changed"));
  await events.close();
});

test("M2-23 开关升级与回退保留旧 Room 和续读路径，默认 0 不创建日志表", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, room, roomId, post, get } = await fixture(t, "0");
  await post(owner, room + "/messages", { clientId: "journal-before-enable", text: "迁移前历史" });
  const old = await get(owner);
  assert.equal(old.roomEventSeq, undefined);
  assert.equal(app.withDatabase(db => db.prepare("SELECT 1 FROM sqlite_master WHERE name='room_events'").get()), undefined);
  expectError(await app.call(room + "/events?cursor=room&after=0", "GET", undefined, owner.cookie), 404, "not_found");
  await app.stop();
  const enabled = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_DATA_DIR: dirname(app.database) });
  await enabled.start();
  const snap = (await enabled.call(room, "GET", undefined, owner.cookie)).data;
  assert.equal(snap.roomEventSeq, 0); assert.equal(snap.rev, old.rev);
  assert.equal(snap.messages.at(-1).text, "迁移前历史");
  assert.equal((await enabled.call(room + "/messages", "POST", { clientId: "journal-enabled-now", text: "开启后历史" }, owner.cookie)).status, 201);
  assert.equal(app.withDatabase(db => db.prepare("SELECT seq FROM room_event_heads WHERE room_id=?").get(roomId).seq), 1);
  await enabled.stop();
  await app.start();
  const rollback = await get(owner);
  assert.equal(rollback.roomEventSeq, undefined);
  assert.equal(rollback.messages.at(-1).text, "开启后历史");
  const live = await app.events(room + "/events?after=" + rollback.rev, owner.cookie);
  await live.next(); assert.equal((await live.next()).event, "auto");
  await post(owner, room + "/messages", { clientId: "journal-back-to-legacy", text: "回退后历史" });
  assert.equal((await live.next()).data.text, "回退后历史");
  await live.close();
  await app.stop();
  await enabled.start();
  const reread = await enabled.events(room + "/events?cursor=room&after=1", owner.cookie);
  assert.equal((await through(reread, 1, 2))[0].message.text, "回退后历史");
  await reread.close();
  await enabled.stop();
});

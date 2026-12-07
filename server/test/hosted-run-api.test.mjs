import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { hosted, createRoom, createInvite, register, expectError, bounded, password } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { compactRunHistory } from "../src/hosted/run-retention.mjs";

const root = "/api/agent/runs";
async function fixture(t, overrides = {}) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0", ...overrides });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听");
  const sessionId = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  return { app, upstream, owner, editor, viewer, room, sessionId };
}

async function enqueue(app, sessionId, actor, clientId, text = clientId) {
  const result = await app.call(root, "POST", { sessionId, clientId, text }, actor.cookie);
  assert.equal(result.status, 202, JSON.stringify(result.data));
  return result.data.runId;
}

test("M2-04 单槽按用户公平调度，满队拒绝且私有会话FIFO沿已提交上下文继续", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, room, sessionId } = await fixture(t, { COCRAFT_AI_CONCURRENCY: "1" });
  const firstId = await enqueue(app, sessionId, owner, "first-fifo");
  const first = await upstream.next();
  const secondId = await enqueue(app, sessionId, owner, "second-fifo");
  const cancelId = await enqueue(app, sessionId, owner, "cancel-fifo");
  const roomId = room.split("/").at(-1);
  const guestId = await enqueue(app, roomId, editor, "guest-fifo", "@CoCraft AI 另一位用户的任务");
  const lastId = await enqueue(app, sessionId, owner, "final-fifo");
  expectError(await app.call(root, "POST", { sessionId, clientId: "overflow-fifo", text: "不接纳" }, owner.cookie), 503, "ai_capacity");
  assert.equal((await waitRun(app, secondId, owner, r => r.status === "QUEUED")).status, "QUEUED");
  assert.equal(upstream.requestCount, 1);
  assert.equal((await app.call(`${root}/${cancelId}/cancel`, "POST", {}, owner.cookie)).data.run.status, "CANCELLED");
  assert.equal((await waitRun(app, cancelId, owner)).status, "CANCELLED");
  assert.equal(upstream.requestCount, 1);
  first.write("前一轮已提交的回答"); first.done();
  await waitRun(app, firstId, owner);
  const guest = await upstream.next();
  assert.match(JSON.stringify(guest.body.messages), /另一位用户的任务/);
  guest.write("公共回答"); guest.done();
  await waitRun(app, guestId, editor);
  const second = await upstream.next();
  assert.deepEqual(second.body.messages.slice(-2).map(x => x.content), ["前一轮已提交的回答", "second-fifo"]);
  second.write("第二轮回答"); second.done();
  await waitRun(app, secondId, owner);
  const last = await upstream.next();
  assert.equal(last.body.messages.at(-1).content, "final-fifo");
  last.write("最后一轮回答"); last.done();
  await waitRun(app, lastId, owner);
  assert.equal(upstream.requestCount, 4);
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT count(*) n FROM messages WHERE client_id='overflow-fifo'").get().n, 0);
    assert.equal(db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(cancelId).attempt, 0);
  });
});

test("M2-04/05 房间和用户额度分开限制，持久取消释放执行槽并继续其他用户的工作", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, room } = await fixture(t, { COCRAFT_AI_CONCURRENCY: "4" });
  const secondRoom = await createRoom(app, owner, "第二个房间");
  const thirdRoom = await createRoom(app, owner, "第三个房间");
  const id = pathname => pathname.split("/").at(-1);
  assert.equal((await app.call(room, "PATCH", { aiConcurrency: 1 }, owner.cookie)).status, 200);
  const firstId = await enqueue(app, id(room), owner, "owner-room-one", "@CoCraft AI 第一间房");
  const first = await upstream.next();
  const guestId = await enqueue(app, id(room), editor, "guest-room-one", "@CoCraft AI 同房等待");
  await waitRun(app, guestId, editor, r => r.status === "QUEUED");
  const secondId = await enqueue(app, id(secondRoom), owner, "owner-room-two", "@CoCraft AI 第二间房");
  const second = await upstream.next();
  const thirdId = await enqueue(app, id(thirdRoom), owner, "owner-room-three", "@CoCraft AI 同人等待");
  await waitRun(app, thirdId, owner, r => r.status === "QUEUED");
  assert.equal(upstream.requestCount, 2);
  assert.equal((await app.call(`${root}/${firstId}/cancel`, "POST", {}, owner.cookie)).status, 202);
  await bounded(first.closed, "取消未唤醒Worker关闭模型流");
  assert.equal((await waitRun(app, firstId, owner)).status, "CANCELLED");
  const more = [await upstream.next(), await upstream.next()];
  assert.ok(more.some(call => JSON.stringify(call.body.messages).includes("同房等待")));
  assert.ok(more.some(call => JSON.stringify(call.body.messages).includes("同人等待")));
  for (const call of [second, ...more]) { call.write("完成"); call.done(); }
  await Promise.all([waitRun(app, secondId, owner), waitRun(app, thirdId, owner), waitRun(app, guestId, editor)]);
  assert.equal(upstream.requestCount, 4);
});

test("M2-04 当前恢复边界会明确结算进程退出时从未领取的Run", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t, { COCRAFT_AI_CONCURRENCY: "1" });
  await enqueue(app, sessionId, owner, "before-kill-active");
  await upstream.next();
  const queued = await enqueue(app, sessionId, owner, "before-kill-queued");
  await waitRun(app, queued, owner, r => r.status === "QUEUED");
  await app.stop("SIGKILL");
  await app.start();
  const failed = await waitRun(app, queued, owner);
  assert.equal(failed.status, "FAILED");
  assert.equal(failed.error.code, "interrupted");
  assert.equal(upstream.requestCount, 1);
});

test("M2-04 排队成员撤权后任务以forbidden结算，无法调用模型", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, sessionId, room } = await fixture(t, { COCRAFT_AI_CONCURRENCY: "1" });
  await enqueue(app, sessionId, owner, "blocked-capacity");
  const active = await upstream.next();
  const queued = await enqueue(app, room.split("/").at(-1), editor, "blocked-revoked", "@CoCraft AI 排队期间离开");
  await waitRun(app, queued, owner, r => r.status === "QUEUED");
  assert.equal((await app.call(room + "/members/" + editor.data.me.id, "DELETE", {}, editor.cookie)).status, 204);
  const failed = await waitRun(app, queued, owner);
  assert.equal(failed.status, "FAILED"); assert.equal(failed.error.code, "forbidden");
  active.write("原任务完成"); active.done();
  assert.equal(upstream.requestCount, 1);
});
async function waitRun(app, runId, actor, select = r => ["COMPLETED", "CANCELLED", "FAILED"].includes(r.status)) {
  return bounded((async () => {
    for (;;) {
      const result = await app.call(`${root}/${runId}`, "GET", undefined, actor.cookie);
      assert.equal(result.status, 200, JSON.stringify(result.data));
      if (select(result.data.run)) return result.data.run;
      await delay(20);
    }
  })(), "Run 未到达预期状态");
}
async function frames(stream) {
  const all = [];
  for (;;) { const frame = await stream.next(); if (!frame) return all; if (frame.event) all.push(frame); }
}

test("M2-01/02 真实HTTP提交返回Run、独立订阅/断线后台完成、重连分页与同号幂等", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t);
  const input = { sessionId, clientId: "m2-independent-01", text: "私人输入标记", skill: "none" };
  const created = await app.call(root, "POST", input, owner.cookie);
  assert.equal(created.status, 202, JSON.stringify(created.data));
  const { runId, aiMessageId } = created.data;
  const concurrentDuplicate = await app.call(root, "POST", input, owner.cookie);
  assert.equal(concurrentDuplicate.status, 200); assert.equal(concurrentDuplicate.data.runId, runId);
  const request = await upstream.next();
  const first = await app.events(`${root}/${runId}/events`, owner.cookie);
  assert.equal((await first.next()).retry, 1000);
  const seen = await first.next();
  assert.equal(seen.data.seq, 1);
  await first.close();
  request.write("已断线期间的完整回答"); request.done();
  const completed = await waitRun(app, runId, owner);
  assert.equal(completed.status, "COMPLETED"); assert.equal(completed.text, "已断线期间的完整回答");
  assert.equal(completed.aiMessageId, aiMessageId);
  assert.equal(completed.definition, undefined); assert.equal(completed.input, undefined);
  const replay = await app.events(`${root}/${runId}/events?after=0`, owner.cookie);
  const events = await frames(replay);
  assert.deepEqual(events.map(e => e.data.seq), Array.from({ length: completed.lastEventSeq }, (_, n) => n + 1));
  assert.equal(new Set(events.map(e => e.data.id)).size, events.length);
  assert.ok(!JSON.stringify(events).includes("私人输入标记"));
  const resumed = await frames(await app.events(`${root}/${runId}/events?after=0`, owner.cookie, { "Last-Event-ID": "1" }));
  assert.deepEqual(resumed, events.slice(1));
  const duplicate = await app.call(root, "POST", input, owner.cookie);
  assert.equal(duplicate.status, 200); assert.equal(duplicate.data.runId, runId);
  assert.equal(upstream.requestCount, 1);
  const list = await app.call(`${root}?sessionId=${sessionId}&limit=1`, "GET", undefined, owner.cookie);
  assert.deepEqual(list.data.runs.map(r => r.runId), [runId]);
  assert.deepEqual((await app.call(`${root}?sessionId=${sessionId}&before=${runId}`, "GET", undefined, owner.cookie)).data.runs, []);
  app.withDatabase(db => {
    const queued = db.prepare("SELECT * FROM agent_run_queue WHERE run_id=?").get(runId);
    assert.equal(queued.attempt, 1); assert.equal(queued.fencing_token, 1); assert.ok(queued.lease_owner);
  });
});

test("M2-02 Run查询/列表/回放/取消资源隔离、公共白名单及房主管理取消", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, viewer, room, sessionId } = await fixture(t);
  const personal = await app.call(root, "POST", { sessionId, clientId: "m2-permission-01", text: "私人秘密" }, owner.cookie);
  assert.equal(personal.status, 202, JSON.stringify(personal.data));
  const privateRequest = await upstream.next();
  privateRequest.write("私人回复"); privateRequest.done();
  await waitRun(app, personal.data.runId, owner);
  for (const suffix of ["", "/events"]) expectError(await app.call(`${root}/${personal.data.runId}${suffix}`, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(`${root}?sessionId=${sessionId}`, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(`${root}/${personal.data.runId}/cancel`, "POST", {}, editor.cookie), 404, "not_found");
  const roomId = room.split("/").at(-1);
  const made = await app.call(root, "POST", { sessionId: roomId, clientId: "m2-public-run-01", text: "@CoCraft AI 公共问题" }, editor.cookie);
  assert.equal(made.status, 202, JSON.stringify(made.data));
  const publicRequest = await upstream.next();
  assert.ok(!JSON.stringify(publicRequest.body).includes("私人秘密"));
  publicRequest.write("公开前缀");
  await waitRun(app, made.data.runId, owner, r => r.text === "公开前缀");
  expectError(await app.call(`${root}/${made.data.runId}/cancel`, "POST", {}, viewer.cookie), 403, "forbidden");
  const stopped = await app.call(`${root}/${made.data.runId}/cancel`, "POST", {}, owner.cookie);
  assert.equal(stopped.status, 202, JSON.stringify(stopped.data));
  assert.ok(["CANCELLING", "CANCELLED"].includes(stopped.data.run.status));
  assert.equal((await waitRun(app, made.data.runId, owner)).status, "CANCELLED");
  assert.equal((await app.call(`${root}/${made.data.runId}/cancel`, "POST", {}, owner.cookie)).status, 202);
  const publicEvents = await frames(await app.events(`${root}/${made.data.runId}/events`, viewer.cookie));
  assert.equal(publicEvents.find(e => e.data.type === "run.cancelling").data.payload.cancelledBy, owner.data.me.id);
  assert.ok(!/私人|systemPrompt|traceId|reasoning|toolCall|apiKey/.test(JSON.stringify(publicEvents)));
  assert.equal(upstream.requestCount, 2);
});

test("M2-02/11 持久取消在失约后明确结算为失败，权限撤销关闭订阅", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, room } = await fixture(t);
  const roomId = room.split("/").at(-1);
  const made = await app.call(root, "POST", { sessionId: roomId, clientId: "m2-revoke-0001", text: "@CoCraft AI 撤权" }, owner.cookie);
  const request = await upstream.next();
  expectError(await app.call(`${root}/${made.data.runId}/cancel`, "POST", {}, editor.cookie), 403, "forbidden");
  const subscription = await app.events(`${root}/${made.data.runId}/events`, editor.cookie);
  await subscription.next();
  const extra = [];
  for (let n = 0; n < 5; n++) {
    const stream = await app.events(`${root}/${made.data.runId}/events`, editor.cookie);
    await stream.next(); extra.push(stream);
  }
  expectError(await app.call(`${root}/${made.data.runId}/events`, "GET", undefined, editor.cookie), 429, "rate_limited");
  await Promise.all(extra.map(stream => stream.close()));
  assert.equal((await app.call(room + "/members/" + editor.data.me.id, "DELETE", {}, editor.cookie)).status, 204);
  const rest = await frames(subscription);
  assert.ok(rest.length < 20);
  expectError(await app.call(`${root}/${made.data.runId}`, "GET", undefined, editor.cookie), 403, "not_member");
  request.write("已提交前缀");
  await waitRun(app, made.data.runId, owner, r => r.text === "已提交前缀");
  await app.stop("SIGKILL");
  await app.start();
  const cancel = await app.call(`${root}/${made.data.runId}/cancel`, "POST", {}, owner.cookie);
  assert.equal(cancel.status, 202, JSON.stringify(cancel.data));
  assert.equal(cancel.data.run.status, "CANCELLING");
  await app.stop(); await app.start();
  const waiting = (await app.call(`${root}/${made.data.runId}`, "GET", undefined, owner.cookie)).data.run;
  assert.equal(waiting.status, "CANCELLING"); assert.equal(waiting.text, "已提交前缀");
  app.withDatabase(db => db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, made.data.runId));
  const failed = await waitRun(app, made.data.runId, owner);
  assert.equal(failed.status, "FAILED"); assert.equal(failed.error.code, "cancellation_failed");
  assert.equal(failed.text, "已提交前缀");
  assert.equal(upstream.requestCount, 1);
});

test("M2-01/02 不信任actor/scope/配置，禁用态不增加路由或Harness表", { timeout: 15_000 }, async t => {
  const { app, owner, editor, sessionId, room } = await fixture(t);
  const input = { sessionId, clientId: "m2-invalid-0001", text: "问题" };
  expectError(await app.call(root, "POST", { ...input, actorId: editor.data.me.id }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(root, "POST", { ...input, sessionId: room.split("/").at(-1) }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(root, "POST", input), 401, "unauthenticated");
  expectError(await app.call(`${root}?sessionId=${sessionId}&limit=0`, "GET", undefined, owner.cookie), 400, "invalid_input");
  const disabled = await hosted(t, { HARNESS_ENABLED: "0" }); await disabled.start();
  expectError(await disabled.call(root, "GET"), 404, "not_found");
  disabled.withDatabase(db => assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_run_queue'").get(), undefined));
});

test("M2-15～17/20/21 私人会话快照游标接续实时流、跨会话取消队列项，刷新不提交模型", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, sessionId } = await fixture(t, { COCRAFT_AI_CONCURRENCY: "1" });
  const chatPath = "/api/rooms/" + sessionId;
  const device = await app.call("/api/session", "POST", { nickname: "房主", password });
  assert.equal(device.status, 200, JSON.stringify(device.data));
  assert.notEqual(device.cookie, owner.cookie);
  const first = await enqueue(app, sessionId, owner, "resume-stream-first");
  const model = await upstream.next();
  model.write("独立快照前缀");
  const checkpoint = await waitRun(app, first, owner, run => run.text === "独立快照前缀");
  const second = await enqueue(app, sessionId, owner, "resume-stream-queued");
  const snap = await app.call(chatPath, "GET", undefined, device.cookie);
  assert.equal(snap.data.runApi, true);
  assert.deepEqual(snap.data.activeRuns.map(task => [task.runId, task.status]), [[first, "RUNNING"], [second, "QUEUED"]]);
  assert.equal(snap.data.messages.find(item => item.id === checkpoint.aiMessageId).text, checkpoint.text);
  const seed = snap.data.activeRuns[0];
  assert.equal(seed.lastEventSeq, checkpoint.lastEventSeq);
  assert.equal(seed.text, checkpoint.text);
  expectError(await app.call(chatPath, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(root + "?sessionId=" + sessionId + "&active=1", "GET", undefined, editor.cookie), 404, "not_found");
  assert.ok(!JSON.stringify(model.body).includes("resume-stream-queued"));
  assert.equal((await app.call(root + "/" + second + "/cancel", "POST", {}, device.cookie)).data.run.status, "CANCELLED");
  await waitRun(app, second, owner);
  // These bytes commit after the snapshot and before the client attaches.
  model.write(" 中间"); await waitRun(app, first, owner, run => run.text.endsWith("中间"));
  const events = await app.events(root + "/" + first + "/events?after=0", device.cookie, { "Last-Event-ID": String(seed.lastEventSeq) });
  await events.next();
  const firstFrame = await events.next();
  assert.equal(firstFrame.id, seed.lastEventSeq + 1);
  model.write(" 实时"); model.done();
  const rest = [firstFrame, ...await frames(events)];
  const finished = await waitRun(app, first, owner);
  assert.deepEqual(rest.map(e => e.id), Array.from({ length: finished.lastEventSeq - seed.lastEventSeq }, (_, i) => seed.lastEventSeq + i + 1));
  assert.equal(seed.text + rest.filter(e => e.data.type === "message.delta").map(e => e.data.payload.text).join(""), finished.text);
  assert.equal(upstream.requestCount, 1);
  app.withDatabase(db => assert.equal(db.prepare("SELECT attempt FROM agent_run_queue WHERE run_id=?").get(second).attempt, 0));
});

test("M2-18/19/21 私人问题编辑创建独立分支，支持分页和切换，公共会话保持原时间线", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, editor, room, sessionId } = await fixture(t);
  const path = "/api/rooms/" + sessionId;
  const post = (input, actor = owner) => app.call(root, "POST", { sessionId, ...input }, actor.cookie);
  const original = await post({ clientId: "branch-original", text: "原问题", parentId: null });
  assert.equal(original.status, 202, JSON.stringify(original.data));
  const first = await upstream.next(); first.write("原回答"); first.done();
  await waitRun(app, original.data.runId, owner);
  const followup = await post({ clientId: "branch-followup", text: "原分支延续", parentId: original.data.aiMessageId });
  assert.equal(followup.status, 202, JSON.stringify(followup.data));
  const follow = await upstream.next(); follow.write("延续回答"); follow.done();
  await waitRun(app, followup.data.runId, owner);
  const edit = { clientId: "branch-edit", text: "修改的问题", editMessageId: original.data.messageId, parentId: followup.data.aiMessageId };
  expectError(await post({ ...edit, parentId: original.data.aiMessageId }), 409, "branch_changed");
  expectError(await post(edit, editor), 404, "not_found");
  const changed = await post(edit);
  assert.equal(changed.status, 202, JSON.stringify(changed.data));
  assert.deepEqual(changed.data.branch.messages.map(m => m.id), [changed.data.messageId, changed.data.aiMessageId]);
  assert.equal(changed.data.branch.messages[0].branches.previousId, original.data.messageId);
  const reply = await upstream.next();
  assert.doesNotMatch(JSON.stringify(reply.body.messages), /原问题|原回答|原分支延续/);
  reply.write("修改回答"); reply.done();
  await waitRun(app, changed.data.runId, owner);
  const selects = id => app.call(path + "/messages/" + id + "/select", "POST", {}, owner.cookie);
  const older = await selects(original.data.messageId);
  assert.equal(older.status, 200, JSON.stringify(older.data));
  assert.deepEqual(older.data.messages.filter(m => m.kind === "user").map(m => m.text), ["原问题", "原分支延续"]);
  assert.equal(older.data.messages[0].branches.nextId, changed.data.messageId);
  const page = (await app.call(path + "/messages?limit=2", "GET", undefined, owner.cookie)).data;
  assert.equal(page.hasMore, true);
  const secondPage = (await app.call(path + "/messages?limit=2&before=" + page.messages[0].seq, "GET", undefined, owner.cookie)).data;
  assert.equal(secondPage.branchRevision, page.branchRevision);
  assert.deepEqual(secondPage.messages.map(m => m.id), [original.data.messageId, original.data.aiMessageId]);
  const retryEdit = await post(edit);
  assert.equal(retryEdit.status, 200); assert.equal(retryEdit.data.runId, changed.data.runId);
  assert.equal((await app.call(path, "GET", undefined, owner.cookie)).data.branchRevision, older.data.branchRevision);
  assert.equal((await selects(changed.data.messageId)).data.messages[0].text, "修改的问题");
  const publicMessage = await app.call(room + "/messages", "POST", { clientId: "public-message-history", text: "公共历史" }, editor.cookie);
  assert.equal(publicMessage.status, 201);
  const publicId = publicMessage.data.message.id;
  expectError(await app.call(root, "POST", { sessionId: room.split("/").at(-1),
    clientId: "public-edit-attempt", text: "@CoCraft AI 公共历史", editMessageId: publicId }, editor.cookie), 404, "not_found");
  expectError(await app.call(room + "/messages/" + publicId + "/select", "POST", {}, editor.cookie), 404, "not_found");
  const publicSnapshot = (await app.call(room, "GET", undefined, owner.cookie)).data;
  assert.equal(publicSnapshot.messages.find(m => m.id === publicId).text, "公共历史");
  assert.doesNotMatch(JSON.stringify(publicSnapshot), /修改的问题|原问题/);
  assert.deepEqual(publicSnapshot.activeRuns, []);
  assert.equal(upstream.requestCount, 3);
});

test("M2-16/22 序号缺口和超前游标触发同步；压缩保存终态锚点，对活动数据无影响", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, sessionId } = await fixture(t);
  const first = await enqueue(app, sessionId, owner, "retention-terminal");
  const model = await upstream.next();
  model.write("可恢复的持久回答"); model.done();
  const done = await waitRun(app, first, owner);
  const messagePath = "/api/rooms/" + sessionId + "/messages/" + done.aiMessageId;
  await bounded((async () => {
    while ((await app.call(messagePath, "GET", undefined, owner.cookie)).data.message?.status !== "done") await delay(20);
  })(), "未投影终态");
  const active = await enqueue(app, sessionId, owner, "retention-active");
  const ongoing = await upstream.next();
  const getFrames = (id, after) => app.events(root + "/" + id + "/events?after=" + after, owner.cookie).then(frames);
  const reset = after => [{ event: "resync-required", data: { after, code: "event_history_unavailable" } }];
  assert.deepEqual(await getFrames(first, done.lastEventSeq + 1), reset(done.lastEventSeq + 1));
  app.withDatabase(db => db.prepare("DELETE FROM agent_events WHERE run_id=? AND seq=2").run(first));
  assert.deepEqual(await getFrames(first, 0), reset(0));
  app.withDatabase(db => {
    const count = id => db.prepare("SELECT count(*) AS n FROM agent_events WHERE run_id=?").get(id).n;
    const recent = count(active);
    assert.deepEqual(compactRunHistory(db, { before: "2000-01-01" }), { runs: 0, checkpoints: 0, events: 0 });
    const result = compactRunHistory(db, { before: "2099-01-01" });
    assert.equal(result.runs, 1); assert.ok(result.checkpoints > 0); assert.ok(result.events > 0);
    assert.equal(count(active), recent);
    assert.deepEqual(db.prepare("SELECT seq FROM agent_events WHERE run_id=?").all(first).map(x => x.seq), [done.lastEventSeq]);
    assert.deepEqual(db.prepare("SELECT last_event_seq FROM agent_checkpoints WHERE run_id=?").all(first).map(x => x.last_event_seq), [done.lastEventSeq]);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.deepEqual(compactRunHistory(db, { before: "2099-01-01" }), { runs: 0, checkpoints: 0, events: 0 });
  });
  assert.deepEqual(await getFrames(first, 0), reset(0));
  assert.deepEqual(await getFrames(first, done.lastEventSeq), []);
  const restored = await waitRun(app, first, owner);
  assert.deepEqual(restored, done);
  assert.equal((await app.call(messagePath, "GET", undefined, owner.cookie)).data.message.text, done.text);
  ongoing.write("活动任务仍能继续"); ongoing.done();
  assert.equal((await waitRun(app, active, owner)).text, "活动任务仍能继续");
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { adopt, bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function until(read) {
  return bounded((async () => {
    for (;;) { const value = await read(); if (value) return value; await delay(20); }
  })(), "多人共创状态未收敛");
}
async function fixture(t) {
  const gateway = await fakeUpstream(t);
  const app = await hosted(t, { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("房主甲");
  const room = await createRoom(app, owner, "多人创作");
  const editor = await register(app, await createInvite(app, room, owner), "编辑乙");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "只读丙");
  const call = (path, method = "GET", input, actor = owner) => app.call(path, method, input, actor?.cookie);
  const get = async (path = room, actor = owner) => (await call(path, "GET", undefined, actor)).data;
  const publish = (actor, clientId, text, baseId) => call(room + "/works", "POST", { direct: true, clientId, text, baseId }, actor);
  return { app, gateway, owner, editor, viewer, room, call, get, publish };
}

test("M5-32 现有成员权限覆盖查看/创作/发布/采用、邀请加入、降权与离开，不抹除贡献", { timeout: 15_000 }, async t => {
  const { app, owner, editor, viewer, room, call, get, publish } = await fixture(t);
  const base = await publish(owner, "multiplayer-base", "# 共同作品\n\n初稿");
  assert.equal(base.status, 201);
  for (const actor of [owner, editor, viewer]) assert.equal((await call(`${room}/works/${base.data.id}`, "GET", undefined, actor)).status, 200);
  expectError(await publish(viewer, "readonly-publish", "只读不能发布"), 403, "forbidden");
  expectError(await call(room + "/operations", "POST", { clientId: "readonly-create", text: "创作" }, viewer), 403, "forbidden");
  expectError(await adopt(app, room, editor, base.data.id), 403, "forbidden");
  expectError(await adopt(app, room, viewer, base.data.id), 403, "forbidden");
  assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  const contribution = await publish(editor, "editor-contribute", "# 共同作品\n\n编辑的候选", base.data.id);
  assert.equal(contribution.status, 201);
  assert.equal((await call(`${room}/members/${editor.data.me.id}`, "PATCH", { role: "viewer" })).status, 200);
  expectError(await publish(editor, "downgraded-publish", "降权后不能发布", base.data.id), 403, "forbidden");
  assert.equal((await call(`${room}/works/${contribution.data.id}`, "GET", undefined, editor)).status, 200);
  assert.equal((await call(`${room}/members/${editor.data.me.id}`, "PATCH", { role: "editor" })).status, 200);
  const invite = await createInvite(app, room, editor);
  assert.equal((await call(room + "/invites", "POST", { role: "viewer", expiresIn: "1d" }, editor)).status, 201);
  const joined = await register(app, invite, "接续丁");
  assert.equal((await get(room, joined)).role, "editor");
  const stream = await app.events(room + "/events?cursor=room&after=" + (await get(room, editor)).roomEventSeq, editor.cookie);
  await stream.next();
  assert.equal((await call(`${room}/members/${editor.data.me.id}`, "DELETE", {}, editor)).status, 204);
  let revoked;
  do { revoked = await stream.next(); assert.ok(revoked); } while (revoked.event !== "revoked");
  assert.deepEqual(revoked, { event: "revoked", data: { reason: "left" } });
  await stream.close();
  expectError(await call(room, "GET", undefined, editor), 403, "not_member");
  expectError(await call(`${room}/works/${contribution.data.id}/download`, "GET", undefined, editor), 403, "not_member");
  assert.equal((await get(`${room}/works/${contribution.data.id}`, joined)).text, "# 共同作品\n\n编辑的候选");
  expectError(await call(`${room}/members/${owner.data.me.id}`, "DELETE", {}), 409, "owner_cannot_leave");
});

test("M5-34/36 私人生成分享后，公共旧 SSE 回放不暴露私人 Run 标识或上下文", { timeout: 15_000 }, async t => {
  const { app, gateway, owner, editor, viewer, room, call, get } = await fixture(t);
  const chatId = (await call(room + "/workbench", "POST", {})).data.chat.id;
  const privateRun = await call("/api/agent/runs", "POST", { sessionId: chatId, clientId: "private-for-room", text: "PRIVATE_COLLAB_INPUT" });
  assert.equal(privateRun.status, 202);
  const model = await gateway.next(); model.chunk({ reasoning_content: "PRIVATE_COLLAB_REASONING" });
  model.write("# 明确共享的文稿\n\n只分享这一份成稿。"); model.done();
  await until(async () => (await get(`/api/agent/runs/${privateRun.data.runId}`)).run.status === "COMPLETED");
  const before = await get(room, editor);
  assert.doesNotMatch(JSON.stringify(before), /PRIVATE_COLLAB|明确共享的文稿/);
  expectError(await call(`/api/rooms/${chatId}`, "GET", undefined, editor), 404, "not_found");
  expectError(await call(`/api/agent/runs/${privateRun.data.runId}`, "GET", undefined, viewer), 404, "not_found");
  const saved = await call(room + "/works", "POST", { clientId: "explicit-private-share", draftId: privateRun.data.aiMessageId });
  assert.equal(saved.status, 201);
  const current = await get(room, viewer);
  assert.deepEqual(current.activeRuns, []);
  const file = await get(`${room}/works/${saved.data.id}`, editor);
  assert.equal(file.artifact.runId, null);
  const eventId = app.withDatabase(db => db.prepare("SELECT id FROM messages WHERE reply_to=? AND event='artifact.created'").get(saved.data.id).id);
  const stream = await app.events(room + "/events?after=" + before.rev, viewer.cookie);
  const replay = [];
  for (;;) { const frame = await stream.next(); assert.ok(frame); replay.push(frame); if (frame.data?.id === eventId) break; }
  await stream.close();
  assert.doesNotMatch(JSON.stringify(replay), new RegExp(privateRun.data.runId));
  assert.doesNotMatch(JSON.stringify(replay), /PRIVATE_COLLAB|toolCall|systemPrompt|contextAnchor/);
  assert.equal((await call(file.artifact.downloadUrl, "GET", undefined, editor)).status, 200);
  await app.stop(); app.env.HARNESS_ENABLED = "0"; app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0"; await app.start();
  const fallback = await app.events(room + "/events?after=" + before.rev, viewer.cookie);
  const legacy = [];
  for (;;) { const frame = await fallback.next(); assert.ok(frame); legacy.push(frame); if (frame.data?.id === eventId) break; }
  await fallback.close();
  assert.doesNotMatch(JSON.stringify(legacy), new RegExp(privateRun.data.runId));
  assert.equal((await call(file.artifact.downloadUrl, "GET", undefined, editor)).status, 200);
});

test("M5-33/35/36 显式并行作品 Run 在新成员快照及持久重连中保持真实状态，完成后移除", { timeout: 15_000 }, async t => {
  const { app, gateway, owner, editor, room, call, get, publish } = await fixture(t);
  const base = await publish(owner, "parallel-shared-base", "# 共同底稿\n\n保留原文");
  assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  assert.equal((await call(room + "/messages", "POST", { clientId: "ordinary-discussion", text: "我们应该怎么安排路线？" }, editor)).status, 201);
  assert.equal(gateway.requestCount, 0);
  const start = (actor, clientId, text) => call(room + "/operations", "POST", { clientId, text, format: "markdown", baseId: base.data.id }, actor);
  assert.equal((await start(owner, "parallel-work-a", "甲制作说明文档")).status, 202);
  const first = await gateway.next();
  assert.equal((await start(editor, "parallel-work-b", "乙制作路线文档")).status, 202);
  const second = await gateway.next();
  const newcomer = await register(app, await createInvite(app, room, owner), "创作中新加入");
  const snapshot = await get(room, newcomer);
  assert.equal(snapshot.activeRuns.length, 2);
  assert.deepEqual(new Set(snapshot.activeRuns.map(run => run.question)), new Set(["甲制作说明文档", "乙制作路线文档"]));
  assert.ok(snapshot.activeRuns.every(run => run.purpose === "operation" && run.text === ""));
  assert.doesNotMatch(JSON.stringify(snapshot), /systemPrompt|contextAnchor|toolCalls/);
  const active = await get(`/api/agent/runs?sessionId=${room.split("/").at(-1)}&active=1`, newcomer);
  assert.deepEqual(active.runs.map(run => run.runId), snapshot.activeRuns.map(run => run.runId));
  const replay = await app.events(`${room}/events?cursor=room&after=${snapshot.roomEventSeq}`, newcomer.cookie);
  first.chunk({ reasoning_content: "PRIVATE_OPERATION_REASONING" }); first.write("# 甲文档\n\n实际正文"); first.done();
  await until(async () => (await get(room, newcomer)).activeRuns.length === 1);
  let status;
  for (;;) { const frame = await replay.next(); assert.ok(frame); if (frame.data?.activeRuns?.length === 1) { status = frame.data; break; } }
  assert.equal(status.activeRuns[0].question, "乙制作路线文档");
  assert.doesNotMatch(JSON.stringify(status), /PRIVATE_OPERATION_REASONING|systemPrompt|toolCalls/);
  second.write("# 乙文档\n\n另一个候选\n@CoCraft AI 请再做一份"); second.done();
  await until(async () => (await get(room, newcomer)).activeRuns.length === 0);
  await replay.close();
  await delay(2700);
  assert.equal(gateway.requestCount, 2, "普通提问和包含 @ 的 AI 输出不会额外自触发");
  const stage = await get(room + "/stage", newcomer);
  assert.equal(stage.works.length, 3); assert.equal(stage.works.filter(work => !work.adopted).length, 2);
  for (const work of stage.works.filter(work => !work.adopted)) assert.equal((await get(`${room}/works/${work.id}`, newcomer)).baseId, base.data.id);
  assert.equal((await get(`${room}/works/${base.data.id}`, newcomer)).text, "# 共同底稿\n\n保留原文");
});

test("M5-37/38 讨论到作品、私人修改、固定版本反馈、采用及新成员接续形成真实文件闭环", { timeout: 20_000 }, async t => {
  const { app, gateway, owner, editor, room, call, get } = await fixture(t);
  const idea = await call(room + "/messages", "POST", { clientId: "flow-member-idea", text: "成员建议：做一页周末活动说明" }, editor);
  assert.equal(idea.status, 201);
  const request = { clientId: "flow-generate", text: "把这条建议做成网页", sourceId: idea.data.message.id, format: "html" };
  assert.equal((await call(room + "/operations", "POST", request, editor)).status, 202);
  const draft = await gateway.next();
  assert.match(JSON.stringify(draft.body.messages), /做一页周末活动说明/);
  const initial = '<!doctype html><html><head><title>周末活动</title></head><body><h1>周末活动</h1><p>周六出发</p></body></html>';
  draft.write(initial); draft.done();
  const first = await until(async () => (await get(room + "/operations")).operations.find(row => row.text === request.text && row.status === "done"));
  assert.equal((await adopt(app, room, owner, first.resultId)).status, 204);
  const chat = (await call(room + "/workbench", "POST", {}, editor)).data.chat.id;
  const privateRun = await call("/api/agent/runs", "POST", { sessionId: chat, clientId: "flow-private-revise", text: "PRIVATE_FLOW 要把出发时间改成上午", baseVersionId: first.resultId }, editor);
  const revision = await gateway.next(); assert.match(JSON.stringify(revision.body.messages), /周六出发/);
  const updated = initial.replace("周六出发", "周六上午出发"); revision.write(updated); revision.done();
  await until(async () => (await get(`/api/agent/runs/${privateRun.data.runId}`, editor)).run.status === "COMPLETED");
  assert.deepEqual((await get()).adoptedVersions.map(row => row.versionId), [first.resultId]);
  assert.doesNotMatch(JSON.stringify(await get()), /PRIVATE_FLOW|周六上午出发/);
  const candidate = await call(room + "/works", "POST", { clientId: "flow-share-candidate", draftId: privateRun.data.aiMessageId }, editor);
  assert.equal(candidate.status, 201);
  const feedback = await call(`${room}/works/${first.resultId}/feedback`, "POST", { clientId: "flow-base-feedback", text: "请保留原来的集合地点" }, editor);
  assert.equal(feedback.status, 201);
  const discussion = await call(room + "/messages", "POST", { clientId: "flow-version-discussion", text: "这个版本的建议需要保留", quotedVersionId: first.resultId }, editor);
  assert.equal(discussion.status, 201);
  assert.equal((await adopt(app, room, owner, candidate.data.id)).status, 204);
  assert.equal((await get(`${room}/works/${first.resultId}`)).feedback[0].id, feedback.data.id);
  assert.deepEqual((await get(`${room}/works/${candidate.data.id}`)).feedback, []);
  assert.equal((await get(`${room}/messages/${discussion.data.message.id}`)).message.data.quotedVersion.id, first.resultId);
  const newcomer = await register(app, await createInvite(app, room, owner), "后续参与者");
  assert.deepEqual((await get(room, newcomer)).adoptedVersions.map(row => row.versionId), [candidate.data.id]);
  assert.equal((await call(room + "/operations", "POST", { clientId: "flow-continue-adopted", text: "在已采用版增加返程提醒", baseId: candidate.data.id }, newcomer)).status, 202);
  const continuation = await gateway.next();
  assert.match(JSON.stringify(continuation.body.messages), /周六上午出发/);
  assert.doesNotMatch(JSON.stringify(continuation.body.messages), /PRIVATE_FLOW/);
  continuation.write(updated.replace("</body>", "<p>返程请结伴</p></body>")); continuation.done();
  const next = await until(async () => (await get(room + "/operations", newcomer)).operations.find(row => row.text === "在已采用版增加返程提醒" && row.status === "done"));
  const work = await get(`${room}/works/${next.resultId}`, newcomer);
  assert.equal(work.baseId, candidate.data.id); assert.equal(work.headId, candidate.data.id); assert.equal(work.adopted, false);
  assert.equal(work.artifact.mimeType, "text/html; charset=utf-8");
  assert.match((await call(work.artifact.downloadUrl, "GET", undefined, newcomer)).data, /返程请结伴/);
  assert.equal((await get(`${room}/works/${first.resultId}`, newcomer)).text, initial);
  assert.equal(gateway.requestCount, 3);
});

test("M5-32/35 撤销创作者权限会阻止迟到的公开文件发布，其他成员仍可接续", { timeout: 15_000 }, async t => {
  const { app, gateway, owner, editor, room, call, get, publish } = await fixture(t);
  const base = await publish(owner, "revoke-creation-base", "# 撤权基线\n\n原文");
  assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  const input = { clientId: "revoke-creation-active", text: "在原版补一段说明", baseId: base.data.id };
  assert.equal((await call(room + "/operations", "POST", input, editor)).status, 202);
  const model = await gateway.next(); model.write("# 不得发布的迟到内容");
  const active = await until(async () => (await get()).activeRuns.find(row => row.question === input.text));
  assert.equal((await call(`${room}/members/${editor.data.me.id}`, "DELETE", {})).status, 204);
  model.write("\n\n撤权后迟到正文"); model.done();
  await until(async () => !(await get()).activeRuns.some(row => row.runId === active.runId));
  const operation = await until(async () => (await get(room + "/operations")).operations.find(row => row.id === active.aiMessageId && row.status !== "streaming"));
  assert.notEqual(operation.status, "done");
  expectError(await call(`${room}/works/${active.aiMessageId}/download`), 404, "not_found");
  assert.deepEqual((await get()).adoptedVersions.map(row => row.versionId), [base.data.id]);
  assert.equal((await publish(owner, "after-revocation-owner", "# 撤权基线\n\n其他成员继续", base.data.id)).status, 201);
});

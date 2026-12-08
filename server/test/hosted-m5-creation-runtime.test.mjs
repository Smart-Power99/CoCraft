import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function until(check) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail("没有收到预期的 Room 或 Run 状态");
}

test("M5-04/06/07 Hosted 显式创作和结构化建议走各自 Agent；授权采用只有人为命令", { timeout: 24_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1",
    COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("房主甲");
  const room = await createRoom(app, owner, "阶段设计");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "只读乙");
  const roomId = room.split("/").at(-1);
  const post = (path, input, actor = owner) => app.call(path, "POST", input, actor.cookie);
  const get = async (path, actor = owner) => (await app.call(path, "GET", undefined, actor.cookie)).data;
  const operations = async () => (await get(room + "/operations")).operations;
  const line = async id => (await get(room + "/messages")).messages.find(item => item.id === id);
  const run = id => get(`/api/agent/runs/${id}`).then(result => result.run);
  const submitChat = (clientId, text) => post("/api/agent/runs", { sessionId: roomId, clientId, text });
  const base = await post(room + "/works", { direct: true, clientId: "studio-base", text: "# 路线\n\n从南门出发" });
  assert.equal(base.status, 201);
  assert.equal((await post(room + "/confirmations", { messageId: base.data.id, expectedHeadVersionId: null, clientId: "m5-create-adopt" })).status, 204);

  const freeText = await submitChat("studio-prose", "@CoCraft AI 分享一个建议");
  assert.equal(freeText.status, 202);
  const chat = await upstream.next();
  assert.ok(chat.body.tools.some(tool => tool.function.name === "suggest_room_operation"));
  assert.doesNotMatch(chat.system, /@@COCRAFT_ACTION/);
  chat.write('普通回答\n@@COCRAFT_ACTION {"kind":"generate","text":"绕过结构化建议"}'); chat.done();
  const prose = await until(async () => {
    const result = await line(freeText.data.aiMessageId);
    return result?.status === "done" && result;
  });
  assert.equal(prose.data.proposal, undefined);
  assert.deepEqual(await operations().then(rows => rows.filter(item => item.kind === "generate")), []);

  const foreignRoom = await createRoom(app, owner, "另一房间");
  const foreign = await post(foreignRoom + "/works", { direct: true, clientId: "studio-foreign", text: "其他房间作品" });
  const invalid = await submitChat("studio-wrong-base", "@CoCraft AI 建议一项改版");
  (await upstream.next()).tools(["suggest_room_operation", { kind: "revise", baseId: foreign.data.id, text: "越权版本" }]);
  const denied = await upstream.next();
  assert.match(JSON.stringify(denied.body.messages), /forbidden/);
  denied.write("请先明确本房间的版本。"); denied.done();
  const failedProposal = await until(async () => {
    const result = await line(invalid.data.aiMessageId);
    return result?.status === "done" && result;
  });
  assert.equal(failedProposal.data.proposal, undefined);

  const suggested = await submitChat("studio-structured", "@CoCraft AI 建议从哪版补一条路线");
  (await upstream.next()).tools(["suggest_room_operation", { kind: "revise", baseId: base.data.id, text: "补一段夜间路线" }]);
  const answer = await upstream.next();
  assert.ok(answer.body.messages.some(message => message.role === "tool" && JSON.stringify(message.content).includes("accepted")));
  answer.write("可以沿原稿加一段夜间路线。"); answer.done();
  const proposal = await until(async () => {
    const result = await line(suggested.data.aiMessageId);
    return result?.data?.proposal && result;
  });
  assert.deepEqual(proposal.data.proposal, { kind: "revise", baseId: base.data.id, baseTitle: "路线", text: "补一段夜间路线" });
  assert.equal((await operations()).filter(item => item.kind === "revise").length, 0);
  expectError(await post(room + "/ai-proposals/approve", { messageId: proposal.id }, viewer), 403, "forbidden");

  const approvals = await Promise.all([post(room + "/ai-proposals/approve", { messageId: proposal.id }),
    post(room + "/ai-proposals/approve", { messageId: proposal.id })]);
  assert.deepEqual(approvals.map(response => response.status).sort(), [200, 202]);
  const creation = await upstream.next();
  assert.deepEqual(JSON.parse(creation.body.messages.at(-1).content), { request: "补一段夜间路线",
    source: proposal.text, version: "# 路线\n\n从南门出发" });
  assert.ok(!creation.body.tools?.length);
  const active = await until(async () => (await get(`/api/agent/runs?sessionId=${roomId}`)).runs
    .find(item => item.messageId === approvals[0].data.message.data.approval.triggerId));
  creation.write("# 路线\n\n从南门出发\n\n夜间经过灯市。"); creation.done();
  const revision = await until(async () => (await operations()).find(item => item.kind === "revise" && item.status === "done"));
  assert.equal(revision.resultId, active.aiMessageId);
  assert.equal((await run(active.runId)).status, "COMPLETED");
  const audit = await get(`/api/agent/runs/${active.runId}/context`);
  assert.equal(audit.baseVersionId, base.data.id);
  assert.deepEqual((await get(room)).adoptedVersions.map(item => item.versionId), [base.data.id]);
  assert.equal((await get(room + "/works/" + revision.resultId, viewer)).baseId, base.data.id);
  app.withDatabase(db => {
    const saved = JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(active.runId).data);
    assert.equal(saved.definition.kind, "creation");
    assert.equal(saved.trigger.kind, "room-operation");
    assert.equal(db.prepare("SELECT count(*) AS n FROM agent_runs WHERE session_id=? AND json_extract(data,'$.agentId')='hosted-creation'").get(roomId).n, 1);
  });

  const notes = await post(room + "/notes", { clientId: "studio-notes" });
  assert.equal(notes.status, 202);
  const summary = await upstream.next();
  assert.match(summary.system, /待确认问题/);
  assert.ok(JSON.parse(summary.body.messages.at(-1).content).discussion.length);
  summary.write("## 待办\n确认灯市时间。\n\n## 待确认问题\n暂无。"); summary.done();
  await until(async () => (await get(room + "/notes")).note?.text.includes("灯市时间"));

  await app.stop();
  app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0";
  await app.start();
  assert.equal((await get(room + "/works/" + revision.resultId)).baseId, base.data.id);
  assert.equal((await post(room + "/ai-proposals/approve", { messageId: proposal.id })).status, 200);
  const legacy = await post(room + "/operations", { clientId: "studio-legacy", text: "新建一件作品" });
  assert.equal(legacy.status, 202);
  const oldPath = await upstream.next();
  oldPath.write("# 旧入口成稿"); oldPath.done();
  await until(async () => (await operations()).find(item => item.text === "新建一件作品" && item.status === "done"));
  assert.equal((await get(`/api/agent/runs?sessionId=${roomId}`)).runs.filter(item => item.aiMessageId === revision.resultId).length, 1);
  assert.equal(upstream.requestCount, 8);

  const legacySuggestion = await submitChat("studio-marker", "@CoCraft AI 提议同时准备返程方案");
  const legacyModel = await upstream.next();
  legacyModel.write('准备返程方案。\n@@COCRAFT_ACTION {"kind":"generate","text":"准备返程方案"}'); legacyModel.done();
  const stored = await until(async () => (await line(legacySuggestion.data.aiMessageId))?.data?.proposal);
  assert.equal(stored.text, "准备返程方案");
  await app.stop();
  app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "1";
  await app.start();
  assert.equal((await post(room + "/ai-proposals/approve", { messageId: legacySuggestion.data.aiMessageId })).status, 202);
  const upgraded = await upstream.next();
  assert.match(upgraded.system, /交付完整作品/);
  assert.match(upgraded.system, /默认 Markdown/);
  upgraded.write("# 返程方案"); upgraded.done();
  await until(async () => (await operations()).find(item => item.text === "准备返程方案" && item.status === "done"));
  assert.equal((await post(room + "/ai-proposals/approve", { messageId: legacySuggestion.data.aiMessageId })).status, 200);
  assert.equal(upstream.requestCount, 10);
});

for (const point of ["finalize", "run-completed"]) test(`M5-06/10 ${point} 提交后强杀，恢复同一 Run 的候选和文件`, { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const entry = new URL("./m2-recovery-entry.mjs", import.meta.url).pathname;
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1",
    COCRAFT_AUTO_DAILY_LIMIT: "0", COCRAFT_TEST_RECOVERY_POINT: point }, entry);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const input = { clientId: "studio-crash", text: "写一份草稿" };
  assert.equal((await app.call(room + "/operations", "POST", input, owner.cookie)).status, 202);
  const request = await upstream.next();
  request.write("# 强杀前成稿"); request.done();
  const runId = await until(() => readFile(join(app.env.COCRAFT_DATA_DIR, "m2-test-commit-kill"), "utf8").catch(() => null));
  await app.stop();
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT count(*) AS n FROM room_artifacts").get().n, 0);
    assert.equal(db.prepare("SELECT status FROM agent_runs WHERE id=?").get(runId).status,
      point === "finalize" ? "RUNNING" : "COMPLETED");
    db.prepare("UPDATE agent_run_queue SET lease_until=0 WHERE run_id=?").run(runId);
  });
  await app.start();
  const operations = await until(async () => {
    const rows = (await app.call(room + "/operations", "GET", undefined, owner.cookie)).data.operations;
    return rows.some(row => row.status === "done") && rows;
  });
  assert.equal(operations.length, 1);
  const run = (await app.call(`/api/agent/runs/${runId}`, "GET", undefined, owner.cookie)).data.run;
  assert.equal(run.status, "COMPLETED");
  const work = (await app.call(`${room}/works/${run.aiMessageId}`, "GET", undefined, owner.cookie)).data;
  assert.equal(work.artifact.runId, runId);
  assert.equal((await app.call(work.artifact.downloadUrl, "GET", undefined, owner.cookie)).data, "# 强杀前成稿");
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM room_artifacts").get().n), 1);
  assert.equal(run.aiMessageId, operations[0].resultId);
  assert.equal(run.text, "# 强杀前成稿");
  assert.equal((await app.call(room + "/operations", "POST", input, owner.cookie)).status, 200);
  assert.equal(upstream.requestCount, 1);
});

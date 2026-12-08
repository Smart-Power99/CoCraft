import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { adopt, bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function until(read) {
  return bounded((async () => { for (;;) { const value = await read(); if (value) return value; await delay(20); } })(), "M5 验收状态未收敛");
}

test("M5-40 私人工具进度由真实持久状态/事件投影，重连一致，不暴露参数或结果；公共流继续使用游标", async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" }, fileURLToPath(new URL("./m3-approval-entry.mjs", import.meta.url)));
  await app.start(); const owner = await app.setup();
  await writeFile(join(app.env.COCRAFT_DATA_DIR, "fixture-resource.json"), JSON.stringify({ revision: 1, text: "PRIVATE_TOOL_RESULT" }));
  const call = (path, method = "GET", input, actor = owner) => app.call(path, method, input, actor.cookie);
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "进度隔离成员");
  const chat = (await call("/api/me/chats", "POST", {})).data.chat;
  const submitted = await call("/api/agent/runs", "POST", { sessionId: chat.id, clientId: "final-private-progress", text: "查看受控资料" });
  assert.equal(submitted.status, 202);
  const first = await upstream.next(); first.tools(["review_private_material", { purpose: "PRIVATE_TOOL_ARGUMENT" }]);
  const path = `/api/agent/runs/${submitted.data.runId}`;
  const paused = await until(async () => { const run = (await call(path)).data.run; return run.status === "SUSPENDED" && run; });
  assert.equal(paused.toolProgress.length, 1); assert.equal(paused.toolProgress[0].status, "PENDING");
  assert.deepEqual(Object.keys(paused.toolProgress[0]).sort(), ["id", "status"]);
  const active = (await call(`/api/agent/runs?sessionId=${chat.id}&active=1`)).data.runs;
  assert.deepEqual(active[0].toolProgress, paused.toolProgress);
  expectError(await call(path, "GET", undefined, editor), 404, "not_found");
  const stream = await app.events(path + "/events", owner.cookie);
  assert.equal((await call(`${path}/approvals/${paused.approvalId}`, "POST", { decision: "approved" })).status, 202);
  const final = await upstream.next();
  assert.match(JSON.stringify(final.body.messages), /PRIVATE_TOOL_RESULT/);
  final.chunk({ reasoning_content: "PRIVATE_RAW_REASONING" }); final.write("已整理可见摘要"); final.done();
  const frames = [];
  for (;;) { const frame = await stream.next(); if (!frame) break; frames.push(frame); }
  await stream.close();
  const progress = frames.filter(frame => frame.data?.type.startsWith("tool."));
  assert.ok(progress.some(frame => frame.data.payload.status === "RUNNING"));
  assert.ok(progress.some(frame => frame.data.payload.status === "COMPLETED"));
  assert.ok(progress.every(frame => Object.keys(frame.data.payload).sort().join(",") === "status,toolCallId"));
  assert.doesNotMatch(JSON.stringify(frames), /PRIVATE_TOOL_|PRIVATE_RAW_REASONING|review_private_material|apiKey|systemPrompt/);
  const saved = (await call(path)).data.run;
  assert.equal(saved.toolProgress[0].status, "COMPLETED");
  const replay = await app.events(path + "/events?after=" + paused.lastEventSeq, owner.cookie);
  const replayed = [];
  for (;;) { const frame = await replay.next(); if (!frame) break; replayed.push(frame); }
  await replay.close();
  assert.deepEqual(replayed.filter(frame => frame.data?.type.startsWith("tool.")).map(frame => frame.data.payload.status),
    progress.filter(frame => frame.data.seq > paused.lastEventSeq).map(frame => frame.data.payload.status));
  const publicRun = await call("/api/agent/runs", "POST", { sessionId: room.split("/").at(-1), clientId: "final-public-progress", text: "@CoCraft AI 说明进度" });
  const publicRequest = await upstream.next(); publicRequest.write("公开答复"); publicRequest.done();
  await until(async () => (await call(`/api/agent/runs/${publicRun.data.runId}`)).data.run.status === "COMPLETED");
  assert.equal((await call(`/api/agent/runs/${publicRun.data.runId}`, "GET", undefined, editor)).data.run.toolProgress, undefined);
});

test("G5-5 HTML 创作失败/重试/停止沿同一固定基线，未完成流没有伪造 Artifact；旧文件和额度可读取", async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const room = await createRoom(app, owner);
  const call = (path, method = "GET", input) => app.call(path, method, input, owner.cookie);
  const base = (await call(room + "/works", "POST", { direct: true, clientId: "final-html-base", text: "# 旧文稿\n\n保持完整" })).data.id;
  assert.equal((await adopt(app, room, owner, base)).status, 204);
  const input = { clientId: "final-html-retry", text: "将旧文稿改成网页", baseId: base, format: "html" };
  assert.equal((await call(room + "/operations", "POST", input)).status, 202);
  const failing = await upstream.next(); failing.write("```html\n<html><body>未完成前缀"); failing.failMidStream();
  const failed = await until(async () => (await call(room + "/operations")).data.operations.find(op => op.text === input.text && op.status === "failed"));
  expectError(await call(`${room}/works/${failed.id}`), 404, "not_found");
  assert.equal((await call(`${room}/ai/${failed.id}/retry`, "POST", {})).status, 201);
  const retry = await upstream.next(); assert.match(JSON.stringify(retry.body.messages), /保持完整/);
  assert.match(retry.system, /完整 HTML 文件/);
  const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>完成文稿</title></head><body><h1>完成文稿</h1><p>保持完整</p></body></html>';
  retry.write(html); retry.done();
  const completed = await until(async () => (await call(room + "/operations")).data.operations.find(op => op.text === input.text && op.status === "done"));
  const version = (await call(`${room}/works/${completed.resultId}`)).data;
  assert.equal(version.baseId, base); assert.equal(version.adopted, false);
  assert.equal((await call(version.artifact.downloadUrl)).data, html);
  assert.equal((await call(`${room}/works/${base}/download`)).data, "# 旧文稿\n\n保持完整");
  assert.equal((await call(room + "/operations", "POST", { ...input, clientId: "final-html-stop", text: "再做一个网页" })).status, 202);
  const cancellable = await upstream.next(); cancellable.write("<!doctype html><html><body>未完成");
  const pending = await until(async () => (await call(room + "/operations")).data.operations.find(op => op.text === "再做一个网页"));
  const runId = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM messages WHERE id=?").get(pending.id).data).runId);
  assert.equal((await call(`/api/agent/runs/${runId}/cancel`, "POST", {})).status, 202);
  await until(async () => (await call(`/api/agent/runs/${runId}`)).data.run.status === "CANCELLED");
  expectError(await call(`${room}/works/${pending.id}`), 404, "not_found");
  const quota = (await call("/api/me")).data.me.model.quota;
  assert.ok(Number.isInteger(quota.used) && quota.used >= 1 && quota.used <= quota.limit);
  assert.equal(upstream.requestCount, 3);
});

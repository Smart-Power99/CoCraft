import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { imageGateway } from "./image-upstream.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { createRoom, hosted, createInvite, register, expectError } from "./hosted-helpers.mjs";

async function until(check) {
  for (let n = 0; n < 180; n++) { const value = await check(); if (value) return value; await delay(30); }
  assert.fail("图片任务未进入预期状态");
}

async function chat(app, owner) { const response = await app.call("/api/me/chats", "POST", {}, owner.cookie); return response.data.chat.id; }
async function submit(app, owner, sessionId, image, clientId = "image-request-001") {
  return app.call("/api/agent/runs", "POST", { sessionId, clientId, text: image.prompt, image }, owner.cookie);
}
const getRun = async (app, owner, id) => (await app.call(`/api/agent/runs/${id}`, "GET", undefined, owner.cookie)).data.run;

test("M5-19/21 参数明确的图片请求经过 Run/Policy/额度，跳过聊天；同编号只购买一次", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const image = { prompt: "画一只猫", referenceIds: [], count: 1, size: "1024x1024" };
  const response = await submit(app, owner, sessionId, image);
  assert.equal(response.status, 202, JSON.stringify(response.data));
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "COMPLETED" && run; });
  assert.equal(upstream.requests.length, 1);
  assert.match(upstream.requests[0].headers["idempotency-key"], /^effect:/);
  assert.equal(JSON.parse(upstream.requests[0].body).model, "mock-image");
  assert.equal(run.imageResults.length, 1);
  const source = await fetch(app.address + run.imageResults[0].url, { headers: { Cookie: owner.cookie } });
  assert.equal(source.status, 200); assert.deepEqual(Buffer.from(await source.arrayBuffer()), upstream.bytes);
  assert.equal((await submit(app, owner, sessionId, image)).status, 200);
  expectError(await submit(app, owner, sessionId, { ...image, prompt: "另一只猫" }), 400, "invalid_input");
  assert.equal(upstream.requests.length, 1);
  const saved = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(run.runId).data));
  assert.equal(saved.definition.kind, "image"); assert.equal(saved.definition.model.profile.kind, "image");
  assert.equal(app.withDatabase(db => db.prepare("SELECT count FROM usage_daily").get().count), 1);
  await app.stop(); await app.start();
  assert.equal((await getRun(app, owner, run.runId)).imageResults.length, 1);
  assert.equal(upstream.requests.length, 1);
});

test("M5-20/25 上传和上一张图片可以继续编辑；跨会话引用在购买前拒绝", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner), other = await chat(app, owner);
  const upload = await fetch(`${app.address}/api/rooms/${sessionId}/uploads`, { method: "POST", body: upstream.bytes,
    headers: { Cookie: owner.cookie, Origin: app.address, "Content-Type": "image/png" } });
  const file = (await upload.json()).file;
  const first = await submit(app, owner, sessionId, { prompt: "把@图1变成水彩", referenceIds: [file.id], count: 1 });
  assert.equal(first.status, 202, JSON.stringify(first.data));
  const run = await until(async () => { const value = await getRun(app, owner, first.data.runId); return value.status === "COMPLETED" && value; });
  assert.match(upstream.requests[0].path, /images\/edits$/);
  assert.match(upstream.requests[0].headers["content-type"], /^multipart/);
  const second = await submit(app, owner, sessionId, { prompt: "把上一张变成油画", referenceIds: [run.imageResults[0].id], count: 1 }, "image-request-002");
  await until(async () => (await getRun(app, owner, second.data.runId)).status === "COMPLETED");
  const denied = await submit(app, owner, other, { prompt: "使用其他对话的图片", referenceIds: [run.imageResults[0].id], count: 1 });
  assert.equal(denied.status, 403, JSON.stringify(denied.data));
  assert.equal(upstream.requests.length, 2);
});

test("M5-22/23 异步图片释放 Worker，重启只轮询并恢复原 Run；重复结果不重复购买", { timeout: 25_000 }, async t => {
  const upstream = await imageGateway(t, { async: true }), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await submit(app, owner, sessionId, { prompt: "画山", referenceIds: [], count: 1 });
  const id = response.data.runId;
  await until(async () => (await getRun(app, owner, id)).status === "SUSPENDED");
  assert.equal(upstream.requests.length, 1);
  await app.stop(); upstream.complete(); await app.start();
  const run = await until(async () => { const run = await getRun(app, owner, id); return run.status === "COMPLETED" && run; });
  assert.equal(run.imageResults.length, 1); assert.ok(upstream.polls > 0);
  assert.equal(upstream.requests.length, 1);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM image_assets").get().n), 1);
});

for (const confirmed of [true, false]) test(`M5-23 取消${confirmed ? "被确认后结束原 Run" : "失联时保留原 Run，不能重试购买"}`, { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t, { async: confirmed, lost: !confirmed }), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await submit(app, owner, sessionId, { prompt: "画夜空", referenceIds: [], count: 1 });
  const id = response.data.runId;
  await until(async () => (await getRun(app, owner, id)).status === "SUSPENDED");
  const cancel = await app.call(`/api/agent/runs/${id}/cancel`, "POST", {}, owner.cookie);
  assert.equal(cancel.status, 202); assert.equal(cancel.data.cancellationPending, true);
  if (!confirmed) {
    expectError(await app.call(`/api/rooms/${sessionId}/ai/${response.data.aiMessageId}/retry`, "POST", {}, owner.cookie), 409, "cannot_retry");
    await app.stop(); await app.start();
    assert.equal((await getRun(app, owner, id)).status, "SUSPENDED");
    assert.equal(upstream.requests.length, 1);
    return;
  }
  await until(async () => (await getRun(app, owner, id)).status === "CANCELLED");
  assert.ok(upstream.cancelled); assert.equal(upstream.requests.length, 1);
});

test("M5-24/25 私人图片显式分享为独立二进制 Artifact，跨房间拒绝、撤权和公开链接撤销", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), room = await createRoom(app, owner), foreign = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const chatId = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const response = await submit(app, owner, chatId, { prompt: "画花园", referenceIds: [], count: 1 });
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "COMPLETED" && run; });
  const image = run.imageResults[0];
  expectError(await app.call(image.url, "GET", undefined, editor.cookie), 403, "forbidden");
  expectError(await app.call(image.url + "/publish", "POST", { roomId: foreign.split("/").at(-1), clientId: "image-publish-001" }, owner.cookie), 403, "forbidden");
  const input = { roomId: room.split("/").at(-1), clientId: "image-publish-001", baseId: null };
  const saved = await app.call(image.url + "/publish", "POST", input, owner.cookie);
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  assert.equal((await app.call(image.url + "/publish", "POST", input, owner.cookie)).status, 200);
  const version = (await app.call(`${room}/works/${saved.data.id}`, "GET", undefined, editor.cookie)).data;
  assert.equal(version.artifact.mimeType, "image/png"); assert.equal(version.adopted, false);
  const download = await fetch(app.address + version.artifact.downloadUrl, { headers: { Cookie: editor.cookie } });
  assert.equal(download.status, 200); assert.match(download.headers.get("content-disposition"), /\.png/);
  assert.deepEqual(Buffer.from(await download.arrayBuffer()), upstream.bytes);
  assert.equal((await app.call(image.url, "GET", undefined, editor.cookie)).status, 200);
  const share = await app.call(`${room}/works/${saved.data.id}/share`, "POST", {}, owner.cookie);
  assert.equal(share.status, 201, JSON.stringify(share.data));
  assert.equal((await fetch(app.address + share.data.url)).status, 200);
  assert.equal((await app.call(`${room}/works/${saved.data.id}/share`, "DELETE", {}, owner.cookie)).status, 204);
  assert.equal((await fetch(app.address + share.data.url)).status, 404);
  assert.equal((await app.call(`${room}/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie)).status, 204);
  expectError(await app.call(image.url, "GET", undefined, editor.cookie), 403, "forbidden");
  assert.equal(upstream.requests.length, 1);
});

for (const async of [false, true]) test(`M5-19/20 自然语言生图工具需审批，${async ? "异步恢复继续原对话" : "同步结果回到原对话"}`, { timeout: 25_000 }, async t => {
  const chatGateway = await fakeUpstream(t), upstream = await imageGateway(t, { async, chat: chatGateway.env });
  const app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await app.call("/api/agent/runs", "POST", { sessionId, clientId: "image-natural-001", text: "生成一张森林插画" }, owner.cookie);
  const request = await chatGateway.next();
  assert.ok(request.body.tools.some(tool => tool.function.name === "generate_image"));
  request.tools(["generate_image", { prompt: "森林插画", referenceIds: [], size: "1024x1024", count: 1 }]);
  const paused = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.approvalId && run; });
  assert.equal(upstream.requests.length, 0);
  const approve = await app.call(`/api/agent/runs/${paused.runId}/approvals/${paused.approvalId}`, "POST", { decision: "approved" }, owner.cookie);
  assert.equal(approve.status, 202, JSON.stringify(approve.data));
  if (async) {
    await until(async () => (await getRun(app, owner, paused.runId)).waitReason === "external");
    await app.stop(); upstream.complete(); await app.start();
  }
  const answer = await chatGateway.next();
  assert.match(JSON.stringify(answer.body.messages), /\/api\/image-assets\//);
  answer.write("图片已生成，可以继续修改或保存。"); answer.done();
  const final = await until(async () => { const run = await getRun(app, owner, paused.runId); return run.status === "COMPLETED" && run; });
  assert.equal(final.imageResults.length, 1); assert.equal(upstream.requests.length, 1);
  const continuation = await app.call("/api/agent/runs", "POST", { sessionId, clientId: "image-natural-002", text: "把上一张改成水彩" }, owner.cookie);
  const editRequest = await chatGateway.next();
  assert.ok(editRequest.body.tools.find(tool => tool.function.name === "edit_image").function.description.includes(final.imageResults[0].id));
  editRequest.tools(["edit_image", { prompt: "改成水彩", referenceIds: [final.imageResults[0].id], count: 1 }]);
  const editApproval = await until(async () => { const run = await getRun(app, owner, continuation.data.runId); return run.approvalId && run; });
  assert.equal((await app.call(`/api/agent/runs/${editApproval.runId}/approvals/${editApproval.approvalId}`, "POST", { decision: "approved" }, owner.cookie)).status, 202);
  const edited = await chatGateway.next(); edited.write("已按上一张继续修改。"); edited.done();
  await until(async () => (await getRun(app, owner, continuation.data.runId)).status === "COMPLETED");
  assert.equal(upstream.requests.length, 2); assert.match(upstream.requests[1].path, /edits$/);
});

test("M5-24 明确失败的请求可由用户重试，新 Run 链接原 Run", { timeout: 15_000 }, async t => {
  const upstream = await imageGateway(t, { fail: true }), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await submit(app, owner, sessionId, { prompt: "画一朵云", referenceIds: [], count: 1 });
  await until(async () => (await getRun(app, owner, response.data.runId)).status === "FAILED");
  upstream.setFailure(false);
  const retry = await app.call(`/api/rooms/${sessionId}/ai/${response.data.aiMessageId}/retry`, "POST", {}, owner.cookie);
  assert.equal(retry.status, 201, JSON.stringify(retry.data));
  const run = await until(async () => (await app.call(`/api/agent/runs?sessionId=${sessionId}`, "GET", undefined, owner.cookie)).data.runs
    .find(run => run.status === "COMPLETED"));
  assert.equal(run.retryOfRunId, response.data.runId);
  assert.equal(upstream.requests.length, 2);
});

test("M5-19/22 付费结果写存储失败后恢复只落盘、不重新生图；非空库开关回退保留资源", { timeout: 20_000 }, async t => {
  const { mkdir, writeFile, rm } = await import("node:fs/promises");
  const { join } = await import("node:path");
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const block = join(app.env.COCRAFT_DATA_DIR, "files", "im", "image-results");
  await mkdir(join(block, ".."), { recursive: true }); await writeFile(block, "controlled storage failure");
  const response = await submit(app, owner, sessionId, { prompt: "画建筑", referenceIds: [], count: 1 });
  await until(async () => (await getRun(app, owner, response.data.runId)).status === "SUSPENDED");
  assert.equal(app.withDatabase(db => db.prepare("SELECT state FROM image_jobs").get().state), "received");
  await app.stop("SIGKILL"); await rm(block); await app.start();
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "COMPLETED" && run; });
  assert.equal(upstream.requests.length, 1);
  const originalVersion = app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version);
  await app.stop(); app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0"; app.env.HARNESS_ENABLED = "0"; await app.start();
  assert.equal((await app.call(run.imageResults[0].url, "GET", undefined, owner.cookie)).status, 200);
  assert.equal((await app.call("/api/image-config", "GET", undefined, owner.cookie)).data.image, null);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), originalVersion);
});

test("M5-19 多图额度按张数原子预留，失败和未知结果不伪造费用", { timeout: 15_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, { ...upstream.env, COCRAFT_DAILY_LIMIT: "1" }); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await submit(app, owner, sessionId, { prompt: "画大海", referenceIds: [], count: 1 });
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "COMPLETED" && run; });
  assert.deepEqual(run.imageUsage, { requested: 1, generated: 1, costStatus: "unknown" });
  assert.equal(run.imageQuota.used, 1);
  expectError(await submit(app, owner, sessionId, { prompt: "画山谷", referenceIds: [], count: 1 }, "image-quota-002"), 429, "quota_exceeded");
  assert.equal(upstream.requests.length, 1);
});

test("M5-20/24 固定图片基线的双人成果各自保留，拒绝分享时改绑基线", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), room = await createRoom(app, owner), roomId = room.split("/").at(-1);
  const editor = await register(app, await createInvite(app, room, owner), "图片成员乙");
  const ownChat = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const editChat = (await app.call(room + "/workbench", "POST", {}, editor.cookie)).data.chat.id;
  const first = await submit(app, owner, ownChat, { prompt: "画一本绘本封面", referenceIds: [], count: 1 });
  const original = await until(async () => { const run = await getRun(app, owner, first.data.runId); return run.status === "COMPLETED" && run.imageResults[0]; });
  const base = await app.call(original.url + "/publish", "POST", { roomId, clientId: "image-base-share" }, owner.cookie);
  assert.equal(base.status, 201);
  const [a, b] = await Promise.all([[owner, ownChat], [editor, editChat]].map(([actor, sessionId]) =>
    app.call("/api/agent/runs", "POST", { sessionId, clientId: "parallel-picture", text: "将封面改成蓝色",
      baseVersionId: base.data.id, image: { prompt: "将封面改成蓝色", referenceIds: [original.id], count: 1 } }, actor.cookie)));
  assert.equal(a.status, 202, JSON.stringify(a.data)); assert.equal(b.status, 202, JSON.stringify(b.data));
  const results = await Promise.all([[owner, a], [editor, b]].map(([actor, response]) => until(async () => {
    const run = await getRun(app, actor, response.data.runId); return run.status === "COMPLETED" && run.imageResults[0];
  })));
  for (const [i, image] of results.entries()) {
    const actor = [owner, editor][i];
    assert.equal(image.baseVersionId, base.data.id);
    expectError(await app.call(image.url + "/publish", "POST", { roomId, baseId: null, clientId: `parallel-image-${i}` }, actor.cookie), 400, "invalid_input");
    const candidate = await app.call(image.url + "/publish", "POST", { roomId, baseId: base.data.id, clientId: `parallel-image-${i}` }, actor.cookie);
    assert.equal(candidate.status, 201, JSON.stringify(candidate.data));
    const work = (await app.call(`${room}/works/${candidate.data.id}`, "GET", undefined, actor.cookie)).data;
    assert.equal(work.baseVersionId, base.data.id); assert.equal(work.adopted, false);
  }
  assert.equal((await app.call(`${room}/works/${base.data.id}/download`, "GET", undefined, editor.cookie)).status, 200);
  assert.equal(upstream.requests.length, 3);
});

test("M5-19/20 多图只发一笔请求，每张可以独立分享；图片预算在调用前拒绝", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, { ...upstream.env, COCRAFT_IMAGE_MAX_COUNT: "2", COCRAFT_DAILY_LIMIT: "3" }); await app.start();
  const owner = await app.setup(), room = await createRoom(app, owner), roomId = room.split("/").at(-1);
  const sessionId = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const first = await submit(app, owner, sessionId, { prompt: "画两种方向", referenceIds: [], count: 2 });
  const run = await until(async () => { const run = await getRun(app, owner, first.data.runId); return run.status === "COMPLETED" && run; });
  assert.equal(run.imageResults.length, 2); assert.equal(run.imageQuota.used, 2);
  assert.equal(upstream.requests.length, 1); assert.equal(JSON.parse(upstream.requests[0].body).n, 2);
  for (const image of run.imageResults) assert.equal((await app.call(image.url + "/publish", "POST", { roomId, clientId: image.id }, owner.cookie)).status, 201);
  const second = await submit(app, owner, sessionId, { prompt: "再画两张", referenceIds: [], count: 2 }, "image-over-quota");
  const rejected = await until(async () => { const run = await getRun(app, owner, second.data.runId); return run.status === "FAILED" && run; });
  assert.equal(rejected.error.code, "budget_exceeded"); assert.equal(upstream.requests.length, 1);
});

for (const lost of [false, true]) test(`M5-22/23 ${lost ? "提交回执丢失后凭幂等键找回原任务" : "供应商过期明确失败，重复轮询不新增结果"}`, { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t, { async: true, lost }), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const first = await submit(app, owner, sessionId, { prompt: "画星光", referenceIds: [], count: 1 });
  await until(async () => (await getRun(app, owner, first.data.runId)).status === "SUSPENDED");
  if (lost) upstream.complete(); else upstream.expire();
  await app.stop("SIGKILL"); await app.start();
  await until(async () => (await getRun(app, owner, first.data.runId)).status === (lost ? "COMPLETED" : "FAILED"));
  assert.equal(upstream.requests.length, 1);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM image_assets").get().n), lost ? 1 : 0);
});

test("M5-24 既有私人草稿贡献入口发布图片时同步授予 Room ACL 和二进制 Artifact", { timeout: 15_000 }, async t => {
  const upstream = await imageGateway(t), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "草稿读取者");
  const sessionId = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const response = await submit(app, owner, sessionId, { prompt: "画草稿", referenceIds: [], count: 1 });
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "COMPLETED" && run; });
  const publish = await app.call(room + "/works", "POST", { clientId: "existing-draft-image", draftId: response.data.aiMessageId }, owner.cookie);
  assert.equal(publish.status, 201, JSON.stringify(publish.data));
  const work = (await app.call(`${room}/works/${publish.data.id}`, "GET", undefined, editor.cookie)).data;
  assert.equal(work.artifact.mimeType, "image/png");
  assert.equal((await app.call(run.imageResults[0].url, "GET", undefined, editor.cookie)).status, 200);
});

test("M5-23 供应商不能撤回且稍后完成，保留付费结果但不继续已取消的 Run", { timeout: 20_000 }, async t => {
  const upstream = await imageGateway(t, { async: true, ignoreCancel: true }), app = await hosted(t, upstream.env); await app.start();
  const owner = await app.setup(), sessionId = await chat(app, owner);
  const response = await submit(app, owner, sessionId, { prompt: "画无法撤回的图", referenceIds: [], count: 1 });
  await until(async () => (await getRun(app, owner, response.data.runId)).status === "SUSPENDED");
  await app.call(`/api/agent/runs/${response.data.runId}/cancel`, "POST", {}, owner.cookie);
  await until(() => upstream.cancelled);
  assert.equal((await getRun(app, owner, response.data.runId)).status, "SUSPENDED");
  upstream.complete();
  const run = await until(async () => { const run = await getRun(app, owner, response.data.runId); return run.status === "CANCELLED" && run; });
  assert.equal(run.imageResults.length, 1); assert.equal(run.imageUsage.costStatus, "unknown");
  assert.equal(upstream.requests.length, 1);
});

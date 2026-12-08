import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { adopt, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { checkTextArtifact, textArtifact } from "../src/hosted/text-artifact.mjs";

const html = '<!doctype html><html lang="zh"><head><meta charset="utf-8"><title>周末共创</title><style>body{font:18px sans-serif}</style></head><body><h1>周末共创</h1><p>一起出发。</p></body></html>';
const wrapped = source => `# 网页作品\n\n\`\`\`html\n${source}\n\`\`\``;
const sha256 = value => createHash("sha256").update(value).digest("hex");
async function until(read) {
  for (let n = 0; n < 160; n++) { const value = await read(); if (value) return value; await delay(25); }
  assert.fail("等待创作终态超时");
}
async function fixture(t) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const call = (path, method = "GET", input, actor = owner) => app.call(path, method, input, actor?.cookie);
  const operation = async text => until(async () => {
    const response = await call(room + "/operations");
    return response.data.operations.find(item => item.text === text && item.status !== "streaming");
  });
  return { app, upstream, owner, room, call, operation };
}

test("M5-26/31 HTML 解包为真实文件，Markdown 保留原文；解析与资源质量检查不发网络请求", () => {
  assert.deepEqual(textArtifact(wrapped(html)), { text: html, mimeType: "text/html; charset=utf-8" });
  assert.equal(checkTextArtifact(wrapped(html)).status, "passed");
  const markdown = "# 文稿\n\n|事项|状态|\n|---|---|\n|讨论|完成|\n\n```mermaid\ngraph TD; A-->B\n```";
  assert.equal(textArtifact(markdown).text, markdown);
  assert.equal(checkTextArtifact(markdown).status, "passed");
  assert.equal(textArtifact(wrapped(html), "markdown").mimeType, "text/markdown; charset=utf-8");
  assert.throws(() => textArtifact("```html\n<div>未完成"), /尚未完成/);
  const unsafe = checkTextArtifact(wrapped('<h1>网页</h1><script>alert(1)</script><img src="http://127.0.0.1/private"><style>@import "https://bad.invalid/a";</style>'));
  assert.equal(unsafe.status, "warning");
  assert.equal(unsafe.checks.resources, "warning");
  assert.match(unsafe.warnings.join(""), /未联网核验/);
  assert.match(unsafe.warnings.join(""), /原始内容/);
  assert.equal(checkTextArtifact('<!doctype html><html><body><div title="', "html").checks.structure, "warning");
  assert.equal(checkTextArtifact(wrapped('<img src="data:image/png;base64,AAAA">')).checks.resources, "warning");
  const png = readFileSync(new URL("./fixtures/hosted-images/picture.png", import.meta.url));
  const image = `data:image/png;base64,${png.toString("base64")}`;
  assert.equal(checkTextArtifact(wrapped(`<!doctype html><img src="${image}">`)).checks.resources, "passed");
  assert.match(checkTextArtifact(wrapped(`<!doctype html><img width="1" src="${image}">`)).warnings.join(""), /尺寸不同/);
});

test("M5-26 HTML 与 Markdown 走真实 Run/HTTP/SSE，文件字节/MIME/权限/分享/重启与回退一致", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, room, call, operation } = await fixture(t);
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "文稿读者");
  for (const [format, source, file, extension] of [
    ["html", wrapped(html), html, "html"], ["markdown", "# 纪要\n\n- [x] 确定目标\n\n```js\nconst ok = true;\n```", null, "md"],
  ]) {
    const input = { clientId: `deliver-${format}`, text: `制作${format}`, format };
    assert.equal((await call(room + "/operations", "POST", input)).status, 202);
    const request = await upstream.next();
    assert.match(request.system, format === "html" ? /完整 HTML 文件/ : /Markdown 文档/);
    request.write(source); request.done();
    const result = await operation(input.text);
    assert.equal(result.status, "done");
    const details = (await call(`${room}/works/${result.resultId}`, "GET", undefined, viewer)).data;
    assert.equal(details.text, source);
    assert.equal(details.adopted, false);
    assert.equal(details.quality.status, "passed");
    const expected = file ?? source;
    assert.equal(details.artifact.mimeType, format === "html" ? "text/html; charset=utf-8" : "text/markdown; charset=utf-8");
    assert.equal(details.artifact.checksum, sha256(expected));
    assert.equal(details.artifact.size, Buffer.byteLength(expected));
    const download = await call(details.artifact.downloadUrl, "GET", undefined, viewer);
    assert.equal(download.data, expected);
    assert.match(download.headers.get("content-disposition"), new RegExp(`\\.${extension}"$`));
    assert.equal(download.headers.get("x-content-type-options"), "nosniff");
    assert.match(download.headers.get("content-security-policy"), /sandbox/);
    expectError(await call(details.artifact.downloadUrl, "GET", undefined, null), 401, "unauthenticated");
    const events = await app.events(`/api/agent/runs/${details.artifact.runId}/events`, owner.cookie);
    let completed = false;
    for (let n = 0; n < 40; n++) { const event = await events.next(); if (event?.data?.type === "run.completed") { completed = true; break; } }
    await events.close(); assert.ok(completed, "真实 SSE 可回放完成事件");
    const share = await call(`${room}/works/${details.id}/share`, "POST", {});
    assert.equal((await call(share.data.url, "GET", undefined, null)).data, expected);
    assert.equal((await call(`${room}/works/${details.id}/share`, "DELETE", {})).status, 204);
    expectError(await call(share.data.url, "GET", undefined, null), 404, "not_found");
    await app.stop(); app.env.HARNESS_ENABLED = "0"; app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0"; await app.start();
    assert.equal((await call(details.artifact.downloadUrl, "GET", undefined, viewer)).data, expected);
    await app.stop(); app.env.HARNESS_ENABLED = "1"; app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "1"; await app.start();
    assert.equal((await call(room + "/operations", "POST", input)).status, 200);
  }
  assert.equal(upstream.requestCount, 2);
  assert.deepEqual(app.withDatabase(db => [db.prepare("PRAGMA user_version").get().user_version, db.prepare("PRAGMA foreign_key_check").all()]), [10, []]);
});

test("M5-27 讨论固定水位、授权消息范围与幂等；后续讨论、私人和跨房间内容不进入作品", { timeout: 15_000 }, async t => {
  const { app, upstream, owner, room, call, operation } = await fixture(t);
  const say = async (clientId, text, path = room) => {
    const result = await call(path + "/messages", "POST", { clientId, text });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.message;
  };
  await say("discussion-older", "范围之前的秘密标记");
  const from = await say("discussion-from", "出发地点：南门");
  const through = await say("discussion-through", "时间：周六上午");
  await call(room + "/workbench", "POST", {});
  await call(room + "/workbench/draft", "PUT", { text: "私人草稿不能进入讨论输入", baseId: null, revision: 0 });
  const foreign = await say("discussion-foreign", "另一间的资料", await createRoom(app, owner));
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "讨论只读");
  const input = { clientId: "discussion-create", text: "把选定讨论写成 Markdown", sourceId: from.id, discussionThroughId: through.id, format: "markdown" };
  expectError(await call(room + "/operations", "POST", { ...input, sourceId: foreign.id }), 404, "not_found");
  expectError(await call(room + "/operations", "POST", input, viewer), 403, "forbidden");
  expectError(await call(room + "/operations", "POST", { ...input, discussionThroughId: from.id, sourceId: through.id }), 400, "invalid_input");
  assert.equal((await call(room + "/operations", "POST", input)).status, 202);
  const request = await upstream.next();
  const payload = JSON.parse(request.body.messages.at(-1).content);
  assert.deepEqual(payload.discussion.map(item => item.id), [from.id, through.id]);
  assert.doesNotMatch(JSON.stringify(request.body), /范围之前的秘密标记|另一间的资料|私人草稿不能进入讨论输入/);
  await say("discussion-later", "水位之后不能带入");
  request.write("# 约定\n\n周六上午在南门集合。"); request.done();
  assert.equal((await operation(input.text)).status, "done");
  assert.equal((await call(room + "/operations", "POST", input)).status, 200);
  expectError(await call(room + "/operations", "POST", { ...input, discussionThroughId: from.id }), 400, "invalid_input");
  assert.equal(upstream.requestCount, 1);
  const saved = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM messages WHERE client_id=?").get(input.clientId).data));
  assert.equal(saved.discussionInput.throughSeq, through.seq);
  assert.deepEqual(saved.discussionInput.messages.map(row => row.id), [from.id, through.id]);
});

test("M5-26/29 HTML 片段按明确格式保存，舞台与版本详情都提供相同的预览类型", { timeout: 10_000 }, async t => {
  const { app, upstream, owner, room, call, operation } = await fixture(t);
  const input = { clientId: "html-fragment-format", text: "制作简短网页", format: "html" };
  assert.equal((await call(room + "/operations", "POST", input)).status, 202);
  const model = await upstream.next(); model.write("<main><h1>简短网页</h1><p>完整内容</p></main>"); model.done();
  const result = await operation(input.text);
  const work = (await call(`${room}/works/${result.resultId}`)).data;
  assert.equal(work.artifact.mimeType, "text/html; charset=utf-8");
  assert.equal(work.quality.checks.structure, "warning");
  assert.equal((await adopt(app, room, owner, work.id)).status, 204);
  const stage = (await call(room + "/stage")).data.works.find(row => row.id === work.id);
  assert.equal(stage.mimeType, work.artifact.mimeType);
  assert.equal((await call(work.artifact.downloadUrl)).data, work.text);
});

test("M5-27 超过讨论预算与仍在生成的消息显式拒绝，不启动额外模型", { timeout: 10_000 }, async t => {
  const { upstream, room, call } = await fixture(t);
  const ids = [];
  for (let index = 0; index < 7; index++) {
    const message = await call(room + "/messages", "POST", { clientId: `scope-long-${index}`, text: "有界讨论".repeat(900) });
    assert.equal(message.status, 201); ids.push(message.data.message.id);
  }
  expectError(await call(room + "/operations", "POST", { clientId: "scope-too-large", text: "制作文稿", sourceId: ids[0], discussionThroughId: ids.at(-1) }), 400, "invalid_input");
  const active = await call(room + "/messages", "POST", { clientId: "scope-generating", text: "@CoCraft AI 尚未结束的讨论" });
  assert.equal(active.status, 201);
  const request = await upstream.next(); request.write("还在生成的段落");
  expectError(await call(room + "/operations", "POST", { clientId: "scope-streaming", text: "制作文稿", sourceId: active.data.aiMessage.id }), 400, "invalid_input");
  request.write("，现在完成。"); request.done();
  assert.equal(upstream.requestCount, 1);
});

test("M5-28 作品卡片私人修改使用完整固定版；双人基于同一旧版创作，各自分享不改采用 head", { timeout: 20_000 }, async t => {
  const { app, upstream, owner, room, call } = await fixture(t);
  const editor = await register(app, await createInvite(app, room, owner), "并行编辑");
  const original = wrapped(html.replace("一起出发。", "原版内容".repeat(700) + "尾部必须保留"));
  const base = await call(room + "/works", "POST", { clientId: "fixed-html-base", text: original, direct: true });
  assert.equal(base.status, 201);
  assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  const latest = await call(room + "/works", "POST", { clientId: "fixed-html-new-head", text: wrapped(html.replace("一起出发。", "最新共同版本")), baseId: base.data.id, direct: true });
  assert.equal((await adopt(app, room, owner, latest.data.id)).status, 204);
  const chats = await Promise.all([owner, editor].map(async actor => ({ actor,
    chat: (await call(room + "/workbench", "POST", {}, actor)).data.chat.id })));
  const runs = await Promise.all(chats.map(async ({ actor, chat }, index) => {
    const result = await call("/api/agent/runs", "POST", { sessionId: chat, clientId: `fixed-edit-${index}`, text: `仅修改标题${index}`, baseVersionId: base.data.id }, actor);
    assert.equal(result.status, 202, JSON.stringify(result.data)); return { ...result.data, actor };
  }));
  for (let index = 0; index < 2; index++) {
    const request = await upstream.next();
    assert.match(JSON.stringify(request.body.messages), /尾部必须保留/);
    assert.doesNotMatch(JSON.stringify(request.body.messages), /最新共同版本/);
    request.write(wrapped(html.replace("周末共创", `成员${index}的新标题`))); request.done();
  }
  for (const [index, run] of runs.entries()) {
    await until(async () => (await call(`/api/agent/runs/${run.runId}`, "GET", undefined, run.actor)).data.run.status === "COMPLETED");
    const candidate = await call(room + "/works", "POST", { clientId: `fixed-share-${index}`, draftId: run.aiMessageId }, run.actor);
    assert.equal(candidate.status, 201, JSON.stringify(candidate.data));
    const work = (await call(`${room}/works/${candidate.data.id}`)).data;
    assert.equal(work.baseId, base.data.id);
    assert.equal(work.headId, latest.data.id);
    assert.equal(work.artifact.mimeType, "text/html; charset=utf-8");
    assert.equal(work.adopted, false);
  }
  assert.equal((await call(`${room}/works/${base.data.id}`)).data.text, original);
  assert.equal((await call(`${room}/works/${base.data.id}`)).data.versions.length, 4);
});

for (const finish of ["cancel", "fail", "incomplete"]) test(`M5-29/31 ${finish} 的未完成 HTML 不生成可下载作品`, { timeout: 15_000 }, async t => {
  const { app, upstream, owner, room, call, operation } = await fixture(t);
  const input = { clientId: `partial-html-${finish}`, text: `未完成网页${finish}`, format: "html" };
  assert.equal((await call(room + "/operations", "POST", input)).status, 202);
  const request = await upstream.next(); request.write("```html\n<h1>未完成");
  const row = await until(async () => (await call(room + "/operations")).data.operations.find(item => item.text === input.text));
  const run = await until(async () => app.withDatabase(db => db.prepare("SELECT id FROM agent_runs WHERE client_request_id=?").get(row.id)));
  if (finish === "cancel") assert.equal((await call(`/api/agent/runs/${run.id}/cancel`, "POST", {})).status, 202);
  else if (finish === "fail") request.failMidStream();
  else request.done();
  const result = await operation(input.text);
  assert.ok(["failed", "stopped"].includes(result.status));
  expectError(await call(`${room}/works/${row.id}/download`), 404, "not_found");
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM room_artifacts").get().n), 0);
  assert.equal(upstream.requestCount, 1);
});

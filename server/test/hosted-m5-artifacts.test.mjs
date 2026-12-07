import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { adopt, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const sha256 = bytes => createHash("sha256").update(bytes).digest("hex");
const table = db => db.prepare("SELECT 1 FROM sqlite_master WHERE name='room_artifacts'").get();

async function waitForOperation(app, room, actor, text) {
  for (let attempt = 0; attempt < 120; attempt++) {
    const { data } = await app.call(room + "/operations", "GET", undefined, actor.cookie);
    const result = data.operations.find(item => item.text === text && item.status !== "streaming");
    if (result) return result;
    await delay(25);
  }
  assert.fail("作品操作没有进入终态");
}

test("M5-08～10 旧库升级后共享独立文件、保留历史、撤权和关闭开关后读取", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const otherRoom = await createRoom(app, owner, "另一房间");
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "只读");
  const call = (suffix, actor = owner, method = "GET", body) => app.call(room + suffix, method, body, actor?.cookie);
  const legacyText = "# 旧路线\n\n从南门出发。";
  const legacy = await call("/works", owner, "POST", { direct: true, clientId: "legacy-artifact", text: legacyText });
  assert.equal(legacy.status, 201);
  const baseId = legacy.data.id;
  assert.equal((await adopt(app, room, owner, baseId)).status, 204);
  await app.stop();
  app.withDatabase(db => db.exec("DROP TABLE room_artifacts"));
  assert.equal(app.withDatabase(table), undefined);
  app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "1";
  await app.start();
  assert.ok(app.withDatabase(table));
  const historic = await call(`/works/${baseId}`);
  assert.equal(historic.data.text, legacyText);
  assert.equal(historic.data.artifact, undefined);
  expectError(await call(`/works/${baseId}/download`), 404, "not_found");

  const revisedText = "# 旧路线\n\n从南门出发。\n夜间经灯市。";
  const input = { clientId: "artifact-revise", text: "补充夜间路线", baseId };
  assert.equal((await call("/operations", editor, "POST", input)).status, 202);
  const request = await upstream.next();
  request.write(revisedText); request.done();
  const ai = await waitForOperation(app, room, owner, input.text);
  assert.equal(ai.status, "done");
  const v = (await call(`/works/${ai.resultId}`, viewer)).data;
  assert.equal(v.parentVersionId, baseId);
  assert.equal(v.baseVersionId, baseId);
  assert.equal(v.headId, baseId);
  assert.deepEqual(v.changeSummary, { added: 1, removed: 0 });
  const artifactEvents = app.withDatabase(db => db.prepare("SELECT event, purpose, reply_to AS replyTo, data FROM messages WHERE room_id=? AND event LIKE 'artifact.%' ORDER BY seq")
    .all(room.split("/").at(-1)).map(row => ({ ...row, data: JSON.parse(row.data) })));
  assert.deepEqual(artifactEvents.map(event => event.event), ["artifact.updated"]);
  assert.equal(artifactEvents[0].purpose, "operation");
  assert.equal(artifactEvents[0].replyTo, v.id);
  assert.equal(artifactEvents[0].data.versionId, v.id);
  assert.equal(artifactEvents[0].data.artifactId, baseId);
  assert.equal(artifactEvents[0].data.sourceMessageId,
    app.withDatabase(db => db.prepare("SELECT reply_to FROM messages WHERE id=?").get(ai.id).reply_to));
  assert.equal(artifactEvents[0].data.runId, v.artifact.runId);
  const { artifact } = v;
  assert.deepEqual(artifact, {
    id: v.id, ownerId: editor.data.me.id, scope: { visibility: "room", roomId: room.split("/").at(-1) },
    runId: artifact.runId, mimeType: "text/markdown; charset=utf-8", checksum: sha256(revisedText),
    size: Buffer.byteLength(revisedText), createdAt: artifact.createdAt, source: "room_run", publiclyShared: false, downloadUrl: `${room}/works/${v.id}/download`,
  });
  assert.ok(Number.isFinite(Date.parse(artifact.createdAt)));
  const run = (await app.call(`/api/agent/runs/${artifact.runId}`, "GET", undefined, editor.cookie)).data.run;
  assert.equal(run.aiMessageId, v.id);
  assert.equal(run.status, "COMPLETED");
  const file = app.withDatabase(db => db.prepare("SELECT storage_key, run_id FROM room_artifacts WHERE version_id=?").get(v.id));
  assert.equal(file.run_id, artifact.runId);
  const path = join(app.env.COCRAFT_DATA_DIR, "files", "ar", file.storage_key);
  assert.equal(await readFile(path, "utf8"), revisedText);
  assert.equal((await call("/operations", editor, "POST", input)).status, 200);
  assert.equal(upstream.requestCount, 1);

  const download = actor => app.call(artifact.downloadUrl, "GET", undefined, actor?.cookie);
  const response = await download(viewer);
  assert.equal(response.status, 200);
  assert.equal(response.data, revisedText);
  assert.equal(response.headers.get("Content-Length"), String(artifact.size));
  assert.match(response.headers.get("Content-Disposition"), /^attachment;/);
  assert.equal(response.headers.get("Cache-Control"), "no-store");
  expectError(await download(null), 401, "unauthenticated");
  expectError(await app.call(`${otherRoom}/works/${v.id}/download`, "GET", undefined, owner.cookie), 404, "not_found");

  const member = { direct: true, clientId: "artifact-manual", text: "# 旧路线\n\n从东门出发。", baseId };
  expectError(await call("/works", viewer, "POST", member), 403, "forbidden");
  const both = await Promise.all([call("/works", editor, "POST", member), call("/works", editor, "POST", member)]);
  assert.deepEqual(both.map(result => result.status).sort(), [200, 201]);
  assert.equal(both[0].data.id, both[1].data.id);
  expectError(await call("/works", editor, "POST", { ...member, text: "另一份内容" }), 400, "invalid_input");
  const manual = (await call(`/works/${both[0].data.id}`)).data;
  assert.equal(manual.artifact.source, "member");
  assert.equal(manual.artifact.runId, null);
  assert.equal(app.withDatabase(db => db.prepare("SELECT event FROM messages WHERE id=(SELECT id FROM messages WHERE room_id=? AND event='artifact.updated' ORDER BY seq DESC LIMIT 1)").get(room.split("/").at(-1)).event), "artifact.updated");
  assert.equal(manual.baseVersionId, baseId);
  const sharePath = `${room}/works/${manual.id}/share`;
  expectError(await app.call(sharePath, "POST", {}, viewer.cookie), 403, "forbidden");
  const firstShare = await app.call(sharePath, "POST", {}, editor.cookie);
  assert.equal(firstShare.status, 201);
  assert.equal((await app.call(firstShare.data.url)).data, member.text);
  assert.equal((await call(`/works/${manual.id}`)).data.artifact.publiclyShared, true);
  assert.equal(app.withDatabase(db => db.prepare("SELECT token_hash FROM room_artifact_shares WHERE version_id=? AND revoked_at IS NULL")
    .get(manual.id).token_hash), sha256(firstShare.data.url.split("/").at(-1)));
  const secondShare = await app.call(sharePath, "POST", {}, owner.cookie);
  assert.equal(secondShare.status, 201);
  expectError(await app.call(firstShare.data.url), 404, "not_found");
  assert.equal((await app.call(secondShare.data.url)).data, member.text);
  expectError(await app.call(sharePath, "DELETE", {}, viewer.cookie), 403, "forbidden");
  assert.equal((await app.call(sharePath, "DELETE", {}, owner.cookie)).status, 204);
  expectError(await app.call(secondShare.data.url), 404, "not_found");
  assert.equal((await call(`/works/${manual.id}`)).data.artifact.publiclyShared, false);
  const renameInput = { clientId: "rename-shared-work", title: "夜间南门路线" };
  expectError(await call(`/works/${manual.id}`, viewer, "PATCH", renameInput), 403, "forbidden");
  assert.deepEqual((await call(`/works/${manual.id}`, editor, "PATCH", renameInput)).data,
    { title: renameInput.title, duplicate: false });
  assert.deepEqual((await call(`/works/${manual.id}`, editor, "PATCH", renameInput)).data,
    { title: renameInput.title, duplicate: true });
  assert.equal((await call(`/works/${baseId}`)).data.title, renameInput.title);
  assert.equal((await call(`/works/${v.id}`)).data.title, renameInput.title);
  assert.equal((await call(`/works/${manual.id}`)).data.title, renameInput.title);
  assert.equal((await call(`/works/${manual.id}`)).data.text, member.text);
  assert.equal((await call("/stage")).data.works.find(item => item.rootId === baseId).title, renameInput.title);
  assert.equal((await call("/operations")).data.operations.find(item => item.event === "work.renamed").kind, "rename");
  expectError(await call(`/works/${manual.id}`, editor, "PATCH", { ...renameInput, title: "不同名称" }), 400, "invalid_input");
  expectError(await call(`/works/${manual.id}`, editor, "PATCH", { clientId: "rename-empty-work", title: "   " }), 400, "invalid_input");
  assert.deepEqual(app.withDatabase(db => [db.prepare("SELECT count(*) AS n FROM room_artifacts").get().n,
    db.prepare("PRAGMA user_version").get().user_version, db.prepare("PRAGMA foreign_key_check").all()]), [2, 10, []]);
  assert.equal((await adopt(app, room, owner, v.id)).status, 204);
  assert.equal((await call(`/works/${baseId}`)).data.text, legacyText);
  assert.equal((await app.call(manual.artifact.downloadUrl, "GET", undefined, owner.cookie)).data, member.text);

  await writeFile(path, revisedText.replace("灯市", "夜市"));
  expectError(await download(owner), 503, "artifact_unavailable");
  await writeFile(path, revisedText);
  assert.equal((await call(`/members/${viewer.data.me.id}`, owner, "DELETE", {})).status, 204);
  expectError(await download(viewer), 403, "not_member");
  await app.stop();
  app.env.COCRAFT_HARNESS_ROOM_OPERATIONS = "0";
  app.env.HARNESS_ENABLED = "0";
  await app.start();
  assert.equal((await download(owner)).data, revisedText);
  assert.equal((await call(`/works/${baseId}`)).data.text, legacyText);
  assert.equal((await call(`/works/${v.id}`)).data.adopted, true);
});

test("M5-09 存储失败不发布人工候选或完成 AI Run", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1",
    COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const path = join(app.env.COCRAFT_DATA_DIR, "files");
  await writeFile(path, "阻止目录创建");
  const manual = { direct: true, clientId: "file-error-member", text: "# 路线" };
  const post = (suffix, input) => app.call(room + suffix, "POST", input, owner.cookie);
  expectError(await post("/works", manual), 503, "artifact_unavailable");
  const aiInput = { clientId: "file-error-assistant", text: "创建一份路线" };
  assert.equal((await post("/operations", aiInput)).status, 202);
  const request = await upstream.next();
  request.write("# 无法保存"); request.done();
  const operation = await waitForOperation(app, room, owner, aiInput.text);
  assert.equal(operation.status, "failed");
  const row = app.withDatabase(db => db.prepare("SELECT status, data FROM agent_runs WHERE session_id=?").get(room.split("/").at(-1)));
  assert.equal(row.status, "FAILED");
  assert.equal(JSON.parse(row.data).error.code, "storage_busy");
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM room_artifacts").get().n), 0);
  await rename(path, path + "-blocked");
  assert.equal((await post("/works", manual)).status, 201);
});

test("M5-11 工作台可按版本读取，并经持久审批创建和改版 Artifact 候选", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1",
    COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "作品编辑");
  const base = await app.call(room + "/works", "POST", { direct: true, clientId: "tool-artifact-base", text: "# 基线\n\n第一版" }, owner.cookie);
  assert.equal(base.status, 201);
  assert.equal((await adopt(app, room, owner, base.data.id)).status, 204);
  const chat = (await app.call(room + "/workbench", "POST", {}, editor.cookie)).data.chat.id;
  const start = async (clientId, text, baseVersionId) => {
    const response = await app.call("/api/agent/runs", "POST", { sessionId: chat, clientId, text, skill: "none", baseVersionId }, editor.cookie);
    assert.equal(response.status, 202, JSON.stringify(response.data));
    return { runId: response.data.runId, model: await upstream.next() };
  };
  const wait = async (runId, status) => {
    for (let attempt = 0; attempt < 180; attempt++) {
      const response = await app.call(`/api/agent/runs/${runId}`, "GET", undefined, editor.cookie);
      if (response.data.run?.status === status) return response.data.run;
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(response.data.run?.status)) assert.fail(JSON.stringify(response.data));
      await delay(25);
    }
    assert.fail(`Run 未达到 ${status}`);
  };
  const approve = async (item, toolName, args) => {
    item.model.tools([toolName, args]);
    const paused = await wait(item.runId, "SUSPENDED");
    const path = `/api/agent/runs/${item.runId}/approvals/${paused.approvalId}`;
    const detail = await app.call(path, "GET", undefined, editor.cookie);
    assert.equal(detail.status, 200);
    assert.equal((await app.call(path, "POST", { decision: "approved" }, editor.cookie)).status, 202);
    return { path, model: await upstream.next() };
  };
  const finish = async (item, text) => {
    item.model.write(text); item.model.done();
    return wait(item.runId, "COMPLETED");
  };

  const reading = await start("tool-artifact-read", "读取共享基线");
  assert.ok(reading.model.body.tools.some(tool => tool.function.name === "read_artifact"));
  assert.ok(reading.model.body.tools.some(tool => tool.function.name === "create_artifact_draft"));
  assert.ok(reading.model.body.tools.some(tool => tool.function.name === "revise_artifact"));
  reading.model.tools(["read_artifact", { versionId: base.data.id }]);
  const readNext = await upstream.next();
  const readResult = JSON.parse(readNext.body.messages.find(message => message.role === "tool").content);
  assert.equal(readResult.text, "# 基线\n\n第一版");
  await finish({ runId: reading.runId, model: readNext }, "已读取基线。");

  const initial = await start("tool-artifact-create", "创建新的地图草稿");
  const created = await approve(initial, "create_artifact_draft", { expectedHead: null, text: "# 新地图\n\n从北门出发" });
  await finish({ runId: initial.runId, model: created.model }, "地图候选已保存。");
  const createdVersion = app.withDatabase(db => db.prepare(`SELECT id FROM messages WHERE room_id=? AND purpose='operation'
    AND kind='ai' AND text LIKE '# 新地图%' ORDER BY seq DESC LIMIT 1`).get(room.split("/").at(-1))?.id);
  assert.ok(createdVersion);
  const createdDetails = (await app.call(`${room}/works/${createdVersion}`, "GET", undefined, owner.cookie)).data;
  assert.equal(createdDetails.artifact.source, "approved_tool");
  assert.equal(createdDetails.artifact.runId, null);
  assert.equal(app.withDatabase(db => db.prepare("SELECT run_id FROM room_artifacts WHERE version_id=?").get(createdVersion).run_id), initial.runId);
  assert.equal(app.withDatabase(db => db.prepare("SELECT event FROM messages WHERE event='artifact.created' AND reply_to=?").get(createdVersion).event), "artifact.created");
  assert.equal((await app.call(createdDetails.artifact.downloadUrl, "GET", undefined, owner.cookie)).data, "# 新地图\n\n从北门出发");

  const revision = await start("tool-artifact-revise", "按已采用基线修订地图", base.data.id);
  const revised = await approve(revision, "revise_artifact", { baseId: base.data.id, expectedHead: base.data.id,
    text: "# 基线\n\n第一版\n补充无障碍路线" });
  await finish({ runId: revision.runId, model: revised.model }, "修订候选已保存。");
  const revisedVersion = app.withDatabase(db => db.prepare(`SELECT id FROM messages WHERE room_id=? AND purpose='operation'
    AND kind='ai' AND text LIKE '# 基线%' ORDER BY seq DESC LIMIT 1`).get(room.split("/").at(-1))?.id);
  assert.ok(revisedVersion);
  const revisedDetails = (await app.call(`${room}/works/${revisedVersion}`, "GET", undefined, owner.cookie)).data;
  assert.equal(revisedDetails.baseVersionId, base.data.id);
  assert.equal(revisedDetails.artifact.source, "approved_tool");
  assert.equal(revisedDetails.artifact.runId, null);
  assert.equal(app.withDatabase(db => db.prepare("SELECT run_id FROM room_artifacts WHERE version_id=?").get(revisedVersion).run_id), revision.runId);
  assert.equal(await app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM room_artifacts WHERE owner_id=?").get(editor.data.me.id).n), 2);
});

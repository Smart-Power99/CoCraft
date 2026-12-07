import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

test("M5-50～54. 两人并行贡献 Markdown，按版本反馈、采用，离线与新成员接续", { timeout: 25_000 }, async t => {
  const gateway = await fakeUpstream(t);
  const app = await hosted(t, { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("甲");
  const created = await app.call("/api/rooms", "POST", { name: "城市导览", goal: "补全老城步行地图" }, owner.cookie);
  assert.equal(created.status, 201);
  const room = "/api/rooms/" + created.data.room.id;
  const editor = await register(app, await createInvite(app, room, owner), "乙");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听");
  const call = (user, suffix, body, method = body ? "POST" : "GET") => app.call(room + suffix, method, body, user.cookie);
  const contribute = (user, clientId, text, baseId) => call(user, "/works", { direct: true, clientId, text, baseId });
  const version = async (user, id) => {
    const response = await call(user, "/works/" + id);
    assert.equal(response.status, 200);
    return response.data;
  };
  const adopt = (user, id, head) => call(user, "/confirmations", { messageId: id, expectedHeadVersionId: head, clientId: `adopt-${id}` });
  const baseText = "# 老城地图\n\n从东门出发";
  const base = await contribute(owner, "cobuild-initial", baseText);
  assert.equal(base.status, 201, JSON.stringify(base.data));
  const baseId = base.data.id;
  assert.equal((await adopt(owner, baseId, null)).status, 204);
  const task = await call(owner, "/tasks", { clientId: "cobuild-task", title: "核实夜间开放路线", baseVersionId: baseId });
  assert.equal(task.status, 201);
  const myTasks = user => app.call("/api/me/tasks", "GET", undefined, user.cookie);
  assert.deepEqual((await myTasks(owner)).data.tasks, [{ id: task.data.task.id, title: "核实夜间开放路线", status: "open",
    roomId: created.data.room.id, roomName: "城市导览" }]);
  assert.deepEqual((await myTasks(editor)).data.tasks, []);
  assert.deepEqual((await myTasks(viewer)).data.tasks, []);
  assert.equal((await call(viewer, "/tasks/" + task.data.task.id)).data.task.id, task.data.task.id);

  const otherRoom = await createRoom(app, owner, "独立房间");
  expectError(await app.call(otherRoom + "/works", "POST", { direct: true, clientId: "cobuild-cross-room",
    baseId, text: "其他房间的版本" }, owner.cookie), 404, "not_found");
  expectError(await call(viewer, "/works", { direct: true, clientId: "cobuild-viewer", baseId, text: "越权" }), 403, "forbidden");
  expectError(await call(owner, "/works", { direct: true, clientId: "cobuild-invalid", draftId: baseId, text: "混用两种入口" }),
    400, "invalid_input");

  const snapshot = await call(owner, "");
  const ownerStream = await app.events(`${room}/events?cursor=room&after=${snapshot.data.roomEventSeq}`, owner.cookie);
  // Both candidates use the same immutable base while the first AI request is running.
  const requested = await call(owner, "/operations", { clientId: "cobuild-ai-revision", text: "补充夜间路线", baseId });
  assert.equal(requested.status, 202);
  const model = await gateway.next();
  assert.deepEqual(JSON.parse(model.body.messages.at(-1).content), { request: "补充夜间路线", version: baseText });
  const manual = await contribute(editor, "cobuild-manual", "# 老城地图\n\n从东门出发\n走亲子步道", baseId);
  assert.equal(manual.status, 201);
  const manualId = manual.data.id;
  assert.deepEqual((await contribute(editor, "cobuild-manual", "# 老城地图\n\n从东门出发\n走亲子步道", baseId)).data, manual.data);
  expectError(await contribute(editor, "cobuild-manual", "不同的工作", baseId), 400, "invalid_input");
  model.write("# 老城地图\n\n从东门出发\n经过夜市"); model.done();
  let generated;
  for (let i = 0; i < 100 && !generated; i++) {
    generated = (await call(owner, "/operations")).data.operations.find(item => item.kind === "revise" && item.status === "done");
    if (!generated) await delay(25);
  }
  assert.ok(generated?.resultId);
  const aiId = generated.resultId;
  const stage = await call(viewer, "/stage");
  assert.deepEqual(new Set(stage.data.works.map(item => item.id)), new Set([baseId, manualId, aiId]));
  assert.equal((await version(viewer, aiId)).aiAssisted, true);
  const manualVersion = await version(viewer, manualId);
  assert.equal(manualVersion.aiAssisted, false);
  assert.deepEqual(manualVersion.change, { baseTitle: "老城地图", added: 1, removed: 0 });
  assert.equal(manualVersion.baseId, baseId);

  const note = { clientId: "cobuild-editor-feedback", text: "夜市后面补上返程提示。" };
  expectError(await call(viewer, `/works/${aiId}/feedback`, note), 403, "forbidden");
  const feedback = await call(editor, `/works/${aiId}/feedback`, note);
  assert.equal(feedback.status, 201);
  assert.equal((await call(editor, `/works/${aiId}/feedback`, note)).status, 200);
  expectError(await call(editor, `/works/${manualId}/feedback`, note), 400, "invalid_input");
  for (;;) {
    const frame = await ownerStream.next();
    assert.ok(frame);
    if (frame.event !== "room-event" || frame.data?.messageId !== feedback.data.id) continue;
    assert.ok(frame.data.contentRev);
    assert.equal(frame.data.message, undefined, "房间流只通知作品刷新，版本详情读取反馈正文");
    break;
  }
  await ownerStream.close();
  expectError(await adopt(viewer, aiId, baseId), 403, "forbidden");
  assert.equal((await adopt(owner, aiId, baseId)).status, 204);
  assert.equal((await version(viewer, aiId)).feedback[0].text, note.text);
  assert.deepEqual((await version(viewer, manualId)).feedback, []);

  // 甲 is offline. A new editor opens the room progress and continues the chosen version.
  const newcomer = await register(app, await createInvite(app, room, editor), "丙");
  const progress = (await call(newcomer, "/progress")).data;
  assert.equal(progress.sharedGoal.text, "补全老城步行地图");
  assert.deepEqual(progress.adopted.map(item => item.versionId), [aiId]);
  assert.deepEqual(progress.buildTasks.map(item => item.id), [task.data.task.id]);
  assert.ok(progress.contributions.some(item => item.kind === "adopt" && item.versionId === aiId && item.author === "甲"));
  assert.ok(progress.contributions.some(item => item.kind === "feedback" && item.versionId === aiId && item.author === "乙"));
  assert.ok(progress.contributions.some(item => item.versionId === manualId && !item.aiAssisted && item.change.added === 1));
  const continued = await contribute(newcomer, "cobuild-continue", "# 老城地图\n\n从东门出发\n经过夜市\n沿南街返回", aiId);
  assert.equal(continued.status, 201);
  const third = await version(newcomer, continued.data.id);
  assert.equal(third.baseId, aiId);
  assert.equal(third.headId, aiId);
  assert.deepEqual(new Set(third.versions.map(item => item.id)), new Set([baseId, aiId, manualId, third.id]));
  assert.equal((await version(newcomer, baseId)).text, baseText);
  const legacyWorkbench = await call(newcomer, "/workbench", undefined);
  assert.equal(legacyWorkbench.data.chat, null, "直接贡献不会建立私人工作区");
  assert.equal(gateway.requestCount, 1, "只有明确的 AI 改版调用模型");
  const edit = await call(editor, "/live-edits", { id: "cobuild-edit-editor", baseId: aiId });
  assert.equal(edit.status, 200);
  assert.equal((await call(owner, "/members/" + editor.data.me.id, { role: "viewer" }, "PATCH")).status, 200);
  assert.equal((await call(owner, "/live-edits", { id: "cobuild-edit-owner", baseId: aiId })).status, 200,
    "降权立即释放直接编辑租约");
  await app.stop();
  app.env.HARNESS_ENABLED = "0";
  await app.start();
  expectError(await myTasks(owner), 404, "not_found");
  assert.equal((await version(newcomer, aiId)).text, "# 老城地图\n\n从东门出发\n经过夜市");
  assert.equal((await version(newcomer, aiId)).feedback, undefined);
  await app.stop();
  app.env.HARNESS_ENABLED = "1";
  await app.start();
  assert.equal((await version(newcomer, aiId)).feedback[0].id, feedback.data.id);
  assert.equal((await myTasks(owner)).data.tasks[0].id, task.data.task.id);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), 10);
});

test("M5-02. 聊天显式引用授权作品版本，同一提交编号固定基线", { timeout: 20_000 }, async t => {
  const gateway = await fakeUpstream(t);
  const app = await hosted(t, { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("甲");
  const room = await createRoom(app, owner, "路线工作室");
  const foreign = await createRoom(app, owner, "另一个房间");
  const publish = async (path, clientId, text) => {
    const result = await app.call(path + "/works", "POST", { direct: true, clientId, text }, owner.cookie);
    assert.equal(result.status, 201);
    return result.data.id;
  };
  const baseVersionId = await publish(room, "composer-base", "# 导览\n\n先保留南街");
  const otherVersion = await publish(foreign, "composer-remote", "# 不对这个房间公开");
  const submit = body => app.call("/api/agent/runs", "POST", { sessionId: room.split("/").at(-1), ...body }, owner.cookie);
  const request = { clientId: "composer-public", text: "@CoCraft AI 看看这版怎么改", baseVersionId };
  expectError(await submit({ ...request, baseVersionId: otherVersion }), 400, "invalid_input");
  expectError(await submit({ ...request, text: "只发一条普通消息" }), 400, "invalid_input");
  const accepted = await submit(request);
  assert.equal(accepted.status, 202, JSON.stringify(accepted.data));
  assert.equal(accepted.data.message.data.workVersionId, baseVersionId);
  assert.equal((await submit(request)).data.runId, accepted.data.runId);
  expectError(await submit({ ...request, baseVersionId: undefined }), 400, "invalid_input");
  const model = await gateway.next();
  const input = JSON.stringify(model.body.messages);
  assert.ok(input.includes(baseVersionId) && input.includes("先保留南街"));
  assert.ok(!input.includes(otherVersion) && !input.includes("不对这个房间公开"));
  model.write("建议保留南街的原入口。"); model.done();
  const context = await app.call(`/api/agent/runs/${accepted.data.runId}/context`, "GET", undefined, owner.cookie);
  assert.equal(context.data.baseVersionId, baseVersionId);
});

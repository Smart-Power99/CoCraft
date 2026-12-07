import assert from "node:assert/strict";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { adopt, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const runs = "/api/agent/runs";

test("M3-32～35 Room 工具读取、候选发布、采用 CAS、权限撤销及出账主体", { timeout: 30_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "房间编辑");
  const ownerChat = (await app.call(`${room}/workbench`, "POST", {}, owner.cookie)).data.chat.id;
  const editorChat = (await app.call(`${room}/workbench`, "POST", {}, editor.cookie)).data.chat.id;
  const base = await app.call(`${room}/works`, "POST", { clientId: "room-tool-base", text: "# 展厅基线" }, owner.cookie);
  assert.equal(base.status, 201);
  const baseId = base.data.id;
  const confirm = (messageId, expectedHead = null) => app.call(`${room}/confirmations`, "POST", { messageId, expectedHeadVersionId: expectedHead, clientId: `adopt-${messageId}` }, owner.cookie);
  assert.equal((await confirm(baseId)).status, 204);
  const adopted = async () => (await app.call(room, "GET", undefined, owner.cookie)).data.adoptedVersions?.[0]?.versionId;
  assert.equal(await adopted(), baseId);
  async function wait(user, runId, status) {
    for (let i = 0; i < 180; i++) {
      const { data } = await app.call(`${runs}/${runId}`, "GET", undefined, user.cookie);
      if (data.run?.status === status) return data.run;
      if (["COMPLETED", "FAILED", "CANCELLED"].includes(data.run?.status)) assert.fail(JSON.stringify(data));
      await delay(25);
    }
    assert.fail(`未达到 ${status}`);
  }
  async function start(user, chat, clientId, text) {
    const result = await app.call(runs, "POST", { sessionId: chat, clientId, text, skill: "none" }, user.cookie);
    assert.equal(result.status, 202, JSON.stringify(result.data));
    return { id: result.data.runId, model: await upstream.next() };
  }
  async function approval(user, item, tool, args) {
    item.model.tools([tool, args]);
    const paused = await wait(user, item.id, "SUSPENDED");
    const path = `${runs}/${item.id}/approvals/${paused.approvalId}`;
    return { path, data: (await app.call(path, "GET", undefined, user.cookie)).data.approval };
  }
  const approve = (path, user, decision = "approved") => app.call(path, "POST", { decision }, user.cookie);
  async function finish(user, runId) {
    const model = await upstream.next();
    const content = JSON.parse(model.body.messages.find(message => message.role === "tool").content);
    model.write("已处理作品。"); model.done();
    await wait(user, runId, "COMPLETED");
    return content;
  }
  const publicRun = await start(owner, room.split("/").at(-1), "room-public-goal", "@CoCraft AI 看已有目标");
  assert.ok(publicRun.model.body.tools.some(item => item.function.name === "read_room_goal"));
  assert.ok(!publicRun.model.body.tools.some(item => item.function.name === "propose_room_candidate"));
  publicRun.model.tools(["read_room_goal", {}]);
  assert.equal((await finish(owner, publicRun.id)).adopted[0].versionId, baseId);
  const proposing = await start(editor, editorChat, "room-candidate-1", "提出一份候选方案");
  assert.ok(!proposing.model.body.tools.some(item => item.function.name === "request_room_adoption"));
  const candidateRequest = { baseId, expectedHead: baseId, text: "# 候选正文" };
  const proposal = await approval(editor, proposing, "propose_room_candidate", candidateRequest);
  assert.equal(proposal.data.action, "publish");
  assert.equal(proposal.data.preview, candidateRequest.text);
  expectError(await app.call(proposal.path, "GET", undefined, owner.cookie), 404, "not_found");
  assert.equal(await adopted(), baseId);
  assert.equal((await approve(proposal.path, editor)).status, 202);
  const { versionId } = await finish(editor, proposing.id);
  app.withDatabase(db => {
    const usage = db.prepare("SELECT count FROM usage_daily WHERE user_id=?");
    assert.equal(usage.get(owner.data.me.id).count, 1);
    assert.equal(usage.get(editor.data.me.id).count, 1);
  });
  assert.equal(await adopted(), baseId);
  assert.equal((await app.call(`${room}/works/${versionId}`, "GET", undefined, owner.cookie)).status, 200);
  const adopting = await start(owner, ownerChat, "room-adoption-1", "采用已有候选");
  const adoption = await approval(owner, adopting, "request_room_adoption", { versionId, expectedHead: baseId });
  assert.equal(adoption.data.action, "adopt");
  assert.equal((await approve(adoption.path, owner)).status, 202);
  assert.equal((await finish(owner, adopting.id)).versionId, versionId);
  assert.equal(await adopted(), versionId);

  const candidate = (await app.call(`${room}/works`, "POST", { clientId: "stale-candidate", text: "# 待采用", baseId: versionId }, owner.cookie)).data.id;
  const stale = await start(owner, ownerChat, "room-adoption-2", "采用第二个候选");
  const staleApproval = await approval(owner, stale, "request_room_adoption", { versionId: candidate, expectedHead: versionId });
  const rival = (await app.call(`${room}/works`, "POST", { clientId: "rival-candidate", text: "# 先被采用", baseId: versionId }, owner.cookie)).data.id;
  assert.equal((await confirm(rival, versionId)).status, 204);
  assert.ok([403, 409].includes((await approve(staleApproval.path, owner)).status));
  await approve(staleApproval.path, owner, "denied");
  assert.equal((await finish(owner, stale.id)).error.code, "forbidden");
  assert.equal(await adopted(), rival);
  const revoked = await start(editor, editorChat, "room-candidate-2", "从当前采用版提出另一候选");
  const revokeApproval = await approval(editor, revoked, "propose_room_candidate", { baseId: rival, expectedHead: rival, text: "# 不应发布" });
  assert.equal((await app.call(`${room}/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie)).status, 204);
  assert.ok([403, 404, 409].includes((await approve(revokeApproval.path, editor)).status));
  assert.equal(await adopted(), rival);
  app.withDatabase(db => {
    assert.deepEqual(db.prepare("SELECT actor_id FROM agent_runs WHERE id=?").get(proposing.id).actor_id, editor.data.me.id);
    assert.equal(db.prepare("SELECT count(*) AS n FROM messages WHERE room_id=? AND text='# 不应发布'").get(room.split("/").at(-1)).n, 0);
  });
});

test("G3-C1 采用批准已持久化后主线变化，重启接续也不能落下旧采用", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0",
    COCRAFT_TEST_KILL_APPROVAL: "1" }, fileURLToPath(new URL("./m3-approval-entry.mjs", import.meta.url)));
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const chat = (await app.call(`${room}/workbench`, "POST", {}, owner.cookie)).data.chat.id;
  async function work(clientId, text, baseId) {
    const result = await app.call(`${room}/works`, "POST", { clientId, text, baseId }, owner.cookie);
    assert.equal(result.status, 201);
    return result.data.id;
  }
  const baseId = await work("room-head-before", "# 当前版本");
  assert.equal((await app.call(`${room}/confirmations`, "POST", { messageId: baseId, expectedHeadVersionId: null, clientId: "adopt-approved-base" }, owner.cookie)).status, 204);
  const versionId = await work("room-approved-version", "# 待采用版本", baseId);
  const alternateId = await work("room-alternate-version", "# 其他候选", baseId);
  const sent = await app.call(runs, "POST", { sessionId: chat, clientId: "room-stale-approved", text: "采用这条候选", skill: "none" }, owner.cookie);
  assert.equal(sent.status, 202);
  (await upstream.next()).tools(["request_room_adoption", { versionId, expectedHead: baseId }]);
  const runId = sent.data.runId;
  let approvalId;
  for (let i = 0; i < 150 && !approvalId; i++) {
    approvalId = (await app.call(`${runs}/${runId}`, "GET", undefined, owner.cookie)).data.run?.approvalId;
    if (!approvalId) await delay(25);
  }
  assert.ok(approvalId);
  await assert.rejects(app.call(`${runs}/${runId}/approvals/${approvalId}`, "POST", { decision: "approved" }, owner.cookie));
  await app.stop("SIGKILL");
  const legacy = await hosted(t, { HARNESS_ENABLED: "0", COCRAFT_DATA_DIR: dirname(app.database) });
  await legacy.start();
  assert.equal((await legacy.call(`${room}/confirmations`, "POST", { messageId: alternateId, expectedHeadVersionId: baseId, clientId: "adopt-approved-rival" }, owner.cookie)).status, 204);
  await legacy.stop();
  await app.start();
  const resumed = await upstream.next();
  assert.equal(JSON.parse(resumed.body.messages.find(message => message.role === "tool").content).error.code, "forbidden");
  resumed.write("采用基线已有更新。"); resumed.done();
  assert.equal((await app.call(room, "GET", undefined, owner.cookie)).data.adoptedVersions[0].versionId, alternateId);
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT status FROM agent_approvals WHERE id=?").get(approvalId).status, "approved");
    const types = db.prepare("SELECT type FROM agent_events WHERE run_id=?").all(runId).map(item => item.type);
    assert.ok(types.includes("tool.denied"));
    assert.ok(!types.includes("tool.started"));
  });
});

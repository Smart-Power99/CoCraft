import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const submitGoal = (app, room, user, text, expectedRevision) =>
  app.call(room + "/goal", "PATCH", { text, expectedRevision }, user.cookie);

test("M5-45/46 可选共同目标，成员查看，房主并发修改保留版本、编辑人和 Room 接续", { timeout: 20_000 }, async t => {
  const app = await hosted(t, { HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const made = await app.call("/api/rooms", "POST", { name: "城门展厅", goal: " 保留历史入口 " }, owner.cookie);
  assert.equal(made.status, 201, JSON.stringify(made.data));
  const room = "/api/rooms/" + made.data.room.id;
  const empty = await createRoom(app, owner, "自由探索");
  assert.deepEqual((await app.call(empty + "/stage", "GET", undefined, owner.cookie)).data.goal, { text: "", revision: 0 });
  expectError(await app.call(room + "/goal"), 401, "unauthenticated");
  const member = await register(app, await createInvite(app, room, owner, "viewer"), "只读成员");
  const initial = (await app.call(room + "/stage", "GET", undefined, member.cookie)).data.goal;
  assert.equal(initial.text, "保留历史入口");
  assert.equal(initial.editedBy.id, owner.data.me.id);
  expectError(await submitGoal(app, room, member, "越权编辑", initial.revision), 403, "forbidden");
  const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  expectError(await app.call(`/api/rooms/${chat}/goal`, "GET", undefined, owner.cookie), 404, "not_found");

  const snapshot = (await app.call(room, "GET", undefined, member.cookie)).data;
  const stream = await app.events(`${room}/events?cursor=room&after=${snapshot.roomEventSeq}`, member.cookie);
  let current;
  try {
    const edits = await Promise.all([
      submitGoal(app, room, owner, "加上夜间导览", initial.revision),
      submitGoal(app, room, owner, "加上亲子路线", initial.revision),
    ]);
    assert.deepEqual(edits.map(edit => edit.status).sort(), [200, 409]);
    current = edits.find(edit => edit.status === 200).data.goal;
    const rejected = edits.find(edit => edit.status === 409);
    expectError(rejected, 409, "goal_changed");
    assert.deepEqual(rejected.data.current, current);
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame);
      if (frame.event !== "room-event" || frame.data.message?.event !== "room.goal_changed") continue;
      assert.equal(frame.data.message.id, current.id);
      assert.equal(frame.data.message.seq, current.revision);
      assert.equal(frame.data.message.data.goal, undefined);
      break;
    }
  } finally { await stream.close(); }
  const progress = (await app.call(room + "/progress", "GET", undefined, member.cookie)).data;
  assert.deepEqual(progress.sharedGoal, { text: current.text, revision: current.revision });
  const cleared = await submitGoal(app, room, owner, "   ", current.revision);
  assert.equal(cleared.status, 200);
  assert.equal(cleared.data.goal.text, "");
  await app.stop();
  await app.start();
  const saved = (await app.call(room + "/goal", "GET", undefined, member.cookie)).data;
  assert.deepEqual(saved.history, [cleared.data.goal, current, initial]);
  assert.equal((await submitGoal(app, room, owner, "", saved.goal.revision)).data.goal.revision, saved.goal.revision);
  assert.deepEqual((await app.call(room + "/goal?before=" + current.revision, "GET", undefined, member.cookie)).data.history, [initial]);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), 10);
});

test("M5-46 更新共同目标后，正在执行的工作区 Run 继续采用原目标与作品版本", { timeout: 20_000 }, async t => {
  const gateway = await fakeUpstream(t);
  const app = await hosted(t, { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const original = (await submitGoal(app, room, owner, "FIRST_ROOM_GOAL", 0)).data.goal;
  const sessionId = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const work = await app.call(room + "/works", "POST", { clientId: "m5-initial-version", text: "# 城门底图" }, owner.cookie);
  assert.equal(work.status, 201);
  const started = await app.call("/api/agent/runs", "POST", { sessionId, clientId: "m5-test-goal-run", skill: "none",
    text: "修改底图安排", baseVersionId: work.data.id }, owner.cookie);
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const first = await gateway.next();
  assert.match(JSON.stringify(first.body.messages), /FIRST_ROOM_GOAL/);
  assert.doesNotMatch(first.system, /FIRST_ROOM_GOAL/);
  assert.equal((await submitGoal(app, room, owner, "SECOND_ROOM_GOAL", original.revision)).status, 200);
  const path = "/api/agent/runs/" + started.data.runId;
  assert.deepEqual((await app.call(path, "GET", undefined, owner.cookie)).data.run.contextNotice,
    { goalChanged: true, versionChanged: false });
  first.tools(["read_artifact", { versionId: work.data.id }]);
  const second = await gateway.next();
  assert.match(JSON.stringify(second.body.messages), /FIRST_ROOM_GOAL/);
  assert.doesNotMatch(JSON.stringify(second.body.messages), /SECOND_ROOM_GOAL/);
  const stream = await app.events(path + "/events", owner.cookie);
  try {
    second.write("继续使用原目标"); second.done();
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame);
      assert.notEqual(frame.data?.type, "run.failed", JSON.stringify(frame));
      if (frame.data?.type === "run.completed") break;
    }
  } finally { await stream.close(); }
});

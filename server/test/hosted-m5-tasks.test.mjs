import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const tableCount = app => app.withDatabase(db => db.prepare(
  "SELECT count(*) AS n FROM sqlite_master WHERE type='table' AND name LIKE 'room_task%'").get().n);

test("M5-47～49 建造任务：开关关闭无表无路由，领取 CAS、权限、状态命令、并列贡献与重启", { timeout: 25_000 }, async t => {
  const legacy = await hosted(t, { HARNESS_ENABLED: "0" });
  await legacy.start();
  const legacyOwner = await legacy.setup();
  const legacyRoom = await createRoom(legacy, legacyOwner);
  expectError(await legacy.call(legacyRoom + "/tasks", "POST", { clientId: "legacy-task-01", title: "旧入口" },
    legacyOwner.cookie), 404, "not_found");
  assert.equal(tableCount(legacy), 0);
  await legacy.stop();

  const gateway = await fakeUpstream(t);
  const app = await hosted(t, { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("甲");
  const room = await createRoom(app, owner, "城市导览");
  const roomId = room.split("/").at(-1);
  const editor = await register(app, await createInvite(app, room, owner), "乙");
  const helper = await register(app, await createInvite(app, room, owner), "丙");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "旁听");
  const call = (user, path, input, method = "POST") => app.call(room + path, method, input, user.cookie);
  const tasks = async user => (await call(user, "/stage", undefined, "GET")).data.tasks;
  const act = (user, task, action, revision = task.revision) =>
    call(user, `/tasks/${task.id}/commands`, { action, expectedRevision: revision });
  assert.equal(tableCount(app), 3);
  assert.deepEqual(await tasks(viewer), []);

  assert.equal((await call(owner, "/workbench", {})).status, 200);
  const base = await call(owner, "/works", { clientId: "m5-task-base", text: "# 导览\n\n老城入口" });
  assert.equal(base.status, 201);
  expectError(await call(viewer, "/tasks", { clientId: "m5-task-viewer", title: "旁听不能建" }), 403, "forbidden");
  const created = await call(owner, "/tasks", { clientId: "m5-task-route", title: "补一条夜间路线", baseVersionId: base.data.id });
  assert.equal(created.status, 201, JSON.stringify(created.data));
  let task = created.data.task;
  assert.equal(task.status, "open");
  assert.equal(task.assignee, null);
  assert.deepEqual(task.base, { versionId: base.data.id, rootId: base.data.id, title: "导览" });
  const again = await call(owner, "/tasks", { clientId: "m5-task-route", title: "补一条夜间路线", baseVersionId: base.data.id });
  assert.equal(again.status, 200);
  assert.equal(again.data.task.id, task.id);
  expectError(await call(owner, "/tasks", { clientId: "m5-task-route", title: "换个标题" }), 400, "invalid_input");
  expectError(await call(owner, "/tasks", { clientId: "m5-task-route", title: task.title, baseVersionId: base.data.id, claim: true }),
    400, "invalid_input");
  const other = await createRoom(app, owner, "别的房间");
  assert.equal((await app.call(other + "/workbench", "POST", {}, owner.cookie)).status, 200);
  const foreign = await app.call(other + "/works", "POST", { clientId: "m5-task-foreign", text: "# 外部作品" }, owner.cookie);
  expectError(await call(owner, "/tasks", { clientId: "m5-task-foreign", title: "跨房间基线", baseVersionId: foreign.data.id }),
    404, "not_found");

  const snapshot = (await call(viewer, "", undefined, "GET")).data;
  const stream = await app.events(`${room}/events?cursor=room&after=${snapshot.roomEventSeq}`, viewer.cookie);
  try {
    const claims = await Promise.all([act(editor, task, "claim"), act(helper, task, "claim")]);
    assert.deepEqual(claims.map(result => result.status).sort(), [200, 409]);
    const won = claims.find(result => result.status === 200).data.task;
    const lost = claims.find(result => result.status === 409);
    expectError(lost, 409, "task_changed");
    assert.deepEqual(lost.data.task, won);
    const claimer = won.assignee.id === editor.data.me.id ? editor : helper;
    const bystander = claimer === editor ? helper : editor;
    assert.equal(won.status, "in_progress");
    expectError(await act(bystander, won, "claim"), 409, "task_taken");
    task = won;
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame);
      const message = frame.data?.message;
      if (frame.event !== "room-event" || message?.event !== "task.changed") continue;
      assert.deepEqual(Object.keys(message.data).sort(), ["taskAction", "taskId", "taskStatus", "title"]);
      assert.equal(message.data.taskId, task.id);
      assert.equal(message.data.taskAction, "claim");
      assert.equal(message.data.taskStatus, "in_progress");
      assert.match(message.text, /领取了任务「补一条夜间路线」/);
      break;
    }

    expectError(await act(viewer, task, "join"), 403, "forbidden");
    expectError(await act(bystander, task, "release"), 403, "forbidden");
    expectError(await act(bystander, task, "feedback"), 403, "forbidden");
    expectError(await act(bystander, task, "complete"), 403, "forbidden");
    task = (await act(bystander, task, "join")).data.task;
    assert.deepEqual(task.participants.map(person => person.id), [bystander.data.me.id]);
    expectError(await act(bystander, task, "join"), 409, "task_state");

    // 人工贡献与 AI 请求并列关联到同一任务，不要求每项贡献都调用模型。
    assert.equal((await call(bystander, "/workbench", {})).status, 200);
    const manual = await call(bystander, "/works", { clientId: "m5-task-manual", text: "# 导览\n\n夜间路线（手写）", baseId: base.data.id });
    assert.equal(manual.status, 201);
    task = (await call(bystander, `/tasks/${task.id}/links`, { kind: "version", id: manual.data.id, expectedRevision: task.revision })).data.task;
    expectError(await call(bystander, `/tasks/${task.id}/links`, { kind: "version", id: foreign.data.id, expectedRevision: task.revision }),
      404, "not_found");
    const privateChat = (await call(claimer, "/workbench", {})).data.chat.id;
    const privateRun = await app.call("/api/agent/runs", "POST", { sessionId: privateChat, clientId: "m5-task-private-run",
      text: "私下试试", skill: "none" }, claimer.cookie);
    assert.equal(privateRun.status, 202);
    const privateCall = await gateway.next();
    expectError(await call(claimer, `/tasks/${task.id}/links`, { kind: "run", id: privateRun.data.runId, expectedRevision: task.revision }),
      404, "not_found");
    const runs = [];
    for (const clientId of ["m5-task-run-one", "m5-task-run-two"]) {
      const started = await app.call("/api/agent/runs", "POST", { sessionId: roomId, clientId, text: "@CoCraft AI 给夜间路线提建议",
        skill: "none" }, claimer.cookie);
      assert.equal(started.status, 202, JSON.stringify(started.data));
      runs.push(started.data.runId);
    }
    for (const runId of runs) {
      task = (await call(claimer, `/tasks/${task.id}/links`, { kind: "run", id: runId, expectedRevision: task.revision })).data.task;
    }
    expectError(await call(claimer, `/tasks/${task.id}/links`, { kind: "run", id: runs[0], expectedRevision: task.revision }),
      409, "task_state");
    assert.deepEqual(task.links.map(item => [item.kind, item.id]),
      [["version", manual.data.id], ["run", runs[0]], ["run", runs[1]]]);
    assert.equal(task.links[0].author, bystander === editor ? "乙" : "丙");
    assert.equal(task.links[0].origin, "manual");
    assert.ok(task.links.slice(1).every(item => item.author === claimer.data.me.name && item.status));
    assert.equal(task.status, "in_progress", "Run 的状态不会改写任务状态");

    expectError(await act(claimer, task, "resume"), 409, "task_state");
    task = (await act(claimer, task, "feedback")).data.task;
    assert.equal(task.status, "needs_feedback");
    task = (await act(claimer, task, "resume")).data.task;
    task = (await act(claimer, task, "release")).data.task;
    assert.equal(task.status, "open");
    assert.equal(task.assignee, null);
    task = (await act(bystander, task, "claim")).data.task;
    assert.equal(task.assignee.id, bystander.data.me.id);
    task = (await act(owner, task, "release")).data.task;
    assert.equal(task.assignee, null, "房主可以收回无人推进的任务");
    expectError(await act(bystander, task, "cancel"), 403, "forbidden");
    task = (await act(owner, task, "complete")).data.task;
    assert.equal(task.status, "done");
    expectError(await act(owner, task, "complete"), 409, "task_state");
    expectError(await act(bystander, task, "leave"), 409, "task_state");
    privateCall.write("私下草稿"); privateCall.done();
    for (let i = 0; i < 2; i++) { const next = await gateway.next(); next.write("建议"); next.done(); }
  } finally { await stream.close(); }

  const started = await call(editor, "/tasks", { clientId: "m5-task-start", title: "顺手做个封面", claim: true });
  assert.equal(started.data.task.status, "in_progress");
  assert.equal(started.data.task.assignee.id, editor.data.me.id);
  const doneTask = task;
  task = (await act(owner, doneTask, "reopen")).data.task;
  assert.equal(task.status, "open");

  await app.stop();
  await app.start();
  const saved = await tasks(viewer);
  assert.deepEqual(saved.map(item => [item.title, item.status]), [["补一条夜间路线", "open"], ["顺手做个封面", "in_progress"]]);
  assert.equal(saved[0].links.length, 3);
  assert.equal(saved[0].revision, task.revision);
  const timeline = app.withDatabase(db => db.prepare(`SELECT json_extract(data,'$.taskAction') AS action FROM messages
    WHERE room_id=? AND event LIKE 'task.%' ORDER BY seq`).all(roomId).map(row => row.action));
  assert.deepEqual(timeline, ["create", "claim", "join", "link", "link", "link",
    "feedback", "resume", "release", "claim", "release", "complete", "start", "reopen"]);
  assert.equal(app.withDatabase(db => db.prepare("PRAGMA user_version").get().user_version), 10);
});

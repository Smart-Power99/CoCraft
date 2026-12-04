import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { createHostedContextBuilder } from "../src/harness/context/hosted-context.mjs";
import { executeSkillLoop } from "../src/harness/models/ai-sdk-adapter.mjs";
import { migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { createCommittedReader } from "../src/harness/events/committed-reader.mjs";
import { createHostedRunAdapter } from "../src/harness/events/legacy-adapters.mjs";
import { transaction } from "../src/hosted/db.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createRooms, roleName } from "../src/hosted/rooms.mjs";
import { loadSkills } from "../src/shared/skills.mjs";
import { bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

test("M1-04～06 两个真实成员的入队/上下文/SDK内部消费闭环，私人材料隔离且移除后拒绝", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("甲成员");
  const path = await createRoom(app, owner, "共享展厅");
  const roomId = path.split("/").at(-1);
  const editor = await register(app, await createInvite(app, path, owner), "乙成员");
  const viewer = await register(app, await createInvite(app, path, owner, "viewer"), "只读成员");
  const outsideRoom = await createRoom(app, owner, "其他房间");
  const outsiderAccount = await register(app, await createInvite(app, outsideRoom, owner), "无权成员");
  const privateChat = (await app.call(path + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const secretPost = await app.call(`/api/rooms/${privateChat}/messages`, "POST", {
    clientId: "private-m1-input", text: "PRIVATE-M1-MARKER", skill: "none",
  }, owner.cookie);
  assert.equal(secretPost.status, 201);
  const privateCall = await upstream.next(); privateCall.write("私人回复"); privateCall.done();
  // The public builder reads the real Hosted schema, not a synthetic list of messages.
  const db = new DatabaseSync(app.database);
  t.after(() => db.close());
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
  migrateHarness(db);
  const messages = createMessages(db);
  const rooms = createRooms(db, messages);
  const catalog = await loadSkills(fileURLToPath(new URL("../../skills/", import.meta.url)));
  const definition = { id: "shared-room", version: 1, kind: "room", systemPrompt: "共同建造，不代替成员采用作品",
    model: { connectionId: "room-agent", modelId: "studio-chat" }, tools: [], skills: ["shape-a-brief"] };
  const builder = createHostedContextBuilder({ messages, roleName,
    readMembers: id => rooms.members(id), readRecentWorks: () => [],
  });
  const managers = new Map();
  for (const actor of [owner, editor, viewer]) {
    const principal = { actorId: actor.data.me.id };
    const permit = scope => {
      let room;
      try { room = rooms.requireMember(scope.sessionId, principal.actorId); }
      catch { throw new HarnessError("forbidden"); }
      if (room.private_chat || room.role === "viewer" || scope.sessionId !== roomId
        || scope.roomId !== roomId || scope.visibility !== "room") throw new HarnessError("forbidden");
    };
    const repos = createSQLiteRepositories(db, { authorize: access => {
      if (access.actorId !== principal.actorId) return false;
      permit(access.scope); return true;
    } });
    managers.set(principal.actorId, { principal, repos, permit, manager: createRunManager({
      runs: repos.runs, authorize: async (_, __, scope) => { permit(scope); }, readDefinition: async () => definition,
    }) });
  }
  const queued = [];
  for (const actor of [owner, editor]) {
    const posted = await app.call(path + "/messages", "POST", {
      clientId: "public-m1-" + actor.data.me.id.slice(0, 8), text: `${actor.data.me.nickname ?? "成员"}的展厅建议`, askAi: false,
    }, actor.cookie);
    assert.equal(posted.status, 201);
    const trigger = messages.get(roomId, posted.data.message.id);
    const member = rooms.requireMember(roomId, actor.data.me.id);
    const service = managers.get(actor.data.me.id);
    const submission = { definition, trigger: { kind: "room-mention", messageId: trigger.id }, input: {
      clientRequestId: "m1-same-request", scope: { sessionId: roomId, roomId, visibility: "room", roomContextRevision: member.seq },
      message: { text: trigger.text },
    } };
    const run = await service.manager.submit(submission, service.principal);
    assert.equal(run.status, "QUEUED");
    assert.deepEqual(run.input.scope, submission.input.scope);
    assert.equal((await service.manager.submit(submission, service.principal)).id, run.id);
    queued.push({ service, run, trigger, submission });
  }
  assert.notEqual(queued[0].run.id, queued[1].run.id);
  const denied = managers.get(viewer.data.me.id);
  await assert.rejects(denied.manager.submit(queued[0].submission, denied.principal));
  expectError(await app.call(`/api/rooms/${privateChat}`, "GET", undefined, editor.cookie), 404, "not_found");
  for (const queuedRun of queued) {
    const { service, trigger } = queuedRun;
    const run = queuedRun.run;
    const placeholder = transaction(db, () => messages.add(roomId, { kind: "ai", authorId: run.actorId, replyTo: trigger.id, status: "streaming", text: "" }));
    // Internal service composition only: the HTTP/SSE route still uses the old chain.
    const execution = createRunExecution({ runs: service.repos.runs, checkpoints: service.repos.checkpoints,
      authorize: async () => { service.permit(run.input.scope); },
      readBudget: async () => ({ modelCalls: 2, outputTokens: 8192 }),
      execute: async function* (current, controls) {
        service.permit(current.input.scope);
        const context = await builder(rooms.requireMember(roomId, current.actorId), trigger,
          { groupAi: true, instructions: current.definition.systemPrompt }, false, controls.signal);
        assert.doesNotMatch(JSON.stringify(context), /PRIVATE-M1-MARKER|私人回复/);
        const request = { runId: current.id, stepId: controls.stepId, model: current.definition.model, messages: [
          { role: "system", parts: [{ type: "text", text: context.request.system }] },
          { role: "user", parts: [{ type: "text", text: context.request.prompt }] },
        ] };
        yield* executeSkillLoop(request, { signal: controls.signal, beforeModel: controls.beforeModel,
          modelTimeoutMs: controls.limits.modelTimeoutMs, maxSteps: controls.limits.maxSteps,
          maxOutputChars: controls.limits.maxOutputChars, connection: {
            baseURL: upstream.env.COCRAFT_DEFAULT_GATEWAY_URL + "/v1", apiKey: upstream.env.COCRAFT_DEFAULT_GATEWAY_KEY, api: "openai-compatible",
          } }, { skills: new Map([...catalog].filter(([name]) => current.definition.skills.includes(name))),
            agentToolIds: new Set(), toolPermissions: new Set(),
            beforeTool: controls.beforeTool,
            authorize: async () => { service.permit(current.input.scope); } });
      },
    });
    const completed = bounded(execution.executeRun({ runId: run.id }, service.principal), "内部模型消费未完成");
    const call = await upstream.next();
    assert.doesNotMatch(JSON.stringify(call.body), /PRIVATE-M1-MARKER|私人回复/);
    call.write(`候选-${run.actorId}`); call.done();
    const final = await completed;
    assert.equal(final.status, "COMPLETED");
    assert.equal((await service.repos.checkpoints.get({ runId: run.id })).messages[0].text, `候选-${run.actorId}`);
    const reader = createCommittedReader({ ...service.repos, authorize: async principal => {
      rooms.requireMember(roomId, principal.actorId);
    } });
    let businessWrites = 0;
    const projectMessage = async ({ projection }) => {
      const current = messages.get(roomId, placeholder.id);
      if (current.status !== "streaming") return current;
      businessWrites++;
      return transaction(db, () => messages.finish(roomId, placeholder.id, { status: "done",
        text: projection.messages[0].body.text, reasoning: projection.messages[0].reasoningSummary }));
    };
    for (const actor of [owner, editor, viewer]) {
      const adapter = createHostedRunAdapter({ reader, runId: run.id, messageId: placeholder.id, projectMessage });
      const projected = await adapter.read({ actorId: actor.data.me.id });
      assert.equal(projected.frames[0].data.id, placeholder.id);
      assert.equal(projected.frames[0].id, messages.get(roomId, placeholder.id).rev);
      assert.equal(projected.frames[0].data.text, `候选-${run.actorId}`);
      assert.doesNotMatch(JSON.stringify(projected.frames), /PRIVATE-M1-MARKER|PRIVATE-ARG|apiKey/);
    }
    assert.equal(businessWrites, 1, "重连和其他成员读取不得重复业务终态写入");
    const outsider = createHostedRunAdapter({ reader, runId: run.id, messageId: placeholder.id, projectMessage });
    await assert.rejects(outsider.read({ actorId: outsiderAccount.data.me.id }));
    expectError(await app.call(path, "GET", undefined, outsiderAccount.cookie), 403, "not_member");
    const replay = await app.events(`${path}/events?after=${placeholder.rev}`, editor.cookie);
    let delivered;
    await bounded((async () => {
      while (!delivered) {
        const frame = await replay.next();
        if (frame.event === "message" && frame.data.id === placeholder.id) delivered = frame;
      }
    })(), "旧Room SSE未回放投影消息");
    assert.equal(Number(delivered.id), messages.get(roomId, placeholder.id).rev);
    assert.equal(delivered.data.text, `候选-${run.actorId}`);
    await replay.close();
    assert.equal((await service.manager.submit(queuedRun.submission, service.principal)).status, "COMPLETED");
  }
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 2);
  assert.equal(db.prepare("SELECT count(*) AS n FROM room_confirmations").get().n, 0);
  assert.equal((await app.call(`${path}/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie)).status, 204);
  const removed = managers.get(editor.data.me.id);
  await assert.rejects(removed.manager.submit(queued[1].submission, removed.principal));
  assert.equal(db.prepare("SELECT count(*) AS n FROM agent_runs").get().n, 2);
});

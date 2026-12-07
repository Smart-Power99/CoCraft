import assert from "node:assert/strict";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { adopt, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { builtInAgent, defineAgent } from "../src/harness/core/agent-registry.mjs";
import { routeModel } from "../src/harness/models/registry.mjs";

const root = "/api/agent/runs";
const recoveryEntry = fileURLToPath(new URL("./m2-recovery-entry.mjs", import.meta.url));
const post = (app, path, owner, clientId, text) => app.call(path, "POST", { clientId, text }, owner.cookie);
async function awaitCrash(app) {
  for (let i = 0; i < 150; i++) {
    try {
      const runId = await readFile(join(dirname(app.database), "m2-test-commit-kill"), "utf8");
      await app.stop("SIGKILL");
      return runId;
    } catch (error) { if (error.code !== "ENOENT") throw error; }
    await delay(20);
  }
  assert.fail("未到达故障注入检查点");
}
async function finish(app, owner, runId, request) {
  const stream = await app.events(root + "/" + runId + "/events", owner.cookie);
  try {
    request.write("按确认条件交付。"); request.done();
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame);
      if (frame.data?.type === "run.failed") assert.fail(JSON.stringify(frame));
      if (frame.data?.type === "run.completed") return;
    }
  } finally { await stream.close(); }
}

test("M4-01～04 公共上下文只读授权来源，强杀后复用固定 Room 水位、采用版和任务", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0",
    COCRAFT_TEST_RECOVERY_POINT: "after-tools" }, recoveryEntry);
  await app.start();
  const owner = await app.setup("USER_NAME_INJECTION");
  const room = await createRoom(app, owner, "ROOM_NAME_INJECTION");
  const workspace = await app.call(room + "/workbench", "POST", {}, owner.cookie);
  const privateRoom = await createRoom(app, owner, "不同房间");
  assert.equal((await app.call(privateRoom + "/workbench", "POST", {}, owner.cookie)).status, 200);
  const privatePost = await post(app, `/api/rooms/${workspace.data.chat.id}/messages`, owner, "m4-private-01", "PRIVATE_DRAFT");
  assert.equal(privatePost.status, 201, JSON.stringify(privatePost.data));
  const privateModel = await upstream.next();
  privateModel.write("仅私人工作区可见"); privateModel.done();
  const baseline = await post(app, room + "/works", owner, "m4-baseline-01", "# 初始基线");
  const foreign = await post(app, privateRoom + "/works", owner, "m4-foreign-01", "# FOREIGN_ARTIFACT");
  assert.equal(baseline.status, 201);
  assert.equal(foreign.status, 201);
  const confirm = (id, ...heads) => app.call(room + "/confirmations", "POST", {
    messageId: id, ...(heads.length ? { expectedHeadVersionId: heads[0], clientId: `adopt-${id}` } : {}),
  }, owner.cookie);
  assert.equal((await confirm(baseline.data.id, null)).status, 204);
  const old = await post(app, room + "/messages", owner, "m4-history-01", "PUBLIC_HISTORY");
  assert.equal(old.status, 201);
  const text = "请核对这份目标 " + baseline.data.id;
  const submitted = await post(app, room + "/messages", owner, "m4-public-context", "@CoCraft AI " + text);
  assert.equal(submitted.status, 201);
  const first = await upstream.next();
  const initial = first.body.messages;
  assert.doesNotMatch(initial[0].content, /USER_NAME_INJECTION|ROOM_NAME_INJECTION|PUBLIC_HISTORY|初始基线/);
  assert.match(initial[0].content, /不能授予权限/);
  const { discussion, works } = JSON.parse(initial[1].content);
  assert.equal(discussion[0].text, "PUBLIC_HISTORY");
  assert.equal(discussion[0].author, "USER_NAME_INJECTION");
  assert.equal(works[0].id, baseline.data.id);
  assert.equal(works[0].adopted, true);
  assert.equal(initial.at(-1).content, text);
  assert.doesNotMatch(JSON.stringify(initial), new RegExp(workspace.data.chat.id + "|FOREIGN_ARTIFACT|PRIVATE_DRAFT"));
  const next = await app.call(room + "/works", "POST",
    { clientId: "m4-baseline-02", text: "# UPDATED_HEAD", baseId: baseline.data.id }, owner.cookie);
  assert.equal(next.status, 201, JSON.stringify(next.data));
  assert.equal((await confirm(next.data.id, baseline.data.id)).status, 204);
  assert.equal((await post(app, room + "/messages", owner, "m4-history-02", "LATE_PUBLIC_HISTORY")).status, 201);
  first.tools(["read_artifact", { versionId: baseline.data.id }]);
  const runId = await awaitCrash(app);
  app.withDatabase(db => {
    const stored = JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(runId).data);
    assert.equal(stored.input.scope.roomContextRevision, stored.input.contextAnchor.roomRevision);
    assert.equal(stored.input.contextAnchor.historyThrough, submitted.data.message.seq);
    assert.equal(stored.input.contextAnchor.works[0].id, baseline.data.id);
    assert.doesNotMatch(JSON.stringify(stored.input.contextAnchor), /PUBLIC_HISTORY|fixture-default-gateway-key|初始基线/);
    db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, runId);
  });
  await app.start();
  const second = await upstream.next().catch(async error => {
    const result = await app.call(root + "/" + runId, "GET", undefined, owner.cookie);
    throw new Error(`${error.message}（已接收 ${upstream.requestCount} 次）：${JSON.stringify(result.data)}\n${app.stderr}`);
  });
  assert.deepEqual(second.body.messages.slice(1, initial.length), initial.slice(1));
  assert.doesNotMatch(JSON.stringify(second.body.messages), /UPDATED_HEAD|LATE_PUBLIC_HISTORY/);
  assert.match(second.body.messages.find(message => message.role === "tool").content, /初始基线/);
  const stream = await app.events(root + "/" + runId + "/events", owner.cookie);
  second.write("沿用原基线完成。"); second.done();
  for (;;) {
    const frame = await stream.next();
    assert.ok(frame);
    if (frame.data?.type === "run.failed") assert.fail(JSON.stringify(frame));
    if (frame.data?.type === "run.completed") break;
  }
  await stream.close();
  assert.equal(upstream.requestCount, 3);
  expectError(await app.call(root, "POST", {
    sessionId: room.split("/").at(-1), clientId: "m4-client-anchor", text: "@CoCraft AI 测试", contextAnchor: { work: foreign.data.id },
  }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(root, "POST", {
    sessionId: workspace.data.chat.id, clientId: "m4-cross-room-base", text: "查看别的房间", baseVersionId: foreign.data.id,
  }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(root, "POST", {
    sessionId: workspace.data.chat.id, clientId: "m4-forged-schedule", text: "定时调用", trigger: { kind: "schedule" },
  }, owner.cookie), 400, "invalid_input");
  assert.equal(upstream.requestCount, 3);
});

test("G4-C1 新成员可按权限核对 Room 事实，私人工作区保持原目标和作品基线并报告过期", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  assert.equal((await app.call(room + "/workbench", "POST", {}, owner.cookie)).status, 200);
  const goal = (await post(app, room + "/messages", owner, "m4-room-goal", "共享目标：保留城市展厅入口")).data.message;
  const confirm = (id, ...heads) => app.call(room + "/confirmations", "POST", {
    messageId: id, ...(heads.length ? { expectedHeadVersionId: heads[0], clientId: `adopt-${id}` } : {}),
  }, owner.cookie);
  assert.equal((await confirm(goal.id)).status, 204);
  const firstWork = (await post(app, room + "/works", owner, "m4-room-adopted", "# 原版展厅")).data;
  assert.equal((await confirm(firstWork.id, null)).status, 204);
  const pending = await app.call(room + "/works", "POST", { clientId: "m4-room-pending", text: "# 有待审阅的改版", baseId: firstWork.id }, owner.cookie);
  assert.equal(pending.status, 201);
  const operation = await post(app, room + "/operations", owner, "m4-pending-task", "正在整理导览任务");
  assert.equal(operation.status, 202);
  const pendingModel = await upstream.next();

  const newMember = await register(app, await createInvite(app, room, owner), "新成员");
  const progress = await app.call(room + "/progress", "GET", undefined, newMember.cookie);
  assert.equal(progress.status, 200);
  assert.deepEqual(progress.data.goals, [{ id: goal.id, text: goal.text }]);
  assert.deepEqual(progress.data.adopted.map(work => work.versionId), [firstWork.id]);
  assert.deepEqual(progress.data.pendingCandidates.map(work => work.id), [pending.data.id]);
  assert.deepEqual(progress.data.tasks.map(item => [item.status, item.text]), [["pending", "正在整理导览任务"]]);
  const workspace = (await app.call(room + "/workbench", "POST", {}, newMember.cookie)).data.chat.id;
  const started = await app.call(root, "POST", { sessionId: workspace, clientId: "m4-workspace-base", text: "保持入口，起草布局",
    baseVersionId: firstWork.id, skill: "none" }, newMember.cookie);
  assert.equal(started.status, 202, JSON.stringify(started.data));
  const first = await upstream.next();
  const shared = JSON.parse(first.body.messages[1].content);
  assert.equal(shared.base.versionId, firstWork.id);
  assert.deepEqual(shared.room.goals, [{ id: goal.id, text: goal.text }]);
  assert.deepEqual(shared.room.tasks, progress.data.tasks);
  assert.ok(!JSON.stringify(progress.data).includes(workspace));
  expectError(await app.call(root + "/" + started.data.runId + "/context", "GET", undefined, owner.cookie), 404, "not_found");

  const newGoal = (await post(app, room + "/messages", owner, "m4-goal-change", "UPDATED_SHARED_GOAL")).data.message;
  assert.equal((await confirm(newGoal.id)).status, 204);
  assert.equal((await confirm(pending.data.id, firstWork.id)).status, 204);
  pendingModel.write("# 导览任务已完成"); pendingModel.done();
  const active = await app.call(root + "/" + started.data.runId, "GET", undefined, newMember.cookie);
  assert.deepEqual(active.data.run.contextNotice, { goalChanged: true, versionChanged: true });
  first.tools(["read_artifact", { versionId: firstWork.id }]);
  const second = await upstream.next();
  assert.deepEqual(JSON.parse(second.body.messages[1].content), shared);
  assert.doesNotMatch(JSON.stringify(second.body.messages), /UPDATED_SHARED_GOAL|有待审阅的改版/);
  await finish(app, newMember, started.data.runId, second);
  const audit = await app.call(root + "/" + started.data.runId + "/context", "GET", undefined, newMember.cookie);
  assert.equal(audit.data.baseVersionId, firstWork.id);
  assert.equal(audit.data.steps.length, 2);
  assert.doesNotMatch(JSON.stringify(audit.data), /fixture-default-gateway-key|城市展厅入口/);
  const draftId = started.data.aiMessageId;
  for (let i = 0; i < 40; i++) {
    const draft = await app.call(`/api/rooms/${workspace}/messages/${draftId}`, "GET", undefined, newMember.cookie);
    if (draft.data.message?.status === "done") break;
    await delay(20);
  }
  expectError(await app.call(room + "/works", "POST", {
    clientId: "m4-rebase-rejected", draftId, baseId: pending.data.id,
  }, newMember.cookie), 409, "stale_base");
  const published = await app.call(room + "/works", "POST", { clientId: "m4-publish-pinned", draftId }, newMember.cookie);
  assert.equal(published.status, 201, JSON.stringify(published.data));
  const candidate = await app.call(room + "/works/" + published.data.id, "GET", undefined, newMember.cookie);
  assert.equal(candidate.data.baseId, firstWork.id);
  assert.equal(candidate.data.staleBase, true);
});

test("M4-11～17 模拟文本和工具能力、选定模型校验、供应商报告费用", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t, { cost: "0.003" });
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_DEFAULT_TOOLS: "0",
    COCRAFT_DEFAULT_CONTEXT_WINDOW: "12000",
    COCRAFT_DEFAULT_ALTERNATE_MODELS: JSON.stringify([{ chatModel: "tool-capable", tools: true }]) });
  await app.start();
  const user = await app.setup();
  const sessionId = (await app.call("/api/me/chats", "POST", {}, user.cookie)).data.chat.id;
  const input = { sessionId, clientId: "m4-model-profile", text: "你好", skill: "none" };
  expectError(await app.call(root, "POST", { ...input, modelId: "studio-chat", requireTools: true }, user.cookie), 422, "model_incompatible");
  expectError(await app.call(root, "POST", { ...input, modelId: "unknown-model" }, user.cookie), 422, "model_incompatible");
  assert.equal(upstream.requestCount, 0);
  const sent = await app.call(root, "POST", { ...input, modelId: "studio-chat" }, user.cookie);
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  const model = await upstream.next();
  assert.equal(model.body.model, "studio-chat");
  assert.ok(!model.body.tools?.length);
  await finish(app, user, sent.data.runId, model);
  const stored = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(sent.data.runId).data));
  assert.deepEqual(stored.definition.model.profile.capabilities, ["text"]);
  assert.equal(stored.definition.model.profile.contextWindow, 12000);
  assert.deepEqual(stored.usage, { estimated: false, cost: 0.003, currency: "USD" });
  assert.doesNotMatch(JSON.stringify(stored), /fixture-default-gateway-key|http:\/\//);
  const image = defineAgent("image", {
    instructions: "", model: { connectionId: "local-gateway", modelId: "configured-image" }, tools: [], skills: [],
  });
  assert.equal(image.kind, "image");
  assert.equal(image.model.profile.protocol, "openai-images");
  assert.deepEqual(["chat", "room", "workspace", "image"].map(kind => builtInAgent(kind).id),
    ["hosted-personal", "hosted-room", "hosted-workspace", "local-image"]);
  const candidates = [{ id: stored.definition.model.modelId, profile: stored.definition.model.profile },
    { id: image.model.modelId, profile: image.model.profile }];
  assert.equal(routeModel(candidates, { required: ["editImage"] }).id, image.model.modelId);
  assert.throws(() => routeModel(candidates, { selected: stored.definition.model.modelId, required: ["editImage"] }),
    { code: "model_incompatible" });
  const alternate = await app.call(root, "POST", { ...input, clientId: "m4-tool-alternate", requireTools: true }, user.cookie);
  assert.equal(alternate.status, 202, JSON.stringify(alternate.data));
  const next = await upstream.next();
  assert.equal(next.body.model, "tool-capable");
  assert.ok(next.body.tools.some(tool => tool.function.name === "request_input"));
  const stream = await app.events(root + "/" + alternate.data.runId + "/events", user.cookie);
  next.reject(429);
  try {
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame);
      if (frame.data?.type === "run.failed") {
        assert.equal(frame.data.payload.error.code, "model_rate_limited");
        break;
      }
    }
  } finally { await stream.close(); }
  assert.equal(upstream.requestCount, 2);
});

test("G4-4 私人 Agent 指令和预算变更后，故障恢复继续使用原设置与 Skill 版本", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_TEST_RECOVERY_POINT: "after-model" }, recoveryEntry);
  const dir = join(app.skillsDir, "planning");
  await mkdir(dir);
  await writeFile(join(dir, "SKILL.md"), "---\nname: planning\ndescription: 规划\n---\n固定技能参考。");
  await app.start();
  const user = await app.setup();
  const agent = "/api/me/agents/chat";
  const config = await app.call(agent, "PUT", { expectedRevision: null, instructions: "ORIGINAL_AGENT", maxOutputTokens: 512 }, user.cookie);
  assert.equal(config.status, 200);
  const sessionId = (await app.call("/api/me/chats", "POST", {}, user.cookie)).data.chat.id;
  const sent = await app.call(root, "POST", { sessionId, clientId: "m4-pinned-agent", text: "规划展厅", skill: "auto" }, user.cookie);
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  const first = await upstream.next();
  assert.match(first.system, /ORIGINAL_AGENT/);
  first.tools(["load_skill", { slug: "planning" }]);
  assert.equal(await awaitCrash(app), sent.data.runId);
  await app.start();
  const changed = await app.call(agent, "PUT", { expectedRevision: config.data.revision, instructions: "CHANGED_AGENT", maxOutputTokens: 128,
    permissions: [] }, user.cookie);
  assert.equal(changed.status, 200, JSON.stringify(changed.data));
  app.withDatabase(db => db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, sent.data.runId));
  const second = await upstream.next();
  assert.match(second.system, /ORIGINAL_AGENT/);
  assert.doesNotMatch(second.system, /CHANGED_AGENT/);
  assert.match(JSON.stringify(second.body.messages), /固定技能参考/);
  assert.equal(second.body.max_tokens, 512);
  await finish(app, user, sent.data.runId, second);
  const audit = (await app.call(root + "/" + sent.data.runId + "/context", "GET", undefined, user.cookie)).data;
  assert.equal(audit.configRevision, config.data.revision);
  assert.match(audit.skillRevisions.planning, /^[a-f0-9]{64}$/);
  assert.doesNotMatch(JSON.stringify(audit), /fixture-default-gateway-key|ORIGINAL_AGENT/);
});

test("M4-06/20 Hook 生命周期经过正常入口，重校验参数，长结果随工具完成原子保存为密文", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const entry = fileURLToPath(new URL("./m4-hook-entry.mjs", import.meta.url));
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" }, entry);
  await app.start();
  const user = await app.setup();
  const sessionId = (await app.call("/api/me/chats", "POST", {}, user.cookie)).data.chat.id;
  const send = clientId => app.call(root, "POST", { sessionId, clientId, text: "读取资料", skill: "none" }, user.cookie);
  const sent = await send("m4-hooks-valid");
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  const first = await upstream.next();
  assert.equal(first.body.max_tokens, 600);
  first.tools(["read_context_fixture", { job: "replace" }]);
  const second = await upstream.next();
  const tool = second.body.messages.find(message => message.role === "tool");
  const summary = JSON.parse(tool.content);
  assert.equal(summary.truncated, true);
  assert.doesNotMatch(tool.content, /RESULT_END/);
  assert.equal(second.body.max_tokens, 600);
  await finish(app, user, sent.data.runId, second);
  const saved = app.withDatabase(db => db.prepare(`SELECT p.ciphertext,t.status,t.data FROM agent_tool_payloads p
    JOIN agent_tool_calls t ON t.id=p.tool_call_id WHERE t.run_id=? AND t.id=?`).get(sent.data.runId, summary.resultRef));
  assert.equal(saved.status, "COMPLETED");
  assert.equal(JSON.parse(saved.data).arguments.job, "actual");
  assert.match(saved.ciphertext, /^v1\./);
  assert.doesNotMatch(JSON.stringify(saved), /RESULT_END|HOOK_LONG_RESULT/);
  const rows = (await readFile(join(dirname(app.database), "m4-hooks.jsonl"), "utf8")).trim().split("\n").map(JSON.parse);
  assert.deepEqual(rows.map(row => row.phase), [
    "beforeRun", "beforeModelCall", "afterModelCall", "beforeToolCall", "tool", "afterToolCall", "beforeModelCall", "afterModelCall", "afterRun",
  ]);
  assert.doesNotMatch(JSON.stringify(rows), /fixture-default-gateway-key|HOOK_LONG_RESULT/);

  const rejected = await send("m4-hooks-invalid");
  assert.equal(rejected.status, 202);
  const third = await upstream.next();
  const stream = await app.events(root + "/" + rejected.data.runId + "/events", user.cookie);
  third.tools(["read_context_fixture", { job: "invalid" }]);
  for (;;) {
    const frame = await stream.next();
    assert.ok(frame);
    if (frame.data?.type === "run.failed") break;
  }
  await stream.close();
  assert.equal(upstream.requestCount, 3);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM agent_tool_calls WHERE run_id=?").get(rejected.data.runId).n), 0);
});

test("G4-1 超长历史压缩保留较早的明确约束、当前任务与工具配对，快照只有引用", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const sessionId = room.split("/").at(-1);
  assert.equal((await app.call(room + "/workbench", "POST", {}, owner.cookie)).status, 200);
  const work = await post(app, room + "/works", owner, "m4-long-artifact", "# 测试作品\n" + "完整作品资料".repeat(2000) + "\nORIGINAL_END");
  assert.equal(work.status, 201, JSON.stringify(work.data));
  const actorId = owner.data.me.id;
  const historyIds = app.withDatabase(db => {
    const messages = createMessages(db);
    const entries = ["必须保留北门，禁止缩窄消防疏散口。", ...Array.from({ length: 170 }, (_, index) => `背景${index}` + "普通讨论文字".repeat(300))];
    return entries.map(text => messages.add(sessionId, { kind: "user", authorId: actorId, text }).id);
  });
  const task = "请核对展厅固定版并交付意见";
  const sent = await app.call(root, "POST", { sessionId, clientId: "m4-compact-history", text: "@CoCraft AI " + task }, owner.cookie);
  assert.equal(sent.status, 202, JSON.stringify(sent.data));
  const first = await upstream.next();
  const part = JSON.parse(first.body.messages[1].content);
  assert.ok(part.discussion.length < 36);
  assert.ok(part.olderDiscussionExcerpts.some(item => item.id === historyIds[0] && item.quote.includes("禁止缩窄")));
  assert.equal(first.body.messages.at(-1).content, task);
  first.tools(["read_artifact", { versionId: work.data.id }]);
  const second = await upstream.next();
  const call = second.body.messages.find(message => message.role === "assistant" && message.tool_calls);
  const result = second.body.messages.find(message => message.role === "tool");
  assert.equal(result.tool_call_id, call.tool_calls[0].id);
  const compacted = JSON.parse(result.content);
  assert.equal(compacted.truncated, true);
  assert.match(compacted.excerpt, /完整作品资料/);
  assert.doesNotMatch(result.content, /ORIGINAL_END/);
  await finish(app, owner, sent.data.runId, second);
  const stored = app.withDatabase(db => JSON.parse(db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? ORDER BY version DESC LIMIT 1")
    .get(sent.data.runId).data).execution.loop);
  assert.equal(compacted.resultRef, stored.tools[0].id);
  assert.equal(stored.context.length, 2);
  for (const snapshot of stored.context) {
    assert.ok(snapshot.inputTokens + snapshot.outputTokens <= snapshot.window);
    assert.equal(snapshot.warning, true);
    assert.ok(snapshot.compaction.sources.includes(historyIds[0]));
  }
  assert.doesNotMatch(JSON.stringify(stored.context), /禁止缩窄|完整作品资料|fixture-default-gateway-key/);
  assert.match((await app.call(room + "/works/" + work.data.id, "GET", undefined, owner.cookie)).data.text, /ORIGINAL_END/);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS n FROM messages WHERE id=?").get(historyIds[0]).n), 1);
});

test("M4-09/10 FTS 查授权会话和作品，私人记忆默认关闭、清空后退出上下文", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "其他成员");
  const sessionId = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const session = "/api/rooms/" + sessionId;
  const memory = session + "/context/memory";
  const fetchMemory = () => app.call(memory, "GET", undefined, owner.cookie);
  assert.deepEqual((await fetchMemory()).data, { enabled: false, text: "", revision: null });
  expectError(await app.call(memory, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(room + "/context/memory", "GET", undefined, owner.cookie), 404, "not_found");
  const saved = await app.call(memory, "PUT", { enabled: true, text: "长期任务提示", expectedRevision: null }, owner.cookie);
  assert.equal(saved.status, 200);
  const run = async (clientId, text, shouldRemember) => {
    const sent = await app.call(root, "POST", { sessionId, clientId, text, skill: "none" }, owner.cookie);
    assert.equal(sent.status, 202, JSON.stringify(sent.data));
    const call = await upstream.next();
    const found = call.body.messages.some(message => message.role === "user" && message.content.includes("长期任务提示"));
    assert.equal(found, shouldRemember);
    await finish(app, owner, sent.data.runId, call);
  };
  await run("m4-memory-on", "私有北门方案", true);
  const search = uri => uri + "/context/search?q=" + encodeURIComponent("北门方案");
  assert.equal((await app.call(search(session), "GET", undefined, owner.cookie)).data.matches.length, 1);
  assert.equal((await app.call(session + "/context/search?q=" + encodeURIComponent("北门"), "GET", undefined, owner.cookie)).data.matches.length, 1);
  expectError(await app.call(search(session), "GET", undefined, editor.cookie), 404, "not_found");
  assert.deepEqual((await app.call(search(room), "GET", undefined, editor.cookie)).data.matches, []);
  const work = await post(app, room + "/works", owner, "m4-indexed-work", "# 公开北门方案\n作品正文");
  assert.equal(work.status, 201);
  const found = await app.call(search(room) + "&kind=works", "GET", undefined, editor.cookie);
  assert.deepEqual(found.data.matches.map(match => match.id), [work.data.id]);
  assert.equal((await app.call(memory, "DELETE", {}, owner.cookie)).status, 204);
  assert.deepEqual((await fetchMemory()).data, { enabled: false, text: "", revision: null });
  await run("m4-memory-clear", "继续公开指导的私人创作", false);
});

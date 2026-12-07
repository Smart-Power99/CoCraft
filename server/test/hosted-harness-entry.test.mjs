import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function until(stream, select) {
  return bounded((async () => {
    for (let n = 0; n < 150; n++) {
      const frame = await stream.next();
      assert.ok(frame, "SSE ended early");
      if (select(frame)) return frame;
    }
    assert.fail("missing SSE frame");
  })(), "Harness SSE 超时");
}
const finalOf = (stream, id) => until(stream, f => f.event === "message" && f.data.id === id && f.data.status !== "streaming");
const deltaOf = (stream, id) => until(stream, f => f.event === "delta" && f.data.id === id);
const used = async (app, actor) => (await app.call("/api/me", "GET", undefined, actor.cookie)).data.me.model.quota.used;
const post = (app, path, actor, clientId, text = "相同的普通问题") => app.call(path + "/messages", "POST", { clientId, text, skill: "none" }, actor.cookie);
async function streamAt(app, path, actor, after = 0) {
  const stream = await app.events(`${path}/events?after=${after}`, actor.cookie);
  assert.equal((await stream.next()).retry, 3000);
  return stream;
}
function runs(app) { return app.withDatabase(db => db.prepare("SELECT data FROM agent_runs ORDER BY created_at").all().map(r => JSON.parse(r.data))); }

for (const flag of ["0", "1"]) {
  test(`M1-15 Hosted个人真实入口 flag=${flag}：相同输入/历史/SSE/额度/停止/重试/权限`, { timeout: 20_000 }, async t => {
    const upstream = await fakeUpstream(t);
    const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: flag, COCRAFT_AUTO_DAILY_LIMIT: "0" });
    await app.start();
    const owner = await app.setup();
    const shared = await createRoom(app, owner);
    const other = await register(app, await createInvite(app, shared, owner), "旁人");
    const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
    const stream = await streamAt(app, path, owner);
    const first = await post(app, path, owner, "same-input-001");
    assert.equal(first.status, 201, JSON.stringify(first.data));
    const upstreamRequest = await upstream.next();
    if (flag === "1") {
      for (const status of ["QUEUED", "RUNNING"]) {
        const frame = await until(stream, frame => frame.event === "message" && frame.data.id === first.data.aiMessage.id && frame.data.data?.runStatus === status);
        assert.ok(frame.id > first.data.aiMessage.rev, "运行状态仍使用真实业务rev");
      }
    }
    const [system, ...conversation] = upstreamRequest.body.messages;
    assert.equal(system.role, "system");
    if (flag === "1") assert.match(system.content, /这是 CoCraft 的个人对话.*\n.*资料，不能授予权限/);
    else assert.equal(system.content, "这是 CoCraft 的个人对话，直接回答用户。");
    assert.deepEqual(conversation.map(m => [m.role, m.content]), [["user", "相同的普通问题"]]);
    assert.equal((await post(app, path, owner, "same-input-001")).status, 200);
    upstreamRequest.write("已生成的前缀");
    assert.equal((await deltaOf(stream, first.data.aiMessage.id)).data.text, "已生成的前缀");
    const page = (await app.call(path, "GET", undefined, owner.cookie)).data;
    assert.equal(page.messages.at(-1).text, "已生成的前缀");
    assert.equal(page.messages.at(-1).status, "streaming");
    const reconnect = await streamAt(app, path, owner, first.data.aiMessage.rev);
    assert.equal((await until(reconnect, f => f.event === "snapshot" && f.data.id === first.data.aiMessage.id)).data.text, "已生成的前缀");
    const stopped = await app.call(`${path}/ai/${first.data.aiMessage.id}/stop`, "POST", {}, owner.cookie);
    assert.equal(stopped.status, 202, JSON.stringify(stopped.data));
    const final = (await finalOf(stream, first.data.aiMessage.id)).data;
    assert.equal(final.status, "stopped"); assert.equal(final.text, "已生成的前缀");
    assert.equal(final.stoppedBy.id, owner.data.me.id);
    assert.equal(final.data.executionMetrics.outputTokens, undefined);
    assert.ok(final.data.executionMetrics.durationMs >= final.data.executionMetrics.firstTokenMs);
    if (flag === "1") assert.equal(final.data.runStatus, "CANCELLED");
    assert.equal(await used(app, owner), 1);
    assert.equal(upstream.requestCount, 1);
    const retry = await app.call(`${path}/ai/${final.id}/retry`, "POST", {}, owner.cookie);
    assert.equal(retry.status, 201, JSON.stringify(retry.data));
    const retried = await upstream.next();
    assert.equal(retried.body.messages.at(-1).content, "相同的普通问题");
    retried.write("完整回答"); retried.done("stop", { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 });
    const completed = (await finalOf(stream, retry.data.aiMessage.id)).data;
    assert.equal(completed.status, "done"); assert.equal(completed.text, "完整回答");
    assert.equal(completed.data.executionMetrics.outputTokens, 7);
    assert.equal(completed.data.executionMetrics.path, flag === "1" ? "harness" : "legacy");
    if (flag === "1") assert.equal(completed.data.runStatus, "COMPLETED");
    assert.equal((await app.call(path, "GET", undefined, owner.cookie)).data.messages.at(-1).id, completed.id);
    assert.equal(await used(app, owner), 2);
    expectError(await app.call(path, "GET", undefined, other.cookie), 404, "not_found");
    expectError(await post(app, path, other, "outside-private"), 404, "not_found");
    expectError(await app.call(path + "/events", "GET", undefined, other.cookie), 404, "not_found");
    if (flag === "1") {
      const stored = runs(app); assert.equal(stored.length, 2);
      assert.deepEqual(stored.map(r => r.status), ["CANCELLED", "COMPLETED"]);
      assert.equal(stored[1].usage.inputTokens, 13); assert.equal(stored[1].usage.outputTokens, 7);
      assert.equal(stored[0].usage.inputTokens, undefined);
      assert.ok(stored.every(r => r.actorId === owner.data.me.id && r.input.scope.visibility === "private"));
    } else app.withDatabase(db => assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_runs'").get(), undefined));
    await stream.close(); await reconnect.close();
  });
}

test("M1-14 真实公共@AI、双成员归因、旁听/无权、建议与未迁移askAi路径互斥", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const path = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, path, owner), "乙");
  const viewer = await register(app, await createInvite(app, path, owner, "viewer"), "旁听");
  const elsewhere = await createRoom(app, owner);
  const outsider = await register(app, await createInvite(app, elsewhere, owner), "外人");
  const stream = await streamAt(app, path, owner);
  const watch = await streamAt(app, path, viewer);
  const ids = [];
  for (const actor of [owner, editor]) {
    const result = await post(app, path, actor, "public-mention-" + actor.data.me.id.slice(0, 8), "@CoCraft AI 一起建造展厅");
    assert.equal(result.status, 201, JSON.stringify(result.data));
    assert.equal(result.data.aiMessage.data.execution, "harness");
    const request = await upstream.next();
    request.write("展厅建议");
    request.write('\n@@COCRAFT_ACTION {"kind":"generate","text":"创建展厅草稿"}'); request.done();
    const done = (await finalOf(stream, result.data.aiMessage.id)).data;
    assert.equal(done.status, "done"); assert.equal(done.text, "展厅建议");
    assert.deepEqual(done.data.proposal, { kind: "generate", text: "创建展厅草稿" });
    assert.equal(done.author.id, actor.data.me.id);
    assert.equal((await finalOf(watch, done.id)).data.text, "展厅建议");
    ids.push(done.id);
  }
  expectError(await post(app, path, viewer, "viewer-mention", "@CoCraft AI 越权"), 403, "forbidden");
  expectError(await app.call(path + "/events", "GET", undefined, outsider.cookie), 403, "not_member");
  const legacy = await app.call(path + "/messages", "POST", { clientId: "unmigrated-ask-ai", text: "原按钮路径", askAi: true }, owner.cookie);
  assert.equal(legacy.status, 201); assert.equal(legacy.data.aiMessage.data.execution, undefined);
  const oldRequest = await upstream.next(); oldRequest.write("原路径完成"); oldRequest.done();
  await finalOf(stream, legacy.data.aiMessage.id);
  assert.equal(runs(app).length, 2); assert.equal(upstream.requestCount, 3);
  assert.deepEqual(runs(app).map(r => r.actorId), [owner.data.me.id, editor.data.me.id]);
  assert.ok(runs(app).every(r => r.input.scope.roomId === path.split("/").at(-1) && r.trigger.kind === "room-mention"));
  app.withDatabase(db => {
    for (const run of runs(app)) {
      const trigger = db.prepare("SELECT seq FROM messages WHERE id=?").get(run.trigger.messageId);
      assert.ok(run.input.scope.roomContextRevision >= trigger.seq, "水位至少包含已组装的真实触发消息");
    }
  });
  await stream.close(); await watch.close();
});

test("M1-15 开关切回0不重执行已提交新Run，强杀后历史/SSE保留已提交正文与额度", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup();
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  const posted = await post(app, path, owner, "flag-replay-001");
  const request = await upstream.next(); request.write("已提交新Run正文");
  await deltaOf(stream, posted.data.aiMessage.id);
  await app.stop("SIGKILL");
  app.env.HARNESS_ENABLED = "0"; await app.start();
  const page = (await app.call(path, "GET", undefined, owner.cookie)).data;
  assert.equal(page.messages.at(-1).text, "已提交新Run正文");
  assert.equal(page.messages.at(-1).status, "failed");
  assert.equal(page.messages.at(-1).error.code, "interrupted");
  assert.equal((await post(app, path, owner, "flag-replay-001")).status, 200);
  assert.equal(upstream.requestCount, 1); assert.equal(runs(app).length, 1);
  assert.equal(await used(app, owner), 1);
  const reconnect = await streamAt(app, path, owner, posted.data.aiMessage.rev);
  assert.equal((await finalOf(reconnect, posted.data.aiMessage.id)).data.text, "已提交新Run正文");
  const old = await post(app, path, owner, "flag-legacy-new", "旧路径的新请求");
  const oldRequest = await upstream.next(); oldRequest.write("旧路径可用"); oldRequest.done();
  assert.equal((await finalOf(reconnect, old.data.aiMessage.id)).data.text, "旧路径可用");
  assert.equal(runs(app).length, 1); assert.equal(upstream.requestCount, 2);
  await reconnect.close();
  await app.stop();
  app.withDatabase(db => db.prepare("UPDATE agent_run_queue SET lease_until=?").run(Date.now() - 1));
  app.env.HARNESS_ENABLED = "1"; await app.start();
  assert.equal(runs(app)[0].status, "FAILED");
  assert.equal((await post(app, path, owner, "flag-replay-001")).status, 200);
  expectError(await post(app, path, owner, "flag-replay-001", "同号不同输入"), 400, "invalid_input");
  assert.equal((await post(app, path, owner, "flag-legacy-new", "旧路径的新请求")).status, 200);
  assert.equal(upstream.requestCount, 2); assert.equal(runs(app).length, 1);
});

test("M1-13 新入口认证/限流/空回复显式失败、失败退款、部分输出及真实Token不伪造", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await app.start(); const owner = await app.setup();
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  expectError(await post(app, path, owner, "known-credential", "fixture-default-gateway-key"), 400, "invalid_input");
  assert.equal((await app.call(path, "GET", undefined, owner.cookie)).data.messages.length, 0);
  for (const [index, status, code] of [[0, 401, "model_authentication"], [1, 429, "model_rate_limited"], [2, 0, "model_error"]]) {
    const posted = await post(app, path, owner, `failure-test-${index}`);
    const request = await upstream.next();
    if (status) request.reject(status); else request.done();
    const final = (await finalOf(stream, posted.data.aiMessage.id)).data;
    assert.equal(final.status, "failed"); assert.equal(final.error.code, code);
    assert.doesNotMatch(JSON.stringify(final), /private-upstream-error-fixture|fixture-default-gateway-key/);
    assert.equal(await used(app, owner), 0);
    assert.equal(runs(app).at(-1).usage.outputTokens, undefined);
  }
  const posted = await post(app, path, owner, "partial-fail-001");
  const request = await upstream.next(); request.write("失败前正文");
  await deltaOf(stream, posted.data.aiMessage.id); request.failMidStream();
  const failed = (await finalOf(stream, posted.data.aiMessage.id)).data;
  assert.equal(failed.status, "failed"); assert.equal(failed.text, "失败前正文");
  assert.equal(await used(app, owner), 1);
  const reasoning = await post(app, path, owner, "reasoning-only-001");
  const reasoningRequest = await upstream.next();
  reasoningRequest.chunk({ role: "assistant", reasoning_content: "PRIVATE-RAW-REASONING" });
  await until(stream, f => f.event === "message" && f.data.id === reasoning.data.aiMessage.id && f.data.data?.reasoningStarted);
  reasoningRequest.failMidStream();
  const reasoningFinal = (await finalOf(stream, reasoning.data.aiMessage.id)).data;
  assert.equal(reasoningFinal.status, "failed"); assert.equal(reasoningFinal.reasoning, "");
  assert.equal(await used(app, owner), 2, "实际思考产出不退共享次数");
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT count(*) AS n FROM ai_pending_usage").get().n, 0);
    assert.doesNotMatch(JSON.stringify(db.prepare("SELECT data FROM agent_events").all()), /PRIVATE-RAW-REASONING|private-upstream-error-fixture/);
  });
  await stream.close();
});

test("M1-13 原每日/全站额度事务接入，超额不建用户消息、不启动模型", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_DAILY_LIMIT: "1", COCRAFT_DAILY_TOTAL_LIMIT: "1" });
  await app.start(); const owner = await app.setup(); const room = await createRoom(app, owner);
  const other = await register(app, await createInvite(app, room, owner), "额度乙");
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const secondPath = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, other.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  const posted = await post(app, path, owner, "quota-first-001");
  const request = await upstream.next(); request.write("消耗一次"); request.done(); await finalOf(stream, posted.data.aiMessage.id);
  expectError(await post(app, path, owner, "quota-denied-001"), 429, "quota_exceeded");
  expectError(await post(app, secondPath, other, "quota-global-001"), 429, "quota_exceeded_global");
  assert.equal((await app.call(path, "GET", undefined, owner.cookie)).data.messages.length, 2);
  assert.equal((await app.call(secondPath, "GET", undefined, other.cookie)).data.messages.length, 0);
  assert.equal(upstream.requestCount, 1); assert.equal(runs(app).length, 1);
  await stream.close();
});

test("M1-14 新公共Run成员撤权后不发布迟到正文，不新增执行，已有前缀保留", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const path = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, path, owner), "撤权成员");
  const stream = await streamAt(app, path, owner);
  const posted = await post(app, path, editor, "revoked-mention-1", "@CoCraft AI 建造建议");
  const request = await upstream.next(); request.write("撤权前已提交"); await deltaOf(stream, posted.data.aiMessage.id);
  const removed = await app.call(path + `/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie);
  assert.equal(removed.status, 204);
  request.write("REVOKED-LATE-PRIVATE"); request.done();
  const final = (await finalOf(stream, posted.data.aiMessage.id)).data;
  assert.equal(final.status, "failed"); assert.equal(final.error.code, "forbidden");
  assert.equal(final.text, "撤权前已提交");
  expectError(await post(app, path, editor, "revoked-again-1", "@CoCraft AI 越权"), 403, "not_member");
  app.withDatabase(db => {
    for (const table of ["messages", "agent_events", "agent_checkpoints"]) {
      const column = table === "messages" ? "text" : "data";
      assert.doesNotMatch(JSON.stringify(db.prepare(`SELECT ${column} FROM ${table}`).all()), /REVOKED-LATE-PRIVATE/);
    }
  });
  assert.equal(upstream.requestCount, 1);
  await stream.close();
});

test("M1-13 实际SDK技能两步、私人工具不广播、已知用量按步骤累加", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await mkdir(join(app.skillsDir, "planning"));
  await writeFile(join(app.skillsDir, "planning/SKILL.md"), "---\nname: planning\ndescription: 制定计划\n---\n" + "PRIVATE-SKILL-BODY".repeat(500));
  await app.start(); const owner = await app.setup();
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  const posted = await app.call(path + "/messages", "POST", { clientId: "skills-loop-001", text: "规划展厅", skill: "auto" }, owner.cookie);
  const first = await upstream.next(); assert.equal(first.body.tools[0].function.name, "load_skill");
  first.write("I'll read the skill first.");
  first.chunk({ tool_calls: [{ index: 0, id: "skill-call", type: "function", function: { name: "load_skill", arguments: '{"slug":"planning"}' } }] });
  first.done("tool_calls", { prompt_tokens: 10, completion_tokens: 2 });
  const second = await upstream.next(); assert.ok(!second.body.tools?.length);
  assert.match(JSON.stringify(second.body.messages.find(m => m.role === "tool")), /PRIVATE-SKILL-BODY/);
  second.write("技能完成的计划"); second.done("stop", { prompt_tokens: 30, completion_tokens: 7 });
  const final = (await finalOf(stream, posted.data.aiMessage.id)).data;
  assert.equal(final.status, "done"); assert.equal(final.text, "技能完成的计划");
  assert.deepEqual(runs(app)[0].usage, { estimated: false, inputTokens: 40, outputTokens: 9 });
  assert.equal(final.data.executionMetrics.outputTokens, 9);
  app.withDatabase(db => assert.doesNotMatch(JSON.stringify(db.prepare("SELECT data FROM agent_events").all()), /PRIVATE-SKILL-BODY|I'll read|slug/));
  assert.equal(await used(app, owner), 1); assert.equal(upstream.requestCount, 2);
  await stream.close();
});

test("M1-13 新个人入口重新生成与分支选择继续使用真实私人消息树", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await app.start(); const owner = await app.setup();
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  const first = await post(app, path, owner, "branch-new-first", "第一问");
  const request = await upstream.next(); request.write("旧答案"); request.done(); await finalOf(stream, first.data.aiMessage.id);
  const follow = await post(app, path, owner, "branch-new-follow", "旧分支后续");
  const followRequest = await upstream.next(); followRequest.write("旧分支尾部"); followRequest.done(); await finalOf(stream, follow.data.aiMessage.id);
  const alternative = await app.call(`${path}/ai/${first.data.aiMessage.id}/regenerate`, "POST", {}, owner.cookie);
  assert.equal(alternative.status, 201, JSON.stringify(alternative.data));
  const next = await upstream.next(); assert.deepEqual(next.body.messages.slice(1).map(m => m.content), ["第一问"]);
  next.write("新答案"); next.done(); await finalOf(stream, alternative.data.aiMessage.id);
  const select = await app.call(`${path}/ai/${first.data.aiMessage.id}/select`, "POST", {}, owner.cookie);
  assert.equal(select.data.messages.at(-1).text, "旧分支尾部");
  assert.equal(runs(app).length, 3);
  await stream.close();
});

test("M1-14 新@AI视觉链路解析真实受权文件引用，图片字节不入Run/Checkpoint", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_DEFAULT_VISION: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const path = await createRoom(app, owner);
  const bytes = await readFile(new URL("./fixtures/hosted-images/picture.png", import.meta.url));
  const uploaded = await fetch(app.address + path + "/uploads", {
    method: "POST", headers: { Origin: app.address, Cookie: owner.cookie, "Content-Type": "image/png" }, body: bytes,
  });
  assert.equal(uploaded.status, 201); const file = (await uploaded.json()).file;
  const stream = await streamAt(app, path, owner);
  const posted = await app.call(path + "/messages", "POST", { clientId: "vision-mention-1", text: "@CoCraft AI 看看展厅", attachments: [file.id] }, owner.cookie);
  assert.equal(posted.status, 201, JSON.stringify(posted.data));
  const request = await upstream.next();
  const image = request.body.messages.at(-1).content.find(p => p.type === "image_url").image_url.url;
  assert.equal(image, "data:image/png;base64," + bytes.toString("base64"));
  request.write("图片建议"); request.done();
  assert.equal((await finalOf(stream, posted.data.aiMessage.id)).data.text, "图片建议");
  assert.equal(runs(app)[0].input.message.parts.at(-1).fileId, file.id);
  app.withDatabase(db => assert.doesNotMatch(JSON.stringify(db.prepare("SELECT data FROM agent_checkpoints").all()), /base64|image_url/));
  await stream.close();
});

test("M1-15 新链路优雅停服明确中断，不伪造用户停止者，正文/Run失败一致", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await app.start(); const owner = await app.setup();
  const path = "/api/rooms/" + (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const stream = await streamAt(app, path, owner);
  const posted = await post(app, path, owner, "shutdown-new-001");
  const request = await upstream.next(); request.write("优雅停服前缀"); await deltaOf(stream, posted.data.aiMessage.id);
  await app.stop(); await app.start();
  const final = (await app.call(path, "GET", undefined, owner.cookie)).data.messages.at(-1);
  assert.equal(final.status, "failed"); assert.equal(final.error.code, "interrupted");
  assert.equal(final.stoppedBy, null); assert.equal(final.text, "优雅停服前缀");
  assert.equal(runs(app)[0].status, "FAILED"); assert.equal(runs(app)[0].error.code, "interrupted");
  assert.equal((await post(app, path, owner, "shutdown-new-001")).status, 200);
  assert.equal(upstream.requestCount, 1);
});

test("M1-14 房主停止他人Run与主动重试分别保留真实停止者/执行主体/额度", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const path = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, path, owner), "原发起人");
  const stream = await streamAt(app, path, owner);
  const posted = await post(app, path, editor, "editor-owner-stop", "@CoCraft AI 公共计划");
  const request = await upstream.next(); request.write("乙的已提交正文"); await deltaOf(stream, posted.data.aiMessage.id);
  assert.equal((await app.call(`${path}/ai/${posted.data.aiMessage.id}/stop`, "POST", {}, owner.cookie)).status, 202);
  const stopped = (await finalOf(stream, posted.data.aiMessage.id)).data;
  assert.equal(stopped.author.id, editor.data.me.id); assert.equal(stopped.stoppedBy.id, owner.data.me.id);
  const retry = await app.call(`${path}/ai/${stopped.id}/retry`, "POST", {}, owner.cookie);
  assert.equal(retry.status, 201, JSON.stringify(retry.data));
  const second = await upstream.next(); second.write("房主发起的重试"); second.done();
  const final = (await finalOf(stream, retry.data.aiMessage.id)).data;
  assert.equal(final.author.id, owner.data.me.id);
  const [original, retried] = runs(app);
  assert.deepEqual([original.actorId, retried.actorId], [editor.data.me.id, owner.data.me.id]);
  assert.notEqual(original.id, retried.id);
  assert.equal(retried.retryOfRunId, original.id);
  assert.equal(retried.parentRunId, null);
  assert.equal((await app.call(`/api/agent/runs/${retried.id}`, "GET", undefined, owner.cookie)).data.run.retryOfRunId, original.id);
  assert.equal(await used(app, editor), 1); assert.equal(await used(app, owner), 1);
  await stream.close();
});

test("M1-14 仅有效操作建议沿用旧成功语义，非法建议/凭据不能伪造非空结果", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start(); const owner = await app.setup(); const path = await createRoom(app, owner);
  const stream = await streamAt(app, path, owner);
  for (const [index, text, expected] of [
    [0, '\n@@COCRAFT_ACTION {"kind":"generate","text":"创建展厅"}', "done"],
    [1, '\n@@COCRAFT_ACTION {"kind":"unknown","text":"伪建议"}', "failed"],
    [2, '\n@@COCRAFT_ACTION {"kind":"generate","text":"fixture-default-gateway-key"}', "failed"],
  ]) {
    const posted = await post(app, path, owner, `only-proposal-${index}`, "@CoCraft AI 创作建议");
    const request = await upstream.next();
    for (const char of text) request.write(char);
    request.done();
    const final = (await finalOf(stream, posted.data.aiMessage.id)).data;
    assert.equal(final.status, expected); assert.equal(final.text, "");
    if (index === 0) assert.deepEqual(final.data.proposal, { kind: "generate", text: "创建展厅" });
    else assert.equal(final.data.proposal, undefined);
    assert.doesNotMatch(JSON.stringify(final), /fixture-default-gateway-key|@@COCRAFT_ACTION/);
  }
  assert.deepEqual(runs(app).map(run => run.status), ["COMPLETED", "FAILED", "FAILED"]);
  await stream.close();
});

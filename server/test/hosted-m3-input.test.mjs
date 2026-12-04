import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createRoom, expectError, hosted } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const question = { question: "请确认纪要的用途", fields: [
  { key: "audience", label: "读者", type: "choice", options: ["团队", "公开"] },
  { key: "title", label: "标题", type: "text" },
  { key: "citations", label: "包含引用", type: "boolean" },
] };

async function setup(t) {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await app.start();
  const owner = await app.setup();
  const { data: { chat } } = await app.call("/api/me/chats", "POST", {}, owner.cookie);
  const result = await app.call("/api/agent/runs", "POST", { sessionId: chat.id, clientId: "m3-input-test", text: "拟一份纪要", skill: "none" }, owner.cookie);
  assert.equal(result.status, 202, JSON.stringify(result.data));
  const url = `/api/agent/runs/${result.data.runId}`;
  const get = async status => {
    for (let i = 0; i < 160; i++) {
      const response = await app.call(url, "GET", undefined, owner.cookie);
      if (response.data.run?.status === status) return response.data.run;
      await delay(25);
    }
    assert.fail(`等待 Run ${status} 超时`);
  };
  const first = await upstream.next();
  assert.ok(first.body.tools.some(item => item.function.name === "request_input"));
  return { upstream, app, owner, first, url, get };
}

test("M3-16 结构化补充字段跨重启保持，同一答案幂等恢复原 Run", { timeout: 15_000 }, async t => {
  const { upstream, app, owner, first, url, get } = await setup(t);
  first.tools(["request_input", question]);
  const paused = await get("SUSPENDED");
  assert.equal(paused.waitReason, "input");
  assert.ok(paused.inputRequestId);
  const inputPath = `${url}/inputs/${paused.inputRequestId}`;
  await app.stop("SIGKILL");
  await app.start();
  const pending = await app.call(inputPath, "GET", undefined, owner.cookie);
  assert.equal(pending.status, 200);
  assert.deepEqual(pending.data.input.request, question);
  assert.equal(pending.data.input.pending, true);
  expectError(await app.call(inputPath, "POST", { answers: { audience: "未知", title: "纪要", citations: false } }, owner.cookie), 400, "invalid_input");
  expectError(await app.call(inputPath, "POST", { answers: { audience: "团队", title: "纪要" } }, owner.cookie), 400, "invalid_input");
  const answers = { audience: "团队", title: "M3_PRIVATE_INPUT", citations: false };
  const submits = await Promise.all([0, 1].map(() => app.call(inputPath, "POST", { answers }, owner.cookie)));
  assert.deepEqual(submits.map(item => item.status).sort(), [200, 202], JSON.stringify(submits));
  const second = await upstream.next();
  assert.deepEqual(JSON.parse(second.body.messages.find(item => item.role === "tool").content), answers);
  second.write("补充信息已用于纪要。"); second.done();
  const completed = await get("COMPLETED");
  assert.equal(completed.runId, paused.runId);
  assert.equal(completed.aiMessageId, paused.aiMessageId);
  assert.equal(upstream.requestCount, 2);
  assert.doesNotMatch(JSON.stringify(completed), /M3_PRIVATE_INPUT/);
  expectError(await app.call(inputPath, "POST", { answers: { ...answers, title: "改标题" } }, owner.cookie), 409, "conflict");
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT count(*) AS count FROM agent_events WHERE run_id=? AND type='run.resumed'").get(paused.runId).count, 1);
    assert.doesNotMatch(JSON.stringify(db.prepare("SELECT data FROM agent_events WHERE run_id=?").all(paused.runId)), /M3_PRIVATE_INPUT/);
  });
});

test("M3-16 普通文字追问属于正常完成，公开 Room 不显示补充工具", { timeout: 15_000 }, async t => {
  const { upstream, app, owner, first, get } = await setup(t);
  first.write("想发给谁看？"); first.done();
  const completed = await get("COMPLETED");
  assert.equal(completed.waitReason, undefined);
  assert.equal(completed.inputRequestId, undefined);
  const room = await createRoom(app, owner);
  const posted = await app.call("/api/agent/runs", "POST", { sessionId: room.split("/").at(-1), clientId: "m3-input-public",
    text: "@CoCraft AI 帮我写一份纪要" }, owner.cookie);
  assert.equal(posted.status, 202);
  const group = await upstream.next();
  assert.ok(!group.body.tools?.some(item => item.function.name === "request_input"));
  group.write("可以从会议记录开始。"); group.done();
});

test("M3-16 可取消等待补充的 Run，迟到提交无法恢复", { timeout: 15_000 }, async t => {
  const { upstream, app, owner, first, url, get } = await setup(t);
  first.tools(["request_input", question]);
  const paused = await get("SUSPENDED");
  const cancellation = await app.call(`${url}/cancel`, "POST", {}, owner.cookie);
  assert.equal(cancellation.status, 202, JSON.stringify(cancellation.data));
  assert.equal((await get("CANCELLED")).toolCalls[0].status, "CANCELLED");
  expectError(await app.call(`${url}/inputs/${paused.inputRequestId}`, "POST", { answers: { audience: "团队", title: "纪要", citations: false } }, owner.cookie),
    409, "resume_not_ready");
  assert.equal(upstream.requestCount, 1);
});

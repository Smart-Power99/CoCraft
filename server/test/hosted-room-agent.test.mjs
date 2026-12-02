import assert from "node:assert/strict";
import { test } from "node:test";
import { coCraftEnv } from "../src/shared/env.mjs";
import { createMessages } from "../src/hosted/messages.mjs";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

const behavior = {
  instructions: "先列出明确的下一步", replyMode: "mention", cooldownSeconds: 45,
  temperature: 0.4, maxOutputTokens: 1500, disabledSkills: [],
};

test("新旧启动设置可过渡，显式的新变量优先", () => {
  assert.equal(coCraftEnv({ WE_FAMILY_MODE: "hosted" }).COCRAFT_MODE, "hosted");
  assert.equal(coCraftEnv({ COCRAFT_MODE: "local", WE_FAMILY_MODE: "hosted" }).COCRAFT_MODE, "local");
});

test("全站助手仅管理员能配置，模型密钥加密保存，重启保留配置", { timeout: 15_000 }, async t => {
  const app = await hosted(t, { COCRAFT_ALLOW_USER_GATEWAY: "0" });
  await app.start();
  const admin = await app.setup();
  const room = await createRoom(app, admin);
  const editor = await register(app, await createInvite(app, room, admin), "普通编辑");
  const api = "/api/admin/room-agent";
  const get = (user = admin) => app.call(api, "GET", undefined, user.cookie);
  const save = (input, user = admin) => app.call(api, "PUT", input, user.cookie);
  assert.equal((await get()).data.available, false);
  expectError(await get(editor), 403, "forbidden");
  expectError(await save({ ...behavior, source: "default" }, editor), 403, "forbidden");
  const custom = { ...behavior, source: "custom", baseURL: "https://gateway.example.test", chatModel: "group-model" };
  expectError(await save({ ...custom, baseURL: "https://127.0.0.1/v1" }), 400, "gateway_url_invalid");
  expectError(await save({ ...custom, disabledSkills: ["missing-skill"] }), 400, "invalid_input");
  const key = "fixture-group-api-key";
  const saved = await save({ ...custom, apiKey: key });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.baseURL, custom.baseURL + "/v1");
  assert.equal(saved.data.hasApiKey, true);
  assert.doesNotMatch(JSON.stringify(saved.data), /fixture-group-api-key/);
  const record = app.withDatabase(db => db.prepare("SELECT settings, key_enc FROM room_agent").get());
  assert.match(record.key_enc, /^v1\./);
  assert.doesNotMatch(JSON.stringify(record), /fixture-group-api-key/);
  expectError(await save({ ...custom, baseURL: "https://different.example.test/v1" }), 400, "gateway_key_required");
  await app.stop();
  await app.start();
  assert.deepEqual((await get()).data, saved.data);
  const shared = await save({ ...behavior, source: "default" });
  assert.equal(shared.data.available, false);
  assert.equal(shared.data.hasApiKey, true);
  assert.equal((await save(custom)).data.hasApiKey, true);
  assert.equal((await save({ ...custom, apiKey: "" })).data.hasApiKey, false);
  const providerPath = "https://gateway.example.test/api/v3";
  assert.equal((await save({ ...custom, baseURL: providerPath })).data.baseURL, providerPath);
  assert.doesNotMatch(JSON.stringify(await app.call("/api/me", "GET", undefined, editor.cookie)), /group-model|fixture-group-api-key/);
});

test("SQLite 版本 4 的历史建议保留，并继续识别为群聊助手消息", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const admin = await app.setup();
  const room = await createRoom(app, admin);
  const roomId = room.split("/").at(-1);
  await app.stop();
  const old = app.withDatabase(db => {
    const message = createMessages(db).add(roomId, {
      kind: "ai", authorId: admin.data.me.id, text: "建议整理笔记", status: "done",
      data: { partner: "lobehub", proposal: { kind: "notes", text: "整理分工" } },
    });
    db.exec(`
      DROP TABLE room_agent;
      ALTER TABLE users DROP COLUMN gateway_reasoning;
      ALTER TABLE rooms DROP COLUMN model_head_id;
      ALTER TABLE rooms DROP COLUMN model_branch_rev;
      DROP INDEX message_children;
      PRAGMA user_version = 4;
    `);
    return message;
  });
  await app.start();
  const { data } = await app.call(room, "GET", undefined, admin.cookie);
  const reply = data.messages.find(message => message.id === old.id);
  assert.equal(reply.text, old.text);
  assert.deepEqual(reply.data, { groupAi: true, proposal: old.data.proposal });
});

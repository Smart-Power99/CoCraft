import assert from "node:assert/strict";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { readConfig } from "../src/hosted/config.mjs";
import { createPublicLookup, isPublicAddress } from "../src/hosted/gateway.mjs";
import { tokenHash } from "../src/hosted/secrets.mjs";
import { expectError, hosted, password, setupCode, testSecret } from "./hosted-helpers.mjs";

test("首次设置只创建一个管理员，持久化的是密码哈希和会话哈希", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  assert.deepEqual((await app.call("/api/health")).data, { ok: true });
  assert.deepEqual((await app.call("/api/setup")).data, { needsSetup: true });
  const input = { nickname: "  Ｔｅａｍ　", password, code: setupCode };
  expectError(await app.call("/api/setup", "POST", { ...input, code: "wrong" }), 403, "setup_code_invalid");
  const results = await Promise.all([app.call("/api/setup", "POST", input), app.call("/api/setup", "POST", input)]);
  const created = results.find(result => result.status === 201);
  assert.ok(created);
  const { me } = created.data;
  assert.equal(me.name, "Team");
  assert.equal(me.isAdmin, true);
  assert.deepEqual(me.model, {
    source: "default", defaultAvailable: false, vision: false, userGatewayAllowed: true, own: null,
    quota: { used: 0, limit: 30, resetsAt: me.model.quota.resetsAt },
  });
  assert.match(me.model.quota.resetsAt, /T16:00:00\.000Z$/);
  assert.match(created.headers.get("Set-Cookie"), /HttpOnly; SameSite=Lax; Path=\/; Max-Age=2592000$/);
  expectError(results.find(result => result !== created), 409, "setup_done");
  assert.deepEqual((await app.call("/api/setup")).data, { needsSetup: false });
  assert.deepEqual((await app.call("/api/me", "GET", undefined, created.cookie)).data, { me });

  app.withDatabase(db => {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 10);
    const user = db.prepare("SELECT nickname_key, password_hash FROM users").get();
    assert.equal(user.nickname_key, "team");
    assert.match(user.password_hash, /^scrypt\$32768\$8\$1\$[A-Za-z0-9_-]{22}\$[A-Za-z0-9_-]{43}$/);
    assert.equal(db.prepare("SELECT id_hash FROM sessions").get().id_hash, tokenHash(created.cookie.split("=")[1]));
    db.prepare("UPDATE sessions SET last_seen_at = ?").run("2000-01-01T00:00:00.000Z");
  });
  const renewed = await app.call("/api/me", "GET", undefined, created.cookie);
  assert.equal(renewed.cookie, created.cookie);
  assert.equal((await app.call("/api/me", "GET", undefined, created.cookie)).cookie, undefined);
});

test("登录、修改昵称和密码、退出与会话注销", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const first = await app.setup("Team");
  const credentials = { nickname: "team", password };
  const unknown = await app.call("/api/session", "POST", { ...credentials, nickname: "陌生人" });
  const bad = await app.call("/api/session", "POST", { ...credentials, password: "bad-password" });
  expectError(bad, 401, "bad_credentials");
  assert.deepEqual(bad.data, unknown.data);

  const second = await app.call("/api/session", "POST", credentials);
  assert.equal(second.status, 200);
  const renamed = await app.call("/api/me", "PATCH", { nickname: "新昵称" }, first.cookie);
  assert.equal(renamed.data.me.name, "新昵称");
  expectError(await app.call("/api/session", "POST", credentials), 401, "bad_credentials");
  const nextPassword = "changed-password";
  expectError(await app.call("/api/me/password", "PUT", { currentPassword: "bad-password", newPassword: nextPassword },
    first.cookie), 403, "password_incorrect");
  assert.equal((await app.call("/api/me/password", "PUT",
    { currentPassword: password, newPassword: nextPassword }, first.cookie)).status, 204);
  expectError(await app.call("/api/me", "GET", undefined, second.cookie), 401, "unauthenticated");
  assert.equal((await app.call("/api/me", "GET", undefined, first.cookie)).status, 200);
  const logout = await app.call("/api/session", "DELETE", {}, first.cookie);
  assert.equal(logout.status, 204);
  assert.match(logout.headers.get("Set-Cookie"), /Max-Age=0/);
  expectError(await app.call("/api/me", "GET", undefined, first.cookie), 401, "unauthenticated");
  assert.equal((await app.call("/api/session", "POST", { nickname: "新昵称", password: nextPassword })).status, 200);
});

test("认证限流分别统计代理客户端 IP 和规范化昵称", { timeout: 15_000 }, async t => {
  const app = await hosted(t, { COCRAFT_TRUST_PROXY: "1" });
  await app.start();
  const login = (nickname, ip) => app.call("/api/session", "POST", { nickname, password }, undefined,
    { "X-Forwarded-For": `${ip}, 192.0.2.1` });
  for (let attempt = 0; attempt < 10; attempt++) {
    expectError(await login(attempt % 2 ? " Ｔｅａｍ " : "team", `192.0.2.${attempt + 10}`), 401, "bad_credentials");
  }
  expectError(await login("TEAM", "192.0.2.30"), 429, "rate_limited");
  for (let attempt = 0; attempt < 10; attempt++) {
    expectError(await login(`陌生人${attempt}`, "192.0.2.31"), 401, "bad_credentials");
  }
  expectError(await login("其他昵称", "192.0.2.31"), 429, "rate_limited");
});

test("API 写请求校验 Origin 和 JSON；代理只信任配置的公网 Host", { timeout: 12_000 }, async t => {
  const same = await hosted(t);
  await same.start();
  const input = { nickname: "房主", code: setupCode, password };
  expectError(await same.call("/api/setup", "POST", input, undefined, { Origin: null }), 403, "bad_origin");
  expectError(await same.call("/api/setup", "POST", input, undefined,
    { Origin: "http://elsewhere.example.test" }), 403, "bad_origin");
  expectError(await same.call("/api/setup", "POST", input, undefined,
    { "Content-Type": "text/plain" }), 400, "invalid_input");
  expectError(await same.call("/api/setup", "POST"), 400, "invalid_input");

  const proxied = await hosted(t, {
    COCRAFT_TRUST_PROXY: "1", COCRAFT_ORIGINS: "https://rooms.example.test",
  });
  await proxied.start();
  const headers = {
    Origin: "https://rooms.example.test",
    "X-Forwarded-Host": "rooms.example.test",
    "X-Forwarded-Proto": "https",
  };
  expectError(await proxied.call("/api/setup", "POST", input, undefined,
    { ...headers, "X-Forwarded-Host": "different.example.test" }), 403, "bad_origin");
  assert.equal((await proxied.call("/api/health", "GET", undefined, undefined, headers)).status, 200);
  const ok = await proxied.call("/api/setup", "POST", input, undefined, headers);
  assert.equal(ok.status, 201);
  assert.match(ok.headers.get("Set-Cookie"), /; Secure$/);
});

test("Hosted 静态资源支持 SPA 回退、CSP、缓存和 gzip", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await mkdir(join(app.webDir, "assets"));
  const script = "document.title = 'Hosted test';";
  await writeFile(join(app.webDir, "assets", "entry-abcdefgh.js"), script);
  const outside = join(dirname(app.webDir), "outside.html");
  await writeFile(outside, "outside");
  await symlink(outside, join(app.webDir, "outside.html"));
  await app.start();
  const html = await app.call("/rooms/x");
  assert.equal(html.status, 200);
  assert.match(html.data, /CoCraft hosted/);
  assert.equal(html.headers.get("Cache-Control"), "no-store");
  assert.match(html.headers.get("Content-Security-Policy"), /img-src 'self' data: blob:/);
  assert.match(html.headers.get("Content-Security-Policy"), /form-action 'self'; frame-ancestors 'none'/);
  assert.equal(html.headers.get("Referrer-Policy"), "no-referrer");
  assert.equal(html.headers.get("X-Frame-Options"), "DENY");
  assert.equal(html.headers.get("X-Content-Type-Options"), "nosniff");
  expectError(await app.call("/api/unknown"), 404, "not_found");
  expectError(await app.call("/outside.html"), 404, "not_found");
  const gz = await app.call("/assets/entry-abcdefgh.js", "GET", undefined, undefined, { "Accept-Encoding": "gzip" });
  assert.equal(gz.data, script);
  assert.equal(gz.headers.get("Cache-Control"), "public, max-age=31536000, immutable");
  assert.equal(gz.headers.get("Content-Encoding"), "gzip");
  assert.equal(gz.headers.get("Vary"), "Accept-Encoding");
  const head = await app.call("/assets/entry-abcdefgh.js", "HEAD", undefined, undefined, { "Accept-Encoding": "gzip;q=0" });
  assert.equal(head.status, 200);
  assert.equal(head.data, "");
  assert.equal(head.headers.get("Content-Encoding"), null);
});

test("个人网关校验地址和换址密钥，数据库加密保存，响应只返回 hasApiKey", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const { cookie } = await app.setup();
  const config = { source: "own", baseURL: "https://gateway.example.test/studio/", chatModel: "chat", apiKey: "fixture-gateway-key" };
  const set = input => app.call("/api/me/model", "PUT", input, cookie);
  for (const baseURL of ["http://gateway.example.test", "https://127.0.0.1", "https://[::ffff:127.0.0.1]",
    "https://gateway.example.test/?", "https://user@gateway.example.test", "https://gateway.example.test/#"]) {
    expectError(await set({ ...config, baseURL }), 400, "gateway_url_invalid");
  }
  const result = await set(config);
  assert.equal(result.status, 200);
  assert.deepEqual(result.data.me.model.own, {
    baseURL: "https://gateway.example.test/studio/v1", chatModel: "chat", hasApiKey: true, models: ["chat"], vision: false,
  });
  const stored = app.withDatabase(db => db.prepare("SELECT gateway_key_enc FROM users").get().gateway_key_enc);
  assert.match(stored, /^v1\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/);
  assert.ok(!stored.includes(config.apiKey));
  assert.ok(!JSON.stringify((await app.call("/api/me", "GET", undefined, cookie)).data).includes(config.apiKey));
  const changed = { ...config, baseURL: "https://different.example.test", apiKey: undefined };
  expectError(await set(changed), 400, "gateway_key_required");
  assert.equal((await set({ ...changed, apiKey: "" })).data.me.model.own.hasApiKey, false);
  const unkeyed = await set({ ...changed, baseURL: "https://unkeyed.example.test" });
  assert.equal(unkeyed.status, 200);
  assert.equal((await set({ source: "default" })).data.me.model.own.baseURL, "https://unkeyed.example.test/v1");
});

test("旧账号的模型迁入列表，多个模型及默认选项保存后可跨重启切换来源", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const { cookie } = await app.setup();
  const own = { source: "own", baseURL: "https://gateway.example.test/v1" };
  const set = input => app.call("/api/me/model", "PUT", input, cookie);
  const get = () => app.call("/api/me", "GET", undefined, cookie);
  assert.equal((await set({ ...own, chatModel: "old-model", apiKey: "original-key" })).status, 200);
  await app.stop();
  app.withDatabase(db => db.exec(`
    ALTER TABLE users DROP COLUMN gateway_models;
    ALTER TABLE users DROP COLUMN disabled_skills;
    ALTER TABLE users DROP COLUMN default_skill;
    ALTER TABLE users DROP COLUMN gateway_reasoning;
    ALTER TABLE rooms DROP COLUMN model_head_id;
    ALTER TABLE rooms DROP COLUMN model_branch_rev;
    DROP INDEX message_children;
    DROP TABLE room_agent;
    DROP TABLE room_workbenches;
    PRAGMA user_version = 2;
  `));
  await app.start();
  assert.deepEqual((await get()).data.me.model.own.models, ["old-model"]);
  const modelList = ["old-model", "new-model"];
  await set({ source: "default" });
  const next = { ...own, models: modelList, chatModel: "new-model", activate: false };
  const saved = await set({ ...next, reasoningEfforts: ["medium", "high"] });
  assert.equal(saved.status, 200);
  assert.equal(saved.data.me.model.source, "default");
  assert.deepEqual(saved.data.me.model.own.models, modelList);
  assert.deepEqual(saved.data.me.model.own.reasoningEffortsByModel, { "new-model": ["medium", "high"] });
  assert.equal(saved.data.me.model.reasoningEfforts, undefined);
  assert.equal(saved.data.me.model.own.hasApiKey, true);
  expectError(await set({ ...next, chatModel: "unknown" }), 400, "invalid_input");
  expectError(await set({ ...next, models: ["new-model", "new-model"] }), 400, "invalid_input");
  expectError(await set({ ...next, reasoningEfforts: ["custom"] }), 400, "invalid_input");
  await app.stop();
  await app.start();
  const active = await set({ source: "own" });
  assert.equal(active.data.me.model.source, "own");
  assert.equal(active.data.me.model.own.chatModel, "new-model");
  assert.deepEqual(active.data.me.model.own.models, modelList);
  assert.deepEqual(active.data.me.model.reasoningEfforts, ["medium", "high"]);
  assert.equal((await set({ ...next, chatModel: "old-model" })).data.me.model.reasoningEfforts, undefined);
  assert.deepEqual((await set(next)).data.me.model.reasoningEfforts, ["medium", "high"]);
  assert.equal((await set({ ...next, reasoningEfforts: [] })).data.me.model.reasoningEfforts, undefined);
});

test("网关 lookup 拒绝特殊用途地址并把通过检查的结果直接交给套接字", async () => {
  for (const address of ["0.0.0.0", "10.1.2.3", "100.64.0.1", "127.0.0.1", "169.254.0.1", "172.31.0.1",
    "192.168.1.1", "198.19.0.1", "224.0.0.1", "240.0.0.1", "::", "::1", "fc00::1", "fe80::1", "ff02::1",
    "::ffff:7f00:1", "::ffff:192.168.1.1", "2001:db8::1", "64:ff9b::c0a8:1", "3fff::1"]) {
    assert.equal(isPublicAddress(address), false, address);
  }
  const addresses = [{ address: "8.8.8.8", family: 4 }, { address: "2606:4700::1", family: 6 }];
  const checked = (records, all) => new Promise((resolve, reject) => {
    const lookup = createPublicLookup((_host, options, callback) => {
      assert.equal(options.all, true);
      callback(null, records);
    });
    lookup("gateway.example.test", { all }, (error, ...result) => error ? reject(error) : resolve(result));
  });
  assert.deepEqual(await checked(addresses, true), [addresses]);
  assert.deepEqual(await checked(addresses, false), ["8.8.8.8", 4]);
  await assert.rejects(checked([...addresses, { address: "127.0.0.1", family: 4 }], true), /公网地址/);
  assert.throws(() => readConfig({ COCRAFT_SECRET: "short" }), /至少需要 32/);
  assert.equal(readConfig({ COCRAFT_SECRET: testSecret }).port, 4318);
});

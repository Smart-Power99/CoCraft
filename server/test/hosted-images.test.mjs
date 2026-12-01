import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as pause } from "node:timers/promises";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

const fixture = name => readFile(new URL(`./fixtures/hosted-images/${name}`, import.meta.url));

async function upload(app, room, member, bytes, type = "image/png", extraHeaders = {}) {
  const response = await fetch(app.address + room + "/uploads", {
    method: "POST", body: bytes,
    headers: { Origin: app.address, Cookie: member.cookie, "Content-Type": type, ...extraHeaders },
    signal: AbortSignal.timeout(5000),
    ...(bytes instanceof ReadableStream ? { duplex: "half" } : {}),
  });
  return { status: response.status, data: await response.json() };
}

test("上传限制体积、真实类型、来源和房间角色；读取私有图片并处理 ETag", { timeout: 12_000 }, async t => {
  const app = await hosted(t, { WE_FAMILY_UPLOAD_MAX_BYTES: "512" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "只读");
  const png = await fixture("picture.png");
  expectError(await upload(app, room, viewer, png), 403, "forbidden");
  expectError(await upload(app, room, owner, png, "image/jpeg"), 415, "unsupported_media_type");
  expectError(await upload(app, room, owner, png, "image/svg+xml"), 415, "unsupported_media_type");
  expectError(await upload(app, room, owner, png.subarray(0, 30)), 400, "invalid_input");
  expectError(await upload(app, room, owner, Buffer.alloc(513)), 413, "upload_too_large");
  const chunked = new ReadableStream({
    start(controller) {
      controller.enqueue(Buffer.alloc(300));
      controller.enqueue(Buffer.alloc(300));
      controller.close();
    },
  });
  expectError(await upload(app, room, owner, chunked), 413, "upload_too_large");
  expectError(await upload(app, room, owner, png, "image/png", { Origin: "https://other.example" }), 403, "bad_origin");

  const uploaded = await upload(app, room, editor, png);
  assert.equal(uploaded.status, 201);
  const { file } = uploaded.data;
  assert.deepEqual(file, {
    id: file.id, url: "/api/files/" + file.id, size: png.length, mediaType: "image/png", width: 17, height: 11,
  });
  assert.match(file.id, /^[\da-f-]{36}$/);
  expectError(await app.call(file.url), 401, "unauthenticated");
  expectError(await app.call(file.url, "GET", undefined, owner.cookie), 403, "forbidden");

  const etag = '"' + createHash("sha256").update(png).digest("hex") + '"';
  const fetched = await fetch(app.address + file.url, {
    headers: { Cookie: editor.cookie, "If-None-Match": '"nonmatching"' }, signal: AbortSignal.timeout(5000),
  });
  assert.equal(fetched.status, 200);
  assert.equal(fetched.headers.get("content-type"), "image/png");
  assert.equal(fetched.headers.get("content-length"), String(png.length));
  assert.equal(fetched.headers.get("content-disposition"), "inline");
  assert.equal(fetched.headers.get("x-content-type-options"), "nosniff");
  assert.equal(fetched.headers.get("cache-control"), "private, no-cache");
  assert.equal(fetched.headers.get("etag"), etag);
  assert.deepEqual(Buffer.from(await fetched.arrayBuffer()), png);
  for (const match of [etag, `"old", W/${etag}`, "*"]) {
    const cached = await app.call(file.url, "GET", undefined, editor.cookie, { "If-None-Match": match });
    assert.equal(cached.status, 304);
    assert.equal(cached.data, "");
    assert.equal(cached.headers.get("etag"), etag);
  }

  assert.equal((await app.call(`${room}/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie)).status, 204);
  expectError(await app.call(file.url, "GET", undefined, editor.cookie, { "If-None-Match": etag }), 403, "not_member");
});

test("并发上传不能突破 20 张待发送限制，每日限额重启后仍有效", { timeout: 12_000 }, async t => {
  const app = await hosted(t, { WE_FAMILY_TIMEZONE: "UTC" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const second = await createRoom(app, owner, "另一个房间");
  const gif = await fixture("frame.gif");
  const results = await Promise.all(Array.from({ length: 24 }, (_, index) =>
    upload(app, index % 2 === 0 ? room : second, owner, gif, "image/gif")));
  assert.equal(results.filter(result => result.status === 201).length, 20);
  for (const result of results.filter(result => result.status !== 201)) expectError(result, 429, "rate_limited");
  const day = new Date().toISOString().slice(0, 10);
  app.withDatabase(db => {
    const usage = db.prepare("SELECT count FROM upload_usage_daily WHERE uploader_id = ? AND day = ?")
      .get(owner.data.me.id, day);
    assert.equal(usage.count, 20);
    db.prepare("UPDATE upload_usage_daily SET count = 200 WHERE uploader_id = ? AND day = ?").run(owner.data.me.id, day);
  });
  await app.stop();
  await app.start();
  const dailyLimit = await upload(app, room, owner, gif, "image/gif");
  expectError(dailyLimit, 429, "rate_limited");
  assert.match(dailyLimit.data.error.message, /200/);
});

test("后台清理删除过期未发图片的存储对象和记录，保留未过期图片", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const png = await fixture("picture.png");
  const { data: { file: old } } = await upload(app, room, owner, png);
  const { data: { file: recent } } = await upload(app, room, owner, png);
  await app.stop();
  const row = app.withDatabase(db => {
    db.prepare("UPDATE files SET created_at = ? WHERE id = ?").run("2000-01-01T00:00:00.000Z", old.id);
    return db.prepare("SELECT storage_key FROM files WHERE id = ?").get(old.id);
  });
  const stored = join(app.env.WE_FAMILY_DATA_DIR, "files/ro", row.storage_key);
  assert.deepEqual(await readFile(stored), png);
  await app.start();
  const signal = AbortSignal.timeout(2000);
  while (app.withDatabase(db => db.prepare("SELECT 1 FROM files WHERE id = ?").get(old.id))) {
    await pause(10, undefined, { signal });
  }
  await assert.rejects(readFile(stored), { code: "ENOENT" });
  expectError(await app.call(old.url, "GET", undefined, owner.cookie), 404, "not_found");
  assert.equal((await app.call(recent.url, "GET", undefined, owner.cookie)).status, 200);
});

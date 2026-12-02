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
  const app = await hosted(t, { COCRAFT_UPLOAD_MAX_BYTES: "512" });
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

test("附件按发送顺序绑定，消息历史和 SSE 返回相同的 FileRef，移除成员后拒绝读取", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const second = await createRoom(app, owner, "另一个房间");
  const editor = await register(app, await createInvite(app, room, owner), "编辑");
  const png = await fixture("picture.png");
  const getFile = async (target, uploader) => {
    const result = await upload(app, target, uploader, png);
    assert.equal(result.status, 201);
    return result.data.file;
  };
  const files = await Promise.all([getFile(room, owner), getFile(room, owner), getFile(room, owner)]);
  const differentUploader = await getFile(room, editor);
  const differentRoom = await getFile(second, owner);
  const post = (clientId, attachments, text) =>
    app.call(room + "/messages", "POST", { clientId, attachments, text }, owner.cookie);
  const before = (await app.call(room, "GET", undefined, owner.cookie)).data.rev;
  for (const [index, ids] of [
    [files[0].id, differentUploader.id], [differentRoom.id], [files[0].id, files[0].id],
    Array.from({ length: 10 }, () => files[0].id), [],
  ].entries()) {
    expectError(await post(`invalid-${index}`, ids), 400, "invalid_input");
  }
  assert.equal((await app.call(room, "GET", undefined, owner.cookie)).data.rev, before);
  expectError(await app.call(files[0].url, "GET", undefined, editor.cookie), 403, "forbidden");
  const stream = await app.events(room + "/events?after=" + before, editor.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  assert.equal((await stream.next()).event, "auto");
  const ordered = [files[2], files[0], files[1]];
  const attachments = ordered.map(file => file.id);
  const sent = await post("first-image-message", attachments);
  assert.equal(sent.status, 201);
  const { message } = sent.data;
  assert.equal(message.text, "");
  assert.deepEqual(message.attachments, ordered);
  assert.deepEqual(await stream.next(), { id: message.rev, event: "message", data: message });
  const detail = await app.call(room, "GET", undefined, editor.cookie);
  assert.deepEqual(detail.data.messages.at(-1), message);
  assert.deepEqual(detail.data.messages[0].attachments, []);
  const page = await app.call(room + "/messages?limit=1", "GET", undefined, editor.cookie);
  assert.deepEqual(page.data.messages, [message]);
  const replay = await app.events(room + "/events?after=" + before, editor.cookie);
  assert.deepEqual(await replay.next(), { retry: 3000 });
  assert.deepEqual(await replay.next(), { id: message.rev, event: "message", data: message });
  await replay.close();

  const duplicate = await post("first-image-message", attachments, "重复提交");
  assert.equal(duplicate.status, 200);
  assert.deepEqual(duplicate.data, { message, aiMessage: null });
  expectError(await post("image-reused", [attachments[0]]), 400, "invalid_input");
  const preview = async () => (await app.call("/api/rooms", "GET", undefined, owner.cookie)).data.rooms
    .find(item => room.endsWith(item.id)).lastMessage.preview;
  assert.equal(await preview(), "[3 张图片]");
  assert.equal((await post("single-image-message", [(await getFile(room, owner)).id])).status, 201);
  assert.equal(await preview(), "[图片]");
  assert.equal((await post("mixed-image-message", [(await getFile(room, owner)).id], "一起看看")).status, 201);
  assert.equal(await preview(), "一起看看");

  const visible = await app.call(ordered[0].url, "GET", undefined, editor.cookie);
  assert.equal(visible.status, 200);
  assert.equal((await app.call(`${room}/members/${editor.data.me.id}`, "DELETE", {}, owner.cookie)).status, 204);
  expectError(await app.call(ordered[0].url, "GET", undefined, editor.cookie, {
    "If-None-Match": visible.headers.get("etag"),
  }), 403, "not_member");
  await stream.close();
});

test("后台清理删除过期未发图片的存储对象和记录，保留未过期图片", { timeout: 12_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const png = await fixture("picture.png");
  const { data: { file: old } } = await upload(app, room, owner, png);
  const { data: { file: recent } } = await upload(app, room, owner, png);
  const { data: { file: sent } } = await upload(app, room, owner, png);
  assert.equal((await app.call(room + "/messages", "POST", {
    clientId: "kept-image", attachments: [sent.id],
  }, owner.cookie)).status, 201);
  await app.stop();
  const row = app.withDatabase(db => {
    db.prepare("UPDATE files SET created_at = ? WHERE id IN (?, ?)").run("2000-01-01T00:00:00.000Z", old.id, sent.id);
    return db.prepare("SELECT storage_key FROM files WHERE id = ?").get(old.id);
  });
  const stored = join(app.env.COCRAFT_DATA_DIR, "files/ro", row.storage_key);
  assert.deepEqual(await readFile(stored), png);
  await app.start();
  const signal = AbortSignal.timeout(2000);
  while (app.withDatabase(db => db.prepare("SELECT 1 FROM files WHERE id = ?").get(old.id))) {
    await pause(10, undefined, { signal });
  }
  await assert.rejects(readFile(stored), { code: "ENOENT" });
  expectError(await app.call(old.url, "GET", undefined, owner.cookie), 404, "not_found");
  assert.equal((await app.call(recent.url, "GET", undefined, owner.cookie)).status, 200);
  assert.equal((await app.call(sent.url, "GET", undefined, owner.cookie)).status, 200);
});

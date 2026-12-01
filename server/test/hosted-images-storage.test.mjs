import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdtemp, readdir, rm, stat } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { buffer, text } from "node:stream/consumers";
import { test } from "node:test";
import { readConfig } from "../src/hosted/config.mjs";
import { signS3Request } from "../src/hosted/s3.mjs";
import { createStorage, StorageStartupError } from "../src/hosted/storage.mjs";
import { hosted, testSecret } from "./hosted-helpers.mjs";

const key = "rooms/room-123/file-456";
const bytes = Buffer.from("GIF89a");

test("本地存储按约定路径和权限写入，流式读回并幂等删除", async t => {
  const dataDir = await mkdtemp(join(tmpdir(), "cocraft-images-storage-"));
  t.after(() => rm(dataDir, { recursive: true, force: true }));
  const config = readConfig({ WE_FAMILY_DATA_DIR: dataDir, WE_FAMILY_SECRET: testSecret });
  const storage = await createStorage(config);
  await storage.put(key, bytes, "image/gif");
  const directory = join(dataDir, "files/ro/rooms/room-123");
  assert.deepEqual(await readdir(directory), ["file-456"]);
  assert.equal((await stat(join(directory, "file-456"))).mode & 0o777, 0o600);
  const item = await storage.get(key);
  assert.equal(item.size, bytes.length);
  assert.equal(item.mediaType, "image/gif");
  assert.equal(await text(item.stream), "GIF89a");
  await storage.delete(key);
  await storage.delete(key);
  await assert.rejects(storage.get(key), { code: "not_found" });
});

test("SigV4 与 AWS 文档的 GET Object 和 PUT Object 向量一致", () => {
  // https://docs.aws.amazon.com/AmazonS3/latest/developerguide/sig-v4-header-based-auth.html
  const example = {
    host: "examplebucket.s3.amazonaws.com",
    accessKey: "AKIAIOSFODNN7EXAMPLE", secretKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1", time: new Date("2013-05-24T00:00:00Z"),
  };
  const get = signS3Request({ ...example, method: "GET", path: "/test.txt", headers: { Range: "bytes=0-9" } });
  const put = signS3Request({
    ...example, method: "PUT", path: "/test%24file.text", body: "Welcome to Amazon S3.",
    headers: { Date: "Fri, 24 May 2013 00:00:00 GMT", "x-amz-storage-class": "REDUCED_REDUNDANCY" },
  });
  const prefix = `AWS4-HMAC-SHA256 Credential=${example.accessKey}/20130524/us-east-1/s3/aws4_request`;
  assert.equal(get.authorization, prefix + ",SignedHeaders=host;range;x-amz-content-sha256;x-amz-date"
    + ",Signature=f0e8bdb87c964420e857bd35b5d6ed310bd44f0170aba48dd91039c6036bdb41");
  assert.equal(put.authorization, prefix + ",SignedHeaders=date;host;x-amz-content-sha256;x-amz-date;x-amz-storage-class"
    + ",Signature=98ad721746da40c64f1a55b78f14c238d841ea1380cd77a1b5971af0ece108bd");
});

test("S3 使用路径式签名请求检查桶、读写和删除，启动错误不含凭据", async t => {
  const accessKey = "fake-access";
  const secretKey = "fake-secret-key";
  const region = "us-east-1";
  const requests = [];
  const objects = new Map();
  let headStatus = 200;
  const server = createServer(async (req, res) => {
    const body = await buffer(req);
    const { method, headers, url: path } = req;
    requests.push([method, path]);
    const stamp = headers["x-amz-date"];
    const time = new Date(stamp.replace(/^(....)(..)(..)T(..)(..)(..)Z$/, "$1-$2-$3T$4:$5:$6Z"));
    const expected = signS3Request({
      method, path, host: headers.host, body, time, region, accessKey, secretKey,
      headers: method === "PUT" ? { "content-type": headers["content-type"] } : {},
    });
    if (expected.authorization !== headers.authorization || expected["x-amz-content-sha256"] !== headers["x-amz-content-sha256"]) {
      return res.writeHead(403).end();
    }
    if (method === "HEAD") return res.writeHead(headStatus).end();
    if (method === "PUT") {
      objects.set(path, { body, type: headers["content-type"] });
      return res.writeHead(200).end();
    }
    if (method === "DELETE") {
      objects.delete(path);
      return res.writeHead(204).end();
    }
    const object = objects.get(path);
    if (!object) return res.writeHead(404).end("NoSuchKey");
    res.writeHead(200, { "Content-Length": object.body.length, "Content-Type": object.type }).end(object.body);
  });
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const config = readConfig({
    WE_FAMILY_SECRET: testSecret, WE_FAMILY_STORAGE: "s3",
    WE_FAMILY_S3_ENDPOINT: `http://127.0.0.1:${server.address().port}`,
    WE_FAMILY_S3_BUCKET: "cocraft", WE_FAMILY_S3_ACCESS_KEY: accessKey, WE_FAMILY_S3_SECRET_KEY: secretKey,
  });
  const storage = await createStorage(config);
  const specialKey = key + "$照片";
  await storage.put(specialKey, bytes, "image/gif");
  const item = await storage.get(specialKey);
  assert.equal(item.size, bytes.length);
  assert.equal(item.mediaType, "image/gif");
  assert.deepEqual(await buffer(item.stream), bytes);
  await storage.delete(specialKey);
  await assert.rejects(storage.get(specialKey), { code: "not_found" });
  const path = "/cocraft/rooms/room-123/file-456%24%E7%85%A7%E7%89%87";
  assert.deepEqual(requests, [["HEAD", "/cocraft"], ["PUT", path], ["GET", path], ["DELETE", path], ["GET", path]]);

  headStatus = 403;
  await assert.rejects(createStorage(config), error => {
    assert.ok(error instanceof StorageStartupError);
    assert.match(error.message, /存储桶拒绝访问/);
    assert.ok(!error.message.includes(accessKey) && !error.message.includes(secretKey));
    return true;
  });
  headStatus = 404;
  await assert.rejects(createStorage(config), { message: /存储桶不存在/ });
  const app = await hosted(t, {
    WE_FAMILY_STORAGE: "s3", WE_FAMILY_S3_ENDPOINT: config.storage.endpoint, WE_FAMILY_S3_BUCKET: "cocraft",
    WE_FAMILY_S3_ACCESS_KEY: accessKey, WE_FAMILY_S3_SECRET_KEY: secretKey,
  });
  await assert.rejects(app.start(), { message: /无法启动 Hosted 服务，S3 存储桶不存在/ });
  assert.ok(!app.stderr.includes(accessKey) && !app.stderr.includes(secretKey));
  assert.ok(!app.output.some(line => line.includes("已启动")));
});

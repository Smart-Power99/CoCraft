import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { createRoom, expectError, hosted, password, sourceEntry } from "./hosted-helpers.mjs";

const execute = promisify(execFile);

test("管理命令在线备份 SQLite、拒绝覆盖旧备份，并重置密码和会话", { timeout: 15_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup("Team");
  const room = await createRoom(app, owner, "备份中的房间");
  const live = await app.events(room + "/events?after=1", owner.cookie);
  assert.deepEqual(await live.next(), { retry: 3000 });
  assert.equal((await live.next()).event, "auto");
  const admin = (...args) => execute(process.execPath, [sourceEntry, "admin", ...args], { env: app.env, timeout: 5000 });
  const target = join(dirname(app.database), "backup.sqlite");
  assert.match((await admin("backup", target)).stdout, /已备份到/);
  const data = await readFile(target);
  assert.equal((await stat(target)).mode & 0o077, 0);
  const db = new DatabaseSync(target, { readOnly: true });
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.equal(db.prepare("SELECT name FROM rooms").get().name, "备份中的房间");
  assert.equal(db.prepare("SELECT count(*) AS count FROM sessions").get().count, 1);
  db.close();
  await assert.rejects(admin("backup", target), /备份文件已存在/);
  assert.deepEqual(await readFile(target), data);

  const { stdout } = await admin("reset-password", "ＴＥＡＭ");
  const reset = stdout.match(/新密码：([A-Za-z0-9_-]{32})/)?.[1];
  assert.ok(reset);
  expectError(await app.call("/api/me", "GET", undefined, owner.cookie), 401, "unauthenticated");
  expectError(await app.call("/api/session", "POST", { nickname: "team", password }), 401, "bad_credentials");
  const relogin = await app.call("/api/session", "POST", { nickname: "team", password: reset });
  assert.equal(relogin.status, 200);
  assert.equal((await app.call(room, "PATCH", { name: "重置密码后的房间" }, relogin.cookie)).status, 200);
  assert.equal(await live.next(), null);
});

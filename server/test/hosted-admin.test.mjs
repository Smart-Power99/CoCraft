import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile, stat } from "node:fs/promises";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import { promisify } from "node:util";
import { bounded, createRoom, expectError, hosted, password, sourceEntry } from "./hosted-helpers.mjs";

import { fakeUpstream } from "./hosted-upstream.mjs";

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

test("M2-22 管理命令先完成可读取的保护性备份，再压缩旧 Run", { timeout: 15_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1" });
  await app.start();
  const owner = await app.setup();
  const sessionId = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat.id;
  const result = await app.call("/api/agent/runs", "POST", { sessionId, clientId: "admin-retention", text: "保留正文" }, owner.cookie);
  assert.equal(result.status, 202, JSON.stringify(result.data));
  const model = await upstream.next();
  model.write("完整答复"); model.done();
  const { runId, aiMessageId } = result.data;
  const messagePath = "/api/rooms/" + sessionId + "/messages/" + aiMessageId;
  await bounded((async () => {
    while ((await app.call(messagePath, "GET", undefined, owner.cookie)).data.message?.status !== "done") await delay(20);
  })(), "未投影终态");
  const countEvents = db => db.prepare("SELECT count(*) AS n FROM agent_events WHERE run_id=?").get(runId).n;
  const count = app.withDatabase(db => {
    db.prepare("UPDATE agent_runs SET updated_at='2000-01-01T00:00:00.000Z' WHERE id=?").run(runId);
    return countEvents(db);
  });
  assert.ok(count > 1);
  const admin = (action, target) => execute(process.execPath, [sourceEntry, "admin", action, target], { env: app.env, timeout: 5000 });
  const existing = join(dirname(app.database), "backed-up.sqlite");
  await admin("backup", existing);
  await assert.rejects(admin("compact-run-events", existing), /备份文件已存在/);
  assert.equal(app.withDatabase(countEvents), count);
  const target = join(dirname(app.database), "before-compaction.sqlite");
  const { stdout } = await admin("compact-run-events", target);
  assert.match(stdout, /已备份到.*before-compaction.sqlite\n\{"runs":1,/);
  assert.equal(app.withDatabase(countEvents), 1);
  const backup = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(backup.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(countEvents(backup), count);
    assert.equal(backup.prepare("SELECT text FROM messages WHERE id=?").get(aiMessageId).text, "完整答复");
  } finally {
    backup.close();
  }
  assert.equal((await app.call(messagePath, "GET", undefined, owner.cookie)).data.message.text, "完整答复");
});

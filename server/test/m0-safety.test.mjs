import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { promisify } from "node:util";
import { assertLegacyExecution, harnessEnabled } from "../src/shared/env.mjs";
import { backupDatabase } from "../src/shared/sqlite-backup.mjs";
import { createStore } from "../src/local/store.mjs";
import { createRoom, hosted, sourceEntry } from "./hosted-helpers.mjs";

const execute = promisify(execFile);

async function temporary(t) {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-m0-safety-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  return directory;
}

test("M1 开关默认保留旧链路，Hosted显式启用，Local继续拒绝，非法值不回显且不建库", async t => {
  assert.doesNotThrow(() => assertLegacyExecution({}));
  assert.doesNotThrow(() => assertLegacyExecution({ HARNESS_ENABLED: "0" }));
  assert.throws(() => assertLegacyExecution({ HARNESS_ENABLED: "1" }), /尚不可用/);
  assert.equal(harnessEnabled({}), false);
  assert.equal(harnessEnabled({ HARNESS_ENABLED: "1" }), true);
  assert.throws(() => assertLegacyExecution({ HARNESS_ENABLED: "private-invalid-value" }), error => {
    assert.match(error.message, /只接受 0 或 1/);
    assert.doesNotMatch(error.message, /private-invalid-value/);
    return true;
  });
  const directory = await temporary(t);
  for (const mode of ["hosted", "local"]) {
    const dataDir = join(directory, mode);
    await assert.rejects(execute(process.execPath, [sourceEntry], {
      env: { ...process.env, HARNESS_ENABLED: mode === "local" ? "1" : "invalid-private-value", COCRAFT_MODE: mode, COCRAFT_DATA_DIR: dataDir },
      timeout: 5000,
    }), error => {
      assert.match(error.stderr, mode === "local" ? /HARNESS_ENABLED=1 尚不可用/ : /HARNESS_ENABLED 只接受/);
      assert.doesNotMatch(error.stderr, /invalid-private-value/);
      return true;
    });
    assert.equal(existsSync(dataDir), false, "拒绝必须早于创建或迁移数据库");
  }
  const app = await hosted(t, { HARNESS_ENABLED: "1" });
  await app.start();
  app.withDatabase(db => {
    assert.equal(db.prepare("SELECT max(version) AS version FROM harness_migrations").get().version, 5);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 10);
  });
  await app.stop();
  app.env.HARNESS_ENABLED = "0";
  await app.start();
  assert.equal((await app.call("/api/health")).status, 200);
  const dev = await hosted(t, { HARNESS_ENABLED: "1" }, new URL("../scripts/dev-hosted.mjs", import.meta.url).pathname);
  await dev.start();
  assert.equal((await dev.call("/api/health")).status, 200);
  dev.withDatabase(db => assert.equal(db.prepare("SELECT max(version) AS version FROM harness_migrations").get().version, 5));
});

test("M0 原生备份包含未 checkpoint 的 WAL，保留版本与 rowid，拒绝覆盖并恢复 Local 历史", async t => {
  const directory = await temporary(t);
  const source = join(directory, "wal.sqlite");
  const target = join(directory, "snapshot.sqlite");
  const db = new DatabaseSync(source);
  try {
    db.exec(`PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;
      PRAGMA user_version=99; CREATE TABLE marker (value TEXT);
      INSERT INTO marker(rowid,value) VALUES (2,'old'),(7,'new');`);
    assert.ok((await stat(source + "-wal")).size > 0);
    assert.equal(await backupDatabase(source, target), target);
    const snapshot = new DatabaseSync(target, { readOnly: true });
    try {
      assert.equal(snapshot.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
      assert.deepEqual(snapshot.prepare("PRAGMA foreign_key_check").all(), []);
      assert.equal(snapshot.prepare("PRAGMA user_version").get().user_version, 99);
      assert.deepEqual(snapshot.prepare("SELECT rowid,value FROM marker ORDER BY rowid").all().map(row => ({ ...row })), [
        { rowid: 2, value: "old" }, { rowid: 7, value: "new" },
      ]);
    } finally { snapshot.close(); }
    const bytes = await readFile(target);
    await assert.rejects(backupDatabase(source, target), { code: "EEXIST" });
    await assert.rejects(backupDatabase(source, source), { code: "EEXIST" });
    assert.deepEqual(await readFile(target), bytes);
    assert.equal((await stat(target)).mode & 0o077, 0);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 99);
    assert.equal(db.prepare("SELECT count(*) AS count FROM marker").get().count, 2);
  } finally { db.close(); }
  await assert.rejects(backupDatabase(join(directory, "missing.sqlite"), join(directory, "unused.sqlite")));
  assert.equal(existsSync(join(directory, "missing.sqlite")), false);
  assert.equal(existsSync(join(directory, "unused.sqlite")), false);
  const corrupt = join(directory, "corrupt.sqlite");
  await copyFile(new URL("./fixtures/hosted-images/picture.png", import.meta.url), corrupt);
  const incomplete = join(directory, "incomplete.sqlite");
  await assert.rejects(backupDatabase(corrupt, incomplete));
  assert.equal(existsSync(incomplete), false, "失败时不能遗留看似成功的备份");

  const local = createStore(join(directory, "local"));
  let thread;
  try {
    thread = local.createThread();
    local.saveMessage(thread.id, { id: "m0-input", role: "user", parts: [{ type: "text", text: "共同建造" }] });
    local.saveMessage(thread.id, { id: "m0-output", role: "assistant", parts: [{ type: "text", text: "已生成" }] });
    await backupDatabase(join(directory, "local/workspace.sqlite"), join(directory, "local-backup.sqlite"));
  } finally { local.close(); }
  const restoreDir = join(directory, "restored-local");
  await mkdir(restoreDir);
  await copyFile(join(directory, "local-backup.sqlite"), join(restoreDir, "workspace.sqlite"));
  const restored = createStore(restoreDir);
  try { assert.deepEqual(restored.messages(thread.id).map(message => message.id), ["m0-input", "m0-output"]); }
  finally { restored.close(); }
});

test("M0 管理备份不迁移旧 schema，Harness 开关不阻挡备份，通用脚本输出可恢复", async t => {
  const directory = await temporary(t);
  const source = join(directory, "hosted.sqlite");
  const legacy = new DatabaseSync(source);
  legacy.exec("PRAGMA user_version=6; CREATE TABLE old_record(id TEXT PRIMARY KEY); INSERT INTO old_record VALUES ('retained');");
  legacy.close();
  const bytes = await readFile(source);
  const target = join(directory, "before-upgrade.sqlite");
  const result = await execute(process.execPath, [sourceEntry, "admin", "backup", target], {
    env: { ...process.env, COCRAFT_DATA_DIR: directory, HARNESS_ENABLED: "1" }, timeout: 5000,
  });
  assert.match(result.stdout, /已备份到/);
  assert.deepEqual(await readFile(source), bytes);
  const db = new DatabaseSync(target, { readOnly: true });
  try {
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 6);
    assert.equal(db.prepare("SELECT id FROM old_record").get().id, "retained");
  } finally { db.close(); }
  const script = new URL("../../scripts/backup-database.mjs", import.meta.url).pathname;
  const scripted = join(directory, "scripted.sqlite");
  assert.match((await execute(process.execPath, [script, source, scripted], { timeout: 5000 })).stdout, /已备份到/);
  const saved = await readFile(scripted);
  await assert.rejects(execute(process.execPath, [script, source, scripted]), /备份文件已存在/);
  assert.deepEqual(await readFile(scripted), saved);
});

test("M0 Hosted 在线快照恢复到新目录，原会话、成员和采用版本可继续读取", { timeout: 15_000 }, async t => {
  const original = await hosted(t);
  await original.start();
  const owner = await original.setup("恢复验收");
  const room = await createRoom(original, owner, "备份恢复房间");
  await original.call(room + "/workbench", "POST", {}, owner.cookie);
  const publication = await original.call(room + "/works", "POST", {
    clientId: "backup-version", text: "# 保留的作品\n\n共同成果",
  }, owner.cookie);
  assert.equal(publication.status, 201);
  const version = publication.data.id;
  assert.equal((await original.call(room + "/confirmations", "POST", { messageId: version, expectedHeadVersionId: null, clientId: "backup-adopt-root" }, owner.cookie)).status, 204);
  const backupFile = join(dirname(original.database), "restore-point.sqlite");
  await backupDatabase(original.database, backupFile);
  const recovered = await hosted(t);
  await mkdir(dirname(recovered.database));
  await copyFile(backupFile, recovered.database);
  await recovered.start();
  const read = await recovered.call(room + "/works/" + version, "GET", undefined, owner.cookie);
  assert.equal(read.status, 200);
  assert.equal(read.data.text, "# 保留的作品\n\n共同成果");
  assert.equal(read.data.adopted, true);
  const membership = await recovered.call(room, "GET", undefined, owner.cookie);
  assert.equal(membership.status, 200);
  assert.equal(membership.data.role, "owner");
  recovered.withDatabase(db => {
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  });
});

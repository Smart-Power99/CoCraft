import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { copyFile, cp, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { createProjection, replayEvents } from "../src/harness/events/reducer.mjs";
import { migrateHarness } from "../src/harness/persistence/migrations.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { backupDatabase } from "../src/shared/sqlite-backup.mjs";
import { adopt, bounded, createRoom, hosted } from "./hosted-helpers.mjs";
import { changeTime, connect, eventFor, newRun } from "./harness-storage-fixtures.mjs";

test("M0-26 事务中途强杀测试进程，重开库仅有已提交前缀，检查完整性后可安全重试", { timeout: 12_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-crash-recovery-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, "harness.sqlite");
  let db = connect(filename);
  const source = (await createSQLiteRepositories(db, { authorize: () => true }).runs.create(newRun())).run;
  db.close();
  const child = fork(new URL("./harness-crash-worker.mjs", import.meta.url), [filename, source.id], { stdio: ["ignore", "ignore", "pipe", "ipc"] });
  const exited = once(child, "exit");
  t.after(async () => { if (child.exitCode === null && child.signalCode === null) child.kill(); await exited; });
  const [exitCode, signal] = await bounded(exited, "事务中断测试超时");
  assert.equal(exitCode, null);
  assert.equal(signal, "SIGKILL");
  db = connect(filename);
  t.after(() => db.close());
  // The crashing process owned this test-only SQL function. Remove its fixture
  // trigger before preparing writes on a new connection; business rows stay intact.
  db.exec("DROP TRIGGER crash_commit;");
  const repository = createSQLiteRepositories(db, { authorize: () => true });
  assert.deepEqual(await repository.runs.get({ runId: source.id }), source);
  const frames = await repository.events.read({ runId: source.id, afterSeq: 0, limit: 500 });
  assert.equal(frames.length, 1);
  assert.equal(replayEvents(createProjection(source), frames).status, "CREATED");
  assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
  const next = transitionRun(source, { type: "queue", expectedVersion: source.version }, { now: changeTime });
  const committed = await repository.runs.commit(next, source.version, eventFor(next, "run.queued", { status: "QUEUED" }));
  assert.equal(committed.lastEventSeq, 2);
});

test("M0-26 非空Hosted副本升级、业务/图片/Harness备份恢复与禁用态回退，原库保留", { timeout: 20_000 }, async t => {
  const app = await hosted(t);
  await app.start();
  const owner = await app.setup("恢复房主");
  const room = await createRoom(app, owner, "恢复共创房间");
  const workbench = (await app.call(room + "/workbench", "POST", {}, owner.cookie)).data.chat.id;
  const originalWork = await app.call(room + "/works", "POST", { clientId: "recovery-work", text: "# 恢复作品\n\n共同成果" }, owner.cookie);
  assert.equal(originalWork.status, 201);
  const versionId = originalWork.data.id;
  assert.equal((await app.call(room + "/confirmations", "POST", { messageId: versionId, expectedHeadVersionId: null, clientId: "recovery-adopt-root" }, owner.cookie)).status, 204);
  const bytes = await readFile(new URL("./fixtures/hosted-images/picture.png", import.meta.url));
  const upload = await fetch(app.address + room + "/uploads", { method: "POST", body: bytes,
    headers: { Origin: app.address, Cookie: owner.cookie, "Content-Type": "image/png" }, signal: AbortSignal.timeout(5000) });
  assert.equal(upload.status, 201);
  const file = (await upload.json()).file;
  assert.equal((await app.call(room + "/messages", "POST", { clientId: "recovery-image", text: "共享素材", attachments: [file.id] }, owner.cookie)).status, 201);
  await app.stop();
  const dataDir = dirname(app.database);
  const before = join(dataDir, "before-harness.sqlite");
  await backupDatabase(app.database, before);
  const oldBytes = await readFile(before);
  const staged = join(dataDir, "staged.sqlite");
  await copyFile(before, staged);
  const db = new DatabaseSync(staged);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA wal_autocheckpoint=0;");
  migrateHarness(db);
  const repository = createSQLiteRepositories(db, { authorize: access => access.actorId === owner.data.me.id });
  let run = (await repository.runs.create(newRun({ actorId: owner.data.me.id, sessionId: workbench, text: "恢复Run输入" }))).run;
  async function state(type, command = {}, context = {}, checkpoint) {
    const next = transitionRun(run, { type, expectedVersion: run.version, ...command }, { now: changeTime, ...context });
    const typeName = { queue: "run.queued", start: "run.started", suspend: "run.suspended" }[type];
    run = await repository.runs.commit(next, run.version, eventFor(next, typeName, { status: next.status,
      ...(next.suspension && { suspension: next.suspension }) }), checkpoint);
  }
  await state("queue"); await state("start");
  const messageId = randomUUID();
  for (const [type, payload] of [["message.started", { messageId }], ["message.delta", { messageId, field: "text", text: "已提交正文" }],
    ["usage.updated", { usage: { estimated: false, inputTokens: 12, outputTokens: 4 } }]]) {
    const next = { ...run, version: run.version + 1, updatedAt: changeTime, ...(type === "usage.updated" && { usage: payload.usage }) };
    run = await repository.runs.commit(next, run.version, eventFor(next, type, payload));
  }
  const suspension = { id: randomUUID(), checkpointVersion: 0, reason: "retry", retryAt: changeTime };
  const checkpoint = { schemaVersion: 1, runId: run.id, version: 0, lastEventSeq: run.lastEventSeq, phase: "suspended",
    messages: [run.input.message, { text: "已提交正文" }], pendingToolCallIds: [], createdAt: changeTime };
  await state("suspend", { suspension }, { checkpoint }, checkpoint);
  const frames = await repository.events.read({ runId: run.id, afterSeq: 0, limit: 500 });
  const projection = replayEvents(createProjection(run), frames);
  const after = join(dataDir, "after-harness.sqlite");
  await backupDatabase(staged, after);
  db.close();
  assert.deepEqual(await readFile(before), oldBytes, "迁移只作用于副本");
  const restored = await hosted(t);
  await mkdir(dirname(restored.database));
  await copyFile(after, restored.database);
  await cp(join(dataDir, "files"), join(dirname(restored.database), "files"), { recursive: true });
  restored.env.HARNESS_ENABLED = "1";
  await restored.start();
  restored.withDatabase(db => assert.deepEqual(JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE id=?").get(run.id).data), run,
    "启用不自动执行或恢复既有Run"));
  await restored.stop();
  restored.env.HARNESS_ENABLED = "0";
  await restored.start();
  const read = await restored.call(room + "/works/" + versionId, "GET", undefined, owner.cookie);
  assert.equal(read.status, 200);
  assert.equal(read.data.adopted, true);
  assert.equal(read.data.text, "# 恢复作品\n\n共同成果");
  const image = await fetch(restored.address + file.url, { headers: { Cookie: owner.cookie }, signal: AbortSignal.timeout(5000) });
  assert.equal(image.status, 200);
  assert.deepEqual(Buffer.from(await image.arrayBuffer()), bytes);
  const recoveredDB = new DatabaseSync(restored.database);
  t.after(() => recoveredDB.close());
  recoveredDB.exec("PRAGMA foreign_keys=ON;");
  const recovered = createSQLiteRepositories(recoveredDB, { authorize: access => access.actorId === owner.data.me.id });
  assert.deepEqual(await recovered.runs.get({ runId: run.id }), run);
  assert.deepEqual(await recovered.events.read({ runId: run.id, afterSeq: 0, limit: 500 }), frames);
  assert.deepEqual(replayEvents(createProjection(run), frames), projection);
  assert.equal((await recovered.checkpoints.get({ runId: run.id })).messages[1].text, "已提交正文");
  assert.equal(recoveredDB.prepare("PRAGMA user_version").get().user_version, 10);
  assert.equal(recoveredDB.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  assert.deepEqual(recoveredDB.prepare("PRAGMA foreign_key_check").all(), []);
  const rollback = await hosted(t);
  await mkdir(dirname(rollback.database));
  await copyFile(before, rollback.database);
  await cp(join(dataDir, "files"), join(dirname(rollback.database), "files"), { recursive: true });
  await rollback.start();
  assert.equal((await rollback.call(room + "/works/" + versionId, "GET", undefined, owner.cookie)).status, 200);
  assert.equal(rollback.withDatabase(connection => connection.prepare("SELECT count(*) AS n FROM sqlite_master WHERE name='agent_runs'").get().n), 0);
});

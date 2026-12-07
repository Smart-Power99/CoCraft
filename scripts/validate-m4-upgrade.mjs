// Run from the CoCraft repository root with dependencies already installed.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { createRoom, hosted } from "../server/test/hosted-helpers.mjs";
import { fakeUpstream } from "../server/test/hosted-upstream.mjs";

const baseline = "aa6df4422c70678cadc153b6073588369d411cda";
const runs = "/api/agent/runs";

async function waitFor(check) {
  for (let i = 0; i < 150; i++) {
    const result = await check();
    if (result) return result;
    await delay(25);
  }
  assert.fail("等待状态超时");
}

test("M3 非空 SQLite、活动 v4 Checkpoint、版本升级、关闭态回退及备份恢复", { timeout: 25_000 }, async t => {
  const directory = await mkdtemp(join(tmpdir(), "cocraft-m4-upgrade-"));
  // Hosted processes close before the parent test removes their archived executable.
  const archived = join(directory, "baseline");
  await mkdir(archived);
  t.after(async () => rm(directory, { recursive: true, force: true, maxRetries: 2 }));
  const tar = execFileSync("git", ["archive", baseline, "server/src", "server/test/m2-recovery-entry.mjs"], { maxBuffer: 8 * 1024 * 1024 });
  execFileSync("tar", ["-x", "-C", archived], { input: tar });
  await symlink(resolve("server/node_modules"), join(archived, "server/node_modules"), "dir");
  const oldEntry = join(archived, "server/src/index.mjs");
  const crashEntry = join(archived, "server/test/m2-recovery-entry.mjs");
  const crash = (await readFile(crashEntry, "utf8")).replace("ORDER BY e.rowid DESC",
    "JOIN agent_runs r ON r.id=c.run_id AND r.status='RUNNING' ORDER BY e.rowid DESC");
  await writeFile(crashEntry, crash);

  const gateway = await fakeUpstream(t);
  const env = { ...gateway.env, HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" };
  const old = await hosted(t, env, oldEntry);
  const skillDir = join(old.skillsDir, "planning");
  await mkdir(skillDir);
  await writeFile(join(skillDir, "SKILL.md"), "---\nname: planning\ndescription: 规划\n---\n原版本技能。");
  await old.start();
  const user = await old.setup();
  const room = await createRoom(old, user);
  assert.equal((await old.call(room + "/workbench", "POST", {}, user.cookie)).status, 200);
  const work = await old.call(room + "/works", "POST", { clientId: "upgrade-old-work", text: "# 历史展厅内容" }, user.cookie);
  assert.equal(work.status, 201);
  assert.equal((await old.call(room + "/confirmations", "POST", { messageId: work.data.id }, user.cookie)).status, 204);
  const chat = (await old.call("/api/me/chats", "POST", {}, user.cookie)).data.chat.id;
  const submit = async (app, clientId, text, skill) => {
    const result = await app.call(runs, "POST", { sessionId: chat, clientId, text, skill }, user.cookie);
    assert.equal(result.status, 202, JSON.stringify(result.data));
    return result.data.runId;
  };
  const getRun = async (app, id) => (await app.call(runs + "/" + id, "GET", undefined, user.cookie)).data.run;
  const completed = (app, id) => waitFor(async () => {
    const run = await getRun(app, id);
    if (run.status === "FAILED") assert.fail(JSON.stringify(run));
    return run.status === "COMPLETED" && run;
  });
  const first = await submit(old, "upgrade-old-done", "已有历史对话", "none");
  const firstModel = await gateway.next();
  firstModel.write("原来已完成"); firstModel.done();
  const saved = await completed(old, first);
  await old.stop();

  const backup = join(directory, "m3-before-upgrade.sqlite");
  old.withDatabase(db => {
    assert.equal(db.prepare("SELECT max(version) AS v FROM harness_migrations").get().v, 4);
    db.prepare("VACUUM INTO ?").run(backup);
  });
  const sameData = { COCRAFT_DATA_DIR: dirname(old.database), COCRAFT_SKILLS_DIR: old.skillsDir };
  const original = await hosted(t, { ...env, ...sameData, COCRAFT_TEST_RECOVERY_POINT: "after-model" }, crashEntry);
  await original.start();
  const active = await submit(original, "upgrade-active-run", "继续规划", "auto");
  (await gateway.next()).tools(["load_skill", { slug: "planning" }]);
  const marker = join(dirname(old.database), "m2-test-commit-kill");
  assert.equal(await waitFor(() => readFile(marker, "utf8").catch(error => {
    if (error.code !== "ENOENT") throw error;
  })), active);
  await original.stop("SIGKILL");
  old.withDatabase(db => db.prepare("UPDATE agent_run_queue SET lease_until=? WHERE run_id=?").run(Date.now() - 1, active));

  const upgraded = await hosted(t, { ...env, ...sameData });
  await upgraded.start();
  const continuation = await gateway.next();
  assert.match(continuation.body.messages.find(message => message.role === "tool").content, /原版本技能/);
  continuation.write("升级后接续"); continuation.done();
  await completed(upgraded, active);
  assert.equal(gateway.requestCount, 3);
  assert.equal((await getRun(upgraded, first)).lastEventSeq, saved.lastEventSeq);
  const search = await upgraded.call(room + "/context/search?kind=works&q=" + encodeURIComponent("历史展厅"), "GET", undefined, user.cookie);
  assert.equal(search.data.matches[0].id, work.data.id);
  old.withDatabase(db => {
    assert.equal(db.prepare("SELECT max(version) AS v FROM harness_migrations").get().v, 5);
    assert.equal(db.prepare("PRAGMA user_version").get().user_version, 10);
    assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(), []);
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
  });
  await upgraded.stop();

  const disabled = await hosted(t, { ...sameData, HARNESS_ENABLED: "0" }, oldEntry);
  await disabled.start();
  const history = await disabled.call("/api/rooms/" + chat + "/messages", "GET", undefined, user.cookie);
  assert.ok(history.data.messages.some(message => message.text === "升级后接续"));
  assert.equal((await disabled.call(room + "/progress", "GET", undefined, user.cookie)).status, 404);
  await disabled.stop();
  await upgraded.start();
  assert.equal((await getRun(upgraded, active)).status, "COMPLETED");
  await upgraded.stop();

  const restored = join(directory, "restored");
  await mkdir(restored);
  await copyFile(backup, join(restored, "hosted.sqlite"));
  const previous = await hosted(t, { ...env, COCRAFT_DATA_DIR: restored }, oldEntry);
  await previous.start();
  assert.equal((await getRun(previous, first)).lastEventSeq, saved.lastEventSeq);
  assert.equal((await previous.call(runs + "/" + active, "GET", undefined, user.cookie)).status, 404);
  await previous.stop();
});

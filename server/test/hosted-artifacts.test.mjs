import assert from "node:assert/strict";
import { test } from "node:test";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";

function success(result, status = 200) {
  assert.equal(result.status, status, JSON.stringify(result.data));
  return result.data;
}

async function roomFixture(t, env) {
  const app = await hosted(t, env);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const call = (path, method, body, person = owner) => app.call(path, method, body, person.cookie);
  const join = async (name, role = "editor", target = room) =>
    register(app, await createInvite(app, target, owner, role), name);
  const create = async (title = "活动方案") => {
    const { artifact, proposal } = success(await call(room + "/artifacts", "POST", { title, source: "empty" }), 201);
    assert.equal(proposal, null);
    return { artifact, path: "/api/artifacts/" + artifact.id };
  };
  return { app, owner, room, call, join, create };
}

test("作品新建、改名、版本分页、回退与可重放的时间线", { timeout: 12_000 }, async t => {
  const { app, owner, room, call, create } = await roomFixture(t);
  const list = room + "/artifacts";
  assert.deepEqual(success(await call(list)), { artifacts: [] });
  expectError(await call(list, "POST", { title: "聊天整理", source: "chat" }), 501, "not_implemented");
  expectError(await call(list, "POST", { title: "   ", source: "empty" }), 400, "invalid_input");
  assert.deepEqual(success(await call(list)), { artifacts: [] });

  const stream = await app.events(room + "/events?after=1", owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const { artifact, path } = await create("  活动方案  ");
  const { id, createdBy } = artifact;
  assert.equal(artifact.title, "活动方案");
  assert.equal(artifact.kind, "doc");
  assert.deepEqual(createdBy, { id: owner.data.me.id, name: owner.data.me.name });
  assert.deepEqual(success(await call(list)), { artifacts: [artifact] });
  const created = await stream.next();
  assert.equal(created.id, 2);
  assert.equal(created.event, "message");
  assert.equal(created.data.event, "artifact.created");
  assert.deepEqual(created.data.data, { artifact, by: createdBy });

  const detail = success(await call(path));
  const { head: v1 } = detail;
  assert.deepEqual(detail, { artifact, head: v1, myDraft: null, drafts: [], proposals: [], presence: [], role: "owner" });
  assert.equal(v1.id, artifact.head.id);
  assert.equal(v1.parentId, null);
  assert.deepEqual(v1.stats, { added: 1, removed: 0, changed: 0 });
  assert.equal(v1.blocks.length, 1);
  const [heading] = v1.blocks;
  assert.match(heading.id, /^[a-z0-9]{8}$/i);
  assert.equal(heading.type, "heading");
  assert.equal(heading.text, "# 活动方案");
  assert.deepEqual(success(await call(path + "/diff?to=v1")), {
    from: null, entries: [{ id: heading.id, status: "added", from: null, to: heading }], stats: v1.stats,
  });

  const { artifact: renamed } = success(await call(path, "PATCH", { title: "新活动方案" }));
  const version = await stream.next();
  assert.equal(version.id, 3);
  assert.equal(version.data.event, "artifact.version");
  assert.deepEqual(version.data.data, {
    artifactId: id, versionId: renamed.head.id, n: 2, message: "修改了标题", by: createdBy, authorKind: "user",
    stats: { added: 0, removed: 0, changed: 0 }, merged: false,
  });
  const { version: v2 } = success(await call(path + "/versions/2"));
  assert.equal(v2.parentId, v1.id);
  assert.equal(v2.title, "新活动方案");
  assert.deepEqual(v2.blocks, v1.blocks);
  assert.deepEqual(success(await call(path, "PATCH", { title: " 新活动方案 " })), { artifact: renamed });

  const reverted = success(await call(path + "/revert", "POST", { n: 1 }), 201).version;
  assert.equal(reverted.n, 3);
  assert.equal(reverted.parentId, v2.id);
  assert.equal(reverted.revertedFrom, 1);
  assert.equal(reverted.message, "回到 v1");
  assert.equal(reverted.title, v1.title);
  const revertFrame = await stream.next();
  assert.equal(revertFrame.id, 4);
  assert.equal(revertFrame.data.event, "artifact.reverted");
  assert.deepEqual(revertFrame.data.data, { artifactId: id, versionId: reverted.id, n: 3, toN: 1, by: createdBy });
  assert.deepEqual(success(await call(path + "/blame")), {
    n: 3, blocks: [{ id: heading.id, author: createdBy, authorKind: "user", n: 1, at: v1.createdAt }],
  });

  const page = success(await call(path + "/versions?limit=2"));
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.versions.map(({ n }) => n), [3, 2]);
  assert.deepEqual(page.versions[0], reverted);
  assert.ok(page.versions.every(item => !Object.hasOwn(item, "blocks")));
  const older = success(await call(path + "/versions?before=2"));
  assert.equal(older.hasMore, false);
  assert.deepEqual(older.versions.map(({ n }) => n), [1]);
  expectError(await call(path + "/versions/4"), 404, "not_found");
  expectError(await call(path + "/versions?limit=101"), 400, "invalid_input");
  expectError(await call(path + "/diff?to=proposal:pending"), 404, "not_found");

  await stream.close();
  await app.stop();
  await app.start();
  assert.deepEqual(success(await call(path)).head, { ...reverted, blocks: v1.blocks });
  const replay = await app.events(room + "/events", owner.cookie, { "Last-Event-ID": "1" });
  assert.deepEqual(await replay.next(), { retry: 3000 });
  for (const frame of [created, version, revertFrame]) assert.deepEqual(await replay.next(), frame);
  await replay.close();
});

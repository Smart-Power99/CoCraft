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

const draftBody = (head, blocks = head.blocks) => ({ baseVersionId: head.id, title: head.title, blocks });
const paragraph = (id, text) => ({ id, type: "paragraph", text });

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
  assert.equal(v1.origin, "create");
  assert.deepEqual(v1.sourceMessages, []);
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
  assert.equal(v2.origin, "rename");
  assert.equal(v2.title, "新活动方案");
  assert.deepEqual(v2.blocks, v1.blocks);
  assert.deepEqual(success(await call(path, "PATCH", { title: " 新活动方案 " })), { artifact: renamed });

  const reverted = success(await call(path + "/revert", "POST", { n: 1 }), 201).version;
  assert.equal(reverted.n, 3);
  assert.equal(reverted.parentId, v2.id);
  assert.equal(reverted.revertedFrom, 1);
  assert.equal(reverted.origin, "revert");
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

test("版本 4 升级以房间当前序号为整理起点并回填版本来源", { timeout: 12_000 }, async t => {
  const { app, room, call, create } = await roomFixture(t);
  const { path } = await create();
  const { head: v1 } = success(await call(path));
  const { artifact: renamed } = success(await call(path, "PATCH", { title: "升级之前的方案" }));
  success(await call(path + "/draft", "PUT", draftBody(v1, [...v1.blocks, paragraph("plan0001", "北门集合")])));
  assert.equal(success(await call(path + "/push", "POST", { expectedHead: renamed.head.id }), 201).merged, true);
  success(await call(path + "/revert", "POST", { n: 1 }), 201);
  success(await call(room + "/messages", "POST", { clientId: "legacy-auto-text", text: "明天去上海" }), 201);
  const { rev } = success(await call(room));

  await app.stop();
  app.withDatabase(db => db.exec(`
    DROP TABLE auto_usage;
    ALTER TABLE rooms DROP COLUMN auto_organize;
    ALTER TABLE rooms DROP COLUMN auto_seq;
    ALTER TABLE versions DROP COLUMN origin;
    ALTER TABLE versions DROP COLUMN source_messages;
    PRAGMA user_version = 4;
  `));
  await app.start();
  app.withDatabase(db => {
    const settings = db.prepare("SELECT auto_organize, auto_seq FROM rooms").get();
    assert.equal(settings.auto_organize, 1);
    assert.equal(settings.auto_seq, rev);
    assert.equal(db.prepare("SELECT count(*) AS count FROM auto_usage").get().count, 0);
  });
  const { versions } = success(await call(path + "/versions"));
  assert.deepEqual(versions.map(({ origin }) => origin), ["revert", "merge", "push", "create"]);
  assert.ok(versions.every(({ sourceMessages }) => sourceMessages.length === 0));
});

test("两人改不同的块，第二次推送自动合并并保留作者归属", { timeout: 12_000 }, async t => {
  const { app, owner, room, call, join, create } = await roomFixture(t);
  const editor = await join("编辑");
  const { path, artifact } = await create();
  const { head: base } = success(await call(path));
  const heading = { ...base.blocks[0], text: "# 集合地点" };
  const added = paragraph("time0001", "下午三点到南门");
  success(await call(path + "/draft", "PUT", draftBody(base, [heading])));
  success(await call(path + "/draft", "PUT", draftBody(base, [...base.blocks, added]), editor));
  const push = { expectedHead: base.id };
  const stream = await app.events(room + "/events?after=3", owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });

  const first = success(await call(path + "/push", "POST", { ...push, message: "  修改集合标题  " }), 201);
  const second = success(await call(path + "/push", "POST", push, editor), 201);
  assert.equal(first.merged, false);
  assert.equal(first.version.parentId, base.id);
  assert.equal(first.version.message, "修改集合标题");
  assert.equal(first.version.origin, "push");
  assert.equal(second.merged, true);
  assert.equal(second.version.merged, true);
  assert.equal(second.version.origin, "merge");
  assert.equal(second.version.parentId, first.version.id);
  assert.deepEqual([first.version.n, second.version.n], [2, 3]);
  assert.deepEqual(second.version.stats, { added: 1, removed: 0, changed: 0 });
  const current = success(await call(path));
  assert.deepEqual(current.head.blocks, [heading, added]);
  assert.deepEqual(current.drafts, []);
  assert.equal(app.withDatabase(db => db.prepare("SELECT merged_from FROM versions WHERE id = ?").get(second.version.id).merged_from),
    base.id);

  assert.equal((await stream.next()).data.data.merged, false);
  const mergedEvent = await stream.next();
  assert.equal(mergedEvent.data.event, "artifact.version");
  assert.deepEqual(mergedEvent.data.data, {
    artifactId: artifact.id, versionId: second.version.id, n: 3, message: second.version.message,
    by: second.version.author, authorKind: "user", stats: second.version.stats, merged: true,
  });

  const attribution = success(await call(path + "/blame"));
  assert.deepEqual(attribution, {
    n: 3, blocks: [
      { id: heading.id, author: first.version.author, authorKind: "user", n: 2, at: first.version.createdAt },
      { id: added.id, author: second.version.author, authorKind: "user", n: 3, at: second.version.createdAt },
    ],
  });
  assert.deepEqual(success(await call(path + "/blame")), attribution);
  const compared = success(await call(path + "/diff?from=v1&to=head"));
  assert.equal(compared.from.id, base.id);
  assert.deepEqual(compared.entries, [
    { id: heading.id, status: "changed", from: base.blocks[0], to: heading },
    { id: added.id, status: "added", from: null, to: added },
  ]);
  assert.deepEqual(compared.stats, { added: 1, removed: 0, changed: 1 });

  const { version: reverted } = success(await call(path + "/revert", "POST", { n: 1 }, editor), 201);
  assert.equal(reverted.n, 4);
  assert.equal(reverted.parentId, second.version.id);
  assert.deepEqual(reverted.stats, { added: 0, removed: 1, changed: 1 });
  assert.deepEqual(success(await call(path)).head.blocks, base.blocks);
  assert.deepEqual(success(await call(path + "/versions/3")).version.blocks, [heading, added]);
  assert.deepEqual(success(await call(path + "/blame")), {
    n: 4, blocks: [{ id: heading.id, author: reverted.author, authorKind: "user", n: 4, at: reverted.createdAt }],
  });
  await stream.close();
});

test("同一块冲突返回双方全文和主线，带处理结果可重试推送", { timeout: 12_000 }, async t => {
  const { call, join, create } = await roomFixture(t);
  const editor = await join("编辑");
  const { path } = await create();
  const { head: base } = success(await call(path));
  const [original] = base.blocks;
  const theirs = { ...original, text: "# 前往南门" };
  const mine = { ...original, text: "# 前往北门" };
  success(await call(path + "/draft", "PUT", draftBody(base, [theirs])));
  const { draft: saved } = success(await call(path + "/draft", "PUT", draftBody(base, [mine]), editor));
  const push = { expectedHead: base.id };
  const { version: main } = success(await call(path + "/push", "POST", push), 201);

  for (const [action, input] of [["push", push], ["rebase", {}]]) {
    const conflict = await call(path + "/" + action, "POST", input, editor);
    expectError(conflict, 409, "conflict");
    assert.deepEqual(conflict.data.head, main);
    assert.deepEqual(conflict.data.conflicts, [{ blockId: original.id, kind: "both_changed", base: original, mine, theirs }]);
  }
  const resolve = (type, text) => ({ ...push, resolutions: { [original.id]: { type, text } } });
  expectError(await call(path + "/push", "POST", resolve("heading", "没有前缀"), editor), 400, "block_invalid");
  const { head, myDraft } = success(await call(path, "GET", undefined, editor));
  assert.equal(head.id, main.id);
  assert.deepEqual(myDraft, { ...saved, baseVersionId: base.id, title: base.title, blocks: [mine] });

  const resolution = { ...resolve("heading", "   # 先去南门\r\n再去北门  "), expectedHead: main.id };
  const { version, merged } = success(await call(path + "/push", "POST", resolution, editor), 201);
  assert.equal(merged, true);
  assert.equal(version.n, 3);
  assert.deepEqual(success(await call(path)).head.blocks, [{ ...original, text: "# 先去南门\n再去北门" }]);
  expectError(await call(path + "/push", "POST", push, editor), 404, "no_draft");
});

test("Promise.all 同时推送两份草稿，版本连续且无改动丢失", { timeout: 12_000 }, async t => {
  const { owner, call, join, create } = await roomFixture(t);
  const editor = await join("编辑");
  const { path } = await create();
  const { head: base } = success(await call(path));
  const blocks = [paragraph("plan0001", "各自带水"), paragraph("plan0002", "活动后合照")];
  const people = [owner, editor];
  for (const [index, person] of people.entries()) {
    success(await call(path + "/draft", "PUT", draftBody(base, [...base.blocks, blocks[index]]), person));
  }
  const pushes = (await Promise.all(people.map(person => call(path + "/push", "POST", { expectedHead: base.id }, person))))
    .map(result => success(result, 201))
    .sort((a, b) => a.version.n - b.version.n);
  assert.deepEqual(pushes.map(({ merged, version }) => [version.n, merged]), [[2, false], [3, true]]);
  assert.equal(pushes[1].version.parentId, pushes[0].version.id);
  const { head, drafts } = success(await call(path));
  assert.deepEqual(drafts, []);
  assert.deepEqual(head.blocks[0], base.blocks[0]);
  assert.deepEqual(head.blocks.slice(1).sort((a, b) => a.id.localeCompare(b.id)), blocks);
  assert.deepEqual(success(await call(path + "/versions")).versions.map(({ n }) => n), [3, 2, 1]);
});

test("比较并交换失败时回滚版本与时间线，草稿可以再次推送", { timeout: 12_000 }, async t => {
  const { app, room, call, create } = await roomFixture(t);
  const { path } = await create();
  const base = success(await call(path)).head;
  const { draft } = success(await call(path + "/draft", "PUT", draftBody(base, [...base.blocks, paragraph("plan0001", "先热身")])));
  app.withDatabase(db => db.exec(`CREATE TRIGGER hold_head BEFORE UPDATE OF head_version_id ON artifacts
    BEGIN SELECT RAISE(IGNORE); END`));
  const input = { expectedHead: base.id };
  expectError(await call(path + "/push", "POST", input), 409, "head_changed");
  const current = success(await call(path));
  assert.equal(current.head.id, base.id);
  assert.equal(current.myDraft.rev, draft.rev);
  assert.deepEqual(success(await call(path + "/versions")).versions.map(({ n }) => n), [1]);
  assert.equal(success(await call(room)).rev, 2);
  app.withDatabase(db => db.exec("DROP TRIGGER hold_head"));
  assert.equal(success(await call(path + "/push", "POST", input), 201).version.n, 2);
});

test("撤回中间版本时保留之后的改动，并写入可重放的版本事件", { timeout: 12_000 }, async t => {
  const { app, room, owner, call, join, create } = await roomFixture(t);
  const editor = await join("编辑");
  const { path, artifact } = await create();
  const { head: v1 } = success(await call(path));
  const changed = { ...v1.blocks[0], text: "# 修改集合地点" };
  success(await call(path + "/draft", "PUT", draftBody(v1, [changed])));
  const { version: v2 } = success(await call(path + "/push", "POST", { expectedHead: v1.id }), 201);
  const laterBlock = paragraph("plan0002", "下午一起出发");
  success(await call(path + "/draft", "PUT", draftBody(v2, [changed, laterBlock]), editor));
  const { version: v3 } = success(await call(path + "/push", "POST", { expectedHead: v2.id }, editor), 201);
  const { rev } = success(await call(room));
  const stream = await app.events(room + "/events?after=" + rev, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });

  expectError(await call(path + "/versions/1/undo", "POST", {}), 409, "cannot_undo");
  expectError(await call(path + "/versions/8/undo", "POST", {}), 404, "not_found");
  const { version } = success(await call(path + "/versions/2/undo", "POST", {}, editor), 201);
  assert.equal(version.n, 4);
  assert.equal(version.parentId, v3.id);
  assert.equal(version.origin, "undo");
  assert.equal(version.revertedFrom, null);
  assert.deepEqual(version.sourceMessages, []);
  assert.equal(version.message, "撤回 v2");
  assert.deepEqual(success(await call(path)).head.blocks, [...v1.blocks, laterBlock]);
  assert.deepEqual(success(await call(path + "/versions/2")).version.blocks, [changed]);
  const frame = await stream.next();
  assert.equal(frame.id, rev + 1);
  assert.equal(frame.event, "message");
  assert.equal(frame.data.event, "artifact.version");
  assert.deepEqual(frame.data.data, {
    artifactId: artifact.id, versionId: version.id, n: 4, message: "撤回 v2",
    by: version.author, authorKind: "user", stats: { added: 0, removed: 0, changed: 1 }, merged: false,
  });
  await stream.close();
});

test("撤回冲突使用推送的响应格式，提交 resolutions 后才生成版本", { timeout: 12_000 }, async t => {
  const { room, call, create } = await roomFixture(t);
  const { path } = await create();
  const { head: v1 } = success(await call(path));
  const [original] = v1.blocks;
  const edited = { ...original, text: "# 在南门集合" };
  const later = { ...original, text: "# 在北门集合" };
  async function push(base, block) {
    success(await call(path + "/draft", "PUT", draftBody(base, [block])));
    return success(await call(path + "/push", "POST", { expectedHead: base.id }), 201).version;
  }
  const v2 = await push(v1, edited);
  const v3 = await push(v2, later);
  const { rev } = success(await call(room));
  const undoPath = path + "/versions/2/undo";
  const conflict = await call(undoPath, "POST", {});
  expectError(conflict, 409, "conflict");
  assert.deepEqual(conflict.data.head, v3);
  assert.deepEqual(conflict.data.conflicts, [
    { blockId: original.id, kind: "both_changed", base: edited, mine: original, theirs: later },
  ]);
  const resolve = text => ({ resolutions: { [original.id]: { type: "heading", text } } });
  expectError(await call(undoPath, "POST", resolve("缺少标题前缀")), 400, "block_invalid");
  assert.equal(success(await call(room)).rev, rev);
  const { version } = success(await call(undoPath, "POST", resolve(" # 保留两个集合点 ")), 201);
  assert.equal(version.n, 4);
  assert.equal(version.origin, "undo");
  assert.equal(version.parentId, v3.id);
  assert.deepEqual(success(await call(path)).head.blocks, [{ ...original, text: "# 保留两个集合点" }]);
});

test("同步主线更新草稿基线与 rev，围观读到合并后的草稿", { timeout: 12_000 }, async t => {
  const { app, owner, room, call, join, create } = await roomFixture(t);
  const editor = await join("编辑");
  const { path, artifact } = await create();
  const { head: base } = success(await call(path));
  const added = paragraph("plan0001", "  一起吃饭\r\n各自带碗  ");
  const editorId = editor.data.me.id;
  const watch = path + "/drafts/" + editorId;
  const stream = await app.events(room + "/events?after=3", owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });

  const saved = success(await call(path + "/draft", "PUT", draftBody(base, [...base.blocks, added]), editor)).draft;
  assert.equal(saved.rev, 1);
  assert.equal(saved.baseN, 1);
  assert.equal(saved.changed, 1);
  assert.deepEqual(await stream.next(), {
    event: "draft", data: { artifactId: artifact.id, userId: editorId, rev: 1, baseN: 1, changed: 1 },
  });
  const expectedAdded = { ...added, text: "一起吃饭\n各自带碗" };
  const watched = success(await call(watch)).draft;
  assert.deepEqual(watched, { ...saved, baseVersionId: base.id, title: base.title, blocks: [...base.blocks, expectedAdded] });
  const ownDiff = success(await call(path + "/diff?to=draft", "GET", undefined, editor));
  assert.equal(ownDiff.from.id, base.id);
  assert.deepEqual(ownDiff.entries.at(-1), { id: added.id, status: "added", from: null, to: expectedAdded });
  assert.deepEqual(success(await call(path + "/diff?to=draft:" + editorId)), ownDiff);
  assert.equal(success(await call(path + "/diff?from=draft:" + editorId + "&to=head")).from, null);

  const newHeading = { ...base.blocks[0], text: "# 最新安排" };
  success(await call(path + "/draft", "PUT", draftBody(base, [newHeading])));
  assert.equal((await stream.next()).event, "draft");
  const { version } = success(await call(path + "/push", "POST", { expectedHead: base.id }), 201);
  assert.equal((await stream.next()).data.event, "artifact.version");
  const { draft } = success(await call(path + "/rebase", "POST", {}, editor));
  assert.equal(draft.baseVersionId, version.id);
  assert.equal(draft.rev, 2);
  assert.equal(draft.baseN, 2);
  assert.deepEqual(draft.blocks, [newHeading, expectedAdded]);
  assert.deepEqual(await stream.next(), {
    event: "draft", data: { artifactId: artifact.id, userId: editorId, rev: 2, baseN: 2, changed: 1 },
  });
  assert.deepEqual(success(await call(watch)), { draft });
  const pushed = success(await call(path + "/push", "POST", { expectedHead: base.id }, editor), 201);
  assert.equal(pushed.merged, false);
  assert.equal(pushed.version.n, 3);
  await stream.close();
});

test("草稿校验基线与块限制，接受大文档并按哈希去重", { timeout: 12_000 }, async t => {
  const { app, call, create } = await roomFixture(t);
  const { path } = await create();
  const { artifact: other } = await create("另一个作品");
  const { head: base } = success(await call(path));
  const put = input => call(path + "/draft", "PUT", input);
  expectError(await put({ ...draftBody(base), baseVersionId: other.head.id }), 409, "stale_base");
  expectError(await put(draftBody(base, [...base.blocks, ...base.blocks])), 400, "block_invalid");
  expectError(await put(draftBody(base, [paragraph("bad", "格式错误")])), 400, "block_invalid");
  expectError(await put(draftBody(base, [paragraph("plan0001", "中".repeat(8001))])), 400, "block_invalid");
  const tooMany = Array.from({ length: 401 }, (_, i) => paragraph("plan" + String(i).padStart(4, "0"), "字"));
  expectError(await put(draftBody(base, tooMany)), 400, "block_invalid");
  const unchanged = success(await put(draftBody(base))).draft;
  assert.equal(unchanged.changed, 0);
  expectError(await call(path + "/push", "POST", { expectedHead: base.id }), 409, "nothing_to_push");

  const titleOnly = success(await put({ ...draftBody(base), title: "雨天路线" })).draft;
  assert.equal(titleOnly.rev, 2);
  expectError(await call(path + "/push", "POST", { expectedHead: base.id, message: "文".repeat(4001) }), 400, "invalid_input");
  const { version } = success(await call(path + "/push", "POST", { expectedHead: base.id }), 201);
  assert.equal(version.title, "雨天路线");
  assert.deepEqual(version.stats, { added: 0, removed: 0, changed: 0 });

  const longText = "🌧".repeat(8000);
  const large = Array.from({ length: 9 }, (_, i) => paragraph("para000" + i, longText));
  const updated = success(await put(draftBody(version, [...base.blocks, ...large]))).draft;
  assert.equal(updated.changed, 9);
  assert.equal(app.withDatabase(db => db.prepare("SELECT count(*) AS count FROM blocks").get().count), 3);
  assert.equal(success(await call(path)).myDraft.blocks.at(-1).text, longText);
  assert.equal(success(await call(path + "/draft", "DELETE", {}), 204), "");
  assert.equal(success(await call(path)).myDraft, null);
  assert.equal(success(await call(path + "/draft", "DELETE", {}), 204), "");
});

test("只读成员可围观，移出成员后拒绝全部作品接口并隐藏保留的草稿", { timeout: 12_000 }, async t => {
  const { app, room, call, join, create } = await roomFixture(t);
  const viewer = await join("访客", "viewer");
  const editor = await join("编辑");
  const { path } = await create();
  const { head: base } = success(await call(path));
  const editorId = editor.data.me.id;
  const watched = path + "/drafts/" + editorId;
  const body = draftBody(base, [...base.blocks, paragraph("time0001", "保存的草稿")]);
  const saved = success(await call(path + "/draft", "PUT", body, editor)).draft;
  const reads = [room + "/artifacts", path, path + "/versions", path + "/versions/1",
    path + "/diff?to=draft:" + editorId, path + "/blame", watched];
  const writes = [
    [room + "/artifacts", "POST", { title: "无权新建", source: "empty" }],
    [path, "PATCH", { title: "无权改名" }],
    [path + "/draft", "PUT", body], [path + "/draft", "DELETE", {}],
    [path + "/push", "POST", { expectedHead: base.id }], [path + "/rebase", "POST", {}],
    [path + "/revert", "POST", { n: 1 }], [path + "/versions/1/undo", "POST", {}],
  ];
  for (const route of reads) success(await call(route, "GET", undefined, viewer));
  for (const [route, method, input] of writes) expectError(await call(route, method, input, viewer), 403, "forbidden");
  assert.equal(success(await call(path, "GET", undefined, viewer)).role, "viewer");
  assert.equal(success(await call(watched, "GET", undefined, viewer)).draft.rev, saved.rev);

  const stream = await app.events(room + "/events?after=4", editor.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const joinAgain = await call(room + "/invites", "POST", { role: "editor", expiresIn: "7d" });
  const invitePath = success(joinAgain, 201).invite.path.replace("/invite/", "/api/invites/");
  success(await call(room + "/members/" + editorId, "DELETE", {}), 204);
  assert.deepEqual(await stream.next(), { event: "revoked", data: { reason: "removed" } });
  assert.equal(await stream.next(), null);
  for (const route of reads) expectError(await call(route, "GET", undefined, editor), 403, "not_member");
  for (const [route, method, input] of writes) expectError(await call(route, method, input, editor), 403, "not_member");
  expectError(await call(room + "/presence", "POST",
    { artifactId: null, view: "head", blockId: null, activity: "viewing" }, editor), 403, "not_member");
  expectError(await call(watched), 404, "not_found");
  expectError(await call(path + "/diff?to=draft:" + editorId), 404, "not_found");
  assert.deepEqual(success(await call(path)).drafts, []);
  success(await call(invitePath + "/accept", "POST", {}, editor));
  assert.equal(success(await call(watched)).draft.rev, saved.rev);
  assert.deepEqual(success(await call(path, "GET", undefined, editor)).myDraft.blocks, body.blocks);
});

test("在线状态每秒限流、广播和过期，即时事件不写入回放", { timeout: 12_000 }, async t => {
  const { app, owner, room, call, join, create } = await roomFixture(t, { WE_FAMILY_PRESENCE_TTL_MS: "1500" });
  const viewer = await join("访客", "viewer");
  const userId = viewer.data.me.id;
  const { path, artifact } = await create();
  const { head } = success(await call(path));
  const { rev } = success(await call(room));
  const presencePath = room + "/presence";
  const stream = await app.events(room + "/events?after=" + rev, owner.cookie);
  assert.deepEqual(await stream.next(), { retry: 3000 });
  const viewing = { artifactId: artifact.id, view: "head", blockId: null, activity: "viewing" };
  const otherRoom = await createRoom(app, owner, "另一个房间");
  expectError(await call(otherRoom + "/presence", "POST", viewing), 404, "not_found");
  expectError(await call(presencePath, "POST", { ...viewing, view: "version:0" }, viewer), 400, "invalid_input");

  success(await call(presencePath, "POST", viewing, viewer), 204);
  const first = await stream.next();
  assert.deepEqual(first, { event: "presence", data: { ...viewing, userId, name: "访客", at: first.data.at } });
  assert.equal(new Date(first.data.at).toISOString(), first.data.at);
  const readingBlock = { ...viewing, view: "version:1", blockId: head.blocks[0].id };
  success(await call(presencePath, "POST", readingBlock, viewer), 204);
  const latest = await stream.next();
  assert.deepEqual(latest, { event: "presence", data: { ...readingBlock, userId, name: "访客", at: latest.data.at } });
  expectError(await call(presencePath, "POST", readingBlock, viewer), 429, "rate_limited");
  assert.deepEqual(success(await call(path)).presence, [latest.data]);
  assert.deepEqual(await stream.next(), { event: "presence", data: { userId, activity: "gone" } });
  assert.deepEqual(success(await call(path)).presence, []);

  success(await call(path + "/draft", "PUT", draftBody(head, [...head.blocks, paragraph("plan0001", "天气晴")])));
  assert.deepEqual(await stream.next(), {
    event: "draft", data: { artifactId: artifact.id, userId: owner.data.me.id, rev: 1, baseN: 1, changed: 1 },
  });
  assert.equal(success(await call(room)).rev, rev);
  await stream.close();

  const resumed = await app.events(room + "/events", owner.cookie, { "Last-Event-ID": String(rev) });
  assert.deepEqual(await resumed.next(), { retry: 3000 });
  success(await call(path + "/push", "POST", { expectedHead: head.id }), 201);
  const frame = await resumed.next();
  assert.equal(frame.id, rev + 1);
  assert.equal(frame.event, "message");
  assert.equal(frame.data.event, "artifact.version");
  await resumed.close();
});

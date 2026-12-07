import assert from "node:assert/strict";
import { test } from "node:test";
import { adopt, createInvite, createRoom, expectError, hosted, password, register } from "./hosted-helpers.mjs";

test("M5-56 / G5-9 双人并发采用同一 head 只有一人成功，失败方候选完整，基线落后须显式替换", { timeout: 20_000 }, async t => {
  const app = await hosted(t, { HARNESS_ENABLED: "1", COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner, "并发采用");
  const editor = await register(app, await createInvite(app, room, owner, "editor"), "并行编辑");
  const viewer = await register(app, await createInvite(app, room, owner, "viewer"), "只读旁观");
  for (const user of [owner, editor]) assert.equal((await app.call(room + "/workbench", "POST", {}, user.cookie)).status, 200);
  const publish = async (user, clientId, text, baseId) => {
    const result = await app.call(room + "/works", "POST", { clientId, text, baseId }, user.cookie);
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result.data.id;
  };
  const confirm = (user, messageId, extra) => app.call(room + "/confirmations", "POST", {
    messageId, ...(extra && { clientId: `adopt-${messageId}`, ...extra }),
  }, user.cookie);
  const head = async () => (await app.call(room, "GET", undefined, owner.cookie)).data.adoptedVersions?.[0]?.versionId ?? null;

  const base = await publish(owner, "m5-adopt-base", "# 展厅\n\n基线");
  expectError(await confirm(owner, base), 400, "invalid_input");
  assert.equal(await head(), null);
  assert.equal((await confirm(owner, base, { expectedHeadVersionId: null })).status, 204);

  const mine = await publish(owner, "m5-adopt-owner", "# 展厅\n\n房主的方案", base);
  const theirs = await publish(editor, "m5-adopt-editor", "# 展厅\n\n编辑的方案", base);
  expectError(await confirm(viewer, mine, { expectedHeadVersionId: base }), 403, "forbidden");
  expectError(await confirm(editor, theirs, { expectedHeadVersionId: base }), 403, "forbidden");
  const secondOwner = await app.call("/api/session", "POST", { nickname: owner.data.me.name, password });
  assert.equal(secondOwner.status, 200);
  const results = await Promise.all([
    confirm(owner, mine, { expectedHeadVersionId: base }),
    confirm(secondOwner, theirs, { expectedHeadVersionId: base }),
  ]);
  assert.deepEqual(results.map(result => result.status).sort(), [204, 409]);
  const winner = results[0].status === 204 ? mine : theirs;
  const loser = winner === mine ? theirs : mine;
  const rejected = results.find(result => result.status === 409);
  expectError(rejected, 409, "head_changed");
  assert.equal(rejected.data.head.id, winner);
  assert.equal(rejected.data.candidate.id, loser);
  assert.equal(await head(), winner);

  const kept = (await app.call(`${room}/works/${loser}`, "GET", undefined, viewer.cookie)).data;
  assert.equal(kept.adopted, false);
  assert.equal(kept.headId, winner);
  assert.equal(kept.staleBase, true);
  assert.match(kept.text, /方案/);
  assert.equal((await confirm(owner, winner, { expectedHeadVersionId: base })).status, 204, "重复采用当前 head 保持幂等");

  const loserUser = owner;
  expectError(await confirm(loserUser, loser, { expectedHeadVersionId: winner }), 409, "stale_base");
  assert.equal((await confirm(loserUser, loser, { expectedHeadVersionId: winner, replaceStale: true })).status, 204);
  assert.equal(await head(), loser);

  // 采用旧版本也是新的采用记录，历史版本不被改写。
  assert.equal((await adopt(app, room, owner, base, { replaceStale: true })).status, 204);
  assert.equal(await head(), base);
  const adoptions = app.withDatabase(db => db.prepare(`SELECT reply_to AS id, json_extract(data, '$.previousAdoptedId') AS previous
    FROM messages WHERE room_id=? AND event='work.adopted' ORDER BY seq`).all(room.split("/").at(-1)))
    .map(row => [row.id, row.previous ?? undefined]);
  assert.deepEqual(adoptions, [[base, undefined], [winner, base], [loser, winner], [base, loser]]);
  const versions = (await app.call(`${room}/works/${base}`, "GET", undefined, viewer.cookie)).data.versions;
  assert.deepEqual(new Set(versions.map(version => version.id)), new Set([base, mine, theirs]));
});

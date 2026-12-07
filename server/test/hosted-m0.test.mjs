import assert from "node:assert/strict";
import { test } from "node:test";
import { bounded, createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

async function completed(stream, id) {
  return bounded((async () => {
    for (;;) {
      const frame = await stream.next();
      assert.ok(frame, "完成前 SSE 断开");
      if (frame.event === "message" && frame.data.id === id && frame.data.status !== "streaming") {
        assert.equal(frame.data.status, "done");
        return frame.data;
      }
    }
  })(), "等待共创结果超时");
}

test("M0 双人切片：私人草稿隔离、公开回复、同基线候选、采用与重启保留贡献", { timeout: 20_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const app = await hosted(t, { ...upstream.env, COCRAFT_AUTO_DAILY_LIMIT: "0" });
  await app.start();
  const owner = await app.setup("建造者甲");
  const room = await createRoom(app, owner, "双人博物馆");
  const editor = await register(app, await createInvite(app, room, owner), "建造者乙");
  const call = (suffix, method = "GET", input, actor = owner) => app.call(room + suffix, method, input, actor.cookie);

  const workbench = (await call("/workbench", "POST", {})).data.chat.id;
  const privatePath = "/api/rooms/" + workbench;
  const privateStream = await app.events(privatePath + "/events?after=0", owner.cookie);
  const secret = "私人展品编号 PRIVATE-M0-ISOLATED";
  const privatePost = await app.call(privatePath + "/messages", "POST", {
    clientId: "m0-private-draft", text: secret, skill: "none",
  }, owner.cookie);
  assert.equal(privatePost.status, 201);
  const privateRequest = await upstream.next();
  privateRequest.write("# 私人草稿\n\n" + secret);
  privateRequest.done();
  await completed(privateStream, privatePost.data.aiMessage.id);
  expectError(await app.call(privatePath, "GET", undefined, editor.cookie), 404, "not_found");
  expectError(await app.call(privatePath + "/events", "GET", undefined, editor.cookie), 404, "not_found");
  assert.equal((await call("/workbench", "POST", {}, editor)).status, 200);

  const rev = (await call("")).data.rev;
  const streams = await Promise.all([owner, editor].map(actor => app.events(room + `/events?after=${rev}`, actor.cookie)));
  const publicPost = await call("/messages", "POST", {
    clientId: "m0-public-reply", text: "@CoCraft AI 请建议展厅主题",
  }, editor);
  assert.equal(publicPost.status, 201);
  const publicRequest = await upstream.next();
  assert.doesNotMatch(JSON.stringify(publicRequest.body), /PRIVATE-M0-ISOLATED/);
  publicRequest.write("建议共同建设星空展厅。");
  publicRequest.done();
  for (const stream of streams) {
    const result = await completed(stream, publicPost.data.aiMessage.id);
    assert.equal(result.author.id, editor.data.me.id);
    assert.equal(result.text, "建议共同建设星空展厅。");
  }

  const initial = await call("/works", "POST", { clientId: "m0-shared-base", text: "# 博物馆\n\n共同基线" });
  assert.equal(initial.status, 201);
  const baseId = initial.data.id;
  assert.equal((await call("/confirmations", "POST", { messageId: baseId, expectedHeadVersionId: null, clientId: "m0-adopt-root" })).status, 204);

  // 两人都以同一旧版为基线发起任务，第二个任务不等待第一个完成。
  const submissions = await Promise.all([owner, editor].map((actor, index) => call("/operations", "POST", {
    clientId: `m0-candidate-${index}`, baseId, text: `制作候选 ${index + 1}`,
  }, actor)));
  for (const response of submissions) assert.equal(response.status, 202);
  const requests = [await upstream.next(), await upstream.next()];
  for (const request of requests) {
    const input = JSON.parse(request.body.messages.at(-1).content);
    assert.equal(input.version, "# 博物馆\n\n共同基线");
    assert.doesNotMatch(JSON.stringify(request.body), /PRIVATE-M0-ISOLATED/);
    const index = Number(input.request.at(-1));
    const text = `# 候选 ${index}\n\n独立展厅 ${index}`;
    request.write(text);
    request.done();
  }
  // 上游已完成并不代表子进程已提交；根据原始请求归因定位消息，再等待真实 SSE 终态。
  const expectedIds = app.withDatabase(db => db.prepare(`SELECT m.id, u.nickname AS name FROM messages m
    JOIN messages trigger ON trigger.id=m.reply_to JOIN users u ON u.id=m.author_id
    WHERE m.room_id=? AND trigger.client_id IN ('m0-candidate-0','m0-candidate-1')`).all(room.split("/").at(-1)));
  assert.equal(expectedIds.length, 2);
  assert.deepEqual(expectedIds.map(item => item.name).sort(), ["建造者乙", "建造者甲"].sort());
  for (const stream of streams) {
    // 两个完成事件可能任意交错，不能逐 id 等待后丢掉另一条。
    const remaining = new Set(expectedIds.map(item => item.id));
    await bounded((async () => {
      while (remaining.size) {
        const frame = await stream.next();
        assert.ok(frame);
        if (frame.event !== "message" || !remaining.has(frame.data.id) || frame.data.status === "streaming") continue;
        assert.equal(frame.data.status, "done");
        const source = expectedIds.find(item => item.id === frame.data.id);
        assert.equal(frame.data.author.name, source.name);
        remaining.delete(frame.data.id);
      }
    })(), "等待两个候选完成超时");
  }
  for (const item of expectedIds) {
    const version = (await call("/works/" + item.id)).data;
    assert.equal(version.baseId, baseId);
    assert.equal(version.author, item.name);
    const index = item.name === "建造者甲" ? 1 : 2;
    assert.equal(version.text, `# 候选 ${index}\n\n独立展厅 ${index}`);
    assert.equal(version.versions.length, 3);
  }
  const adopted = expectedIds.find(item => item.name === "建造者乙").id;
  assert.equal((await call("/confirmations", "POST", { messageId: adopted, expectedHeadVersionId: baseId, clientId: "m0-adopt-editor-candidate" }, owner)).status, 204);
  assert.doesNotMatch(JSON.stringify((await call("")).data), /PRIVATE-M0-ISOLATED/);

  await Promise.all([...streams, privateStream].map(stream => stream.close()));
  await app.stop();
  await app.start();
  const versions = (await call("/works/" + baseId, "GET", undefined, editor)).data.versions;
  assert.equal(versions.length, 3);
  assert.deepEqual(versions.filter(item => item.adopted).map(item => item.id), [adopted]);
  assert.equal((await call("/works/" + baseId)).data.text, "# 博物馆\n\n共同基线");
  assert.equal((await call(`/members/${editor.data.me.id}`, "DELETE", {}, editor)).status, 204);
  expectError(await call("/works/" + adopted, "GET", undefined, editor), 403, "not_member");
  const retained = (await call("/works/" + adopted)).data;
  assert.equal(retained.author, "建造者乙");
  assert.equal(retained.adopted, true);
});

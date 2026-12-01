import assert from "node:assert/strict";
import { test } from "node:test";
import { runBlockEditor } from "../src/hosted/artifacts/ai-editor.mjs";
import { readConfig } from "../src/hosted/config.mjs";
import { testSecret } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const heading = { id: "heading1", type: "heading", text: "# 出游" };
const paragraph = { id: "parag001", type: "paragraph", text: "南门见" };
const snapshot = { title: "行程方案", blocks: [heading, paragraph] };

function edit(upstream, options = {}) {
  const { defaultGateway: settings } = readConfig({ ...upstream.env, WE_FAMILY_SECRET: testSecret });
  return runBlockEditor({
    settings, snapshot, system: "根据成员的要求维护方案。", messages: [{ role: "user", content: "改一下集合地点" }],
    signal: AbortSignal.timeout(5000), ...options,
  });
}

const results = request => request.body.messages.filter(({ role }) => role === "tool").map(({ content }) => content);

test("块编辑立即验证工具参数和内容，模型可纠正错误且无关块保持原样", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const reasoning = [];
  const result = edit(upstream, { onReasoning: text => reasoning.push(text) });
  const first = await upstream.next();
  assert.equal(first.body.tools.some(({ function: { name } }) => name === "no_change"), false);
  assert.match(first.body.messages[1].content, /heading1/);
  first.chunk({ role: "assistant", reasoning_content: "先找集合地点" });
  first.tools(["replace_block", { id: "notthere", text: "西门" }],
    ["replace_block", { id: paragraph.id, text: "字".repeat(8001) }],
    ["insert_block", { after: null, type: "paragraph", text: 123 }]);

  const second = await upstream.next();
  // 找不到 id 时把现有 id 告诉模型，方便它下一步改正
  assert.match(results(second)[0], /没有找到块 id「notthere」。现有的块 id：heading1、parag001/);
  assert.match(results(second)[1], /8000|长度|过长|超过/);
  assert.match(results(second)[2], /Invalid input/);
  second.tools(["replace_block", { id: paragraph.id, text: "  西门见  " }],
    ["insert_block", { after: paragraph.id, type: "list", text: "- 带水" }]);
  const third = await upstream.next();
  const inserted = JSON.parse(results(third).at(-1));
  assert.match(inserted.id, /^[A-Za-z0-9]{8}$/);
  third.tools(["finish", { summary: "改到西门，记下要带水" }]);

  assert.deepEqual(await result, {
    changed: true, title: snapshot.title, summary: "改到西门，记下要带水", noChangeReason: null,
    blocks: [heading, { ...paragraph, text: "西门见" }, { id: inserted.id, type: "list", text: "- 带水" }],
  });
  assert.deepEqual(snapshot.blocks, [heading, paragraph]);
  assert.deepEqual(reasoning, ["先找集合地点"]);
});

test("真实模型的常见写法：after 写成 \"null\" 或不传、引用自造 id、标题不带 #，都能写进新方案", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const result = edit(upstream, { snapshot: null, allowNoChange: true });
  (await upstream.next()).tools(["create_doc", { title: "上海出行" }]);
  // glm-5.3-flash 实测的写法：一步里并行插入，第二块引用了自己编的 "h-1"
  (await upstream.next()).tools(
    ["insert_block", { after: "null", type: "heading", text: "行程安排" }],
    ["insert_block", { after: "h-1", type: "list", text: "- 12 月 2 日去上海（小林）" }],
  );
  const third = await upstream.next();
  const [first, second] = results(third).slice(-2).map(text => JSON.parse(text));
  assert.equal(first.ok, true);
  assert.match(second.note, /没有找到块 id「h-1」，已追加到末尾/);
  third.tools(["insert_block", { type: "paragraph", text: "其他人还没确认" }]);
  (await upstream.next()).tools(["finish", { summary: "新建方案并记下去上海" }]);
  const { changed, title, blocks } = await result;
  assert.equal(changed, true);
  assert.equal(title, "上海出行");
  assert.deepEqual(blocks.map(({ type, text }) => [type, text]), [
    ["paragraph", "其他人还没确认"],
    ["heading", "## 行程安排"],
    ["list", "- 12 月 2 日去上海（小林）"],
  ]);
});

test("标题块写了多行时只留第一行，其余拆成下面的段落块，小节名不会被内容覆盖", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const result = edit(upstream);
  (await upstream.next()).tools(
    ["insert_block", { after: paragraph.id, type: "heading", text: "## 时间\n2026年12月2日（小林）" }],
    ["replace_block", { id: heading.id, text: "出游\n周六出发" }],
  );
  const second = await upstream.next();
  const inserted = JSON.parse(results(second)[0]);
  assert.match(inserted.bodyId, /^[A-Za-z0-9]{8}$/);
  second.tools(["finish", { summary: "加上时间" }]);
  const { blocks } = await result;
  assert.deepEqual(blocks.map(({ type, text }) => [type, text]), [
    ["heading", "## 出游"], ["paragraph", "周六出发"], ["paragraph", "南门见"],
    ["heading", "## 时间"], ["paragraph", "2026年12月2日（小林）"],
  ]);
  assert.equal(blocks[0].id, heading.id);
  assert.equal(blocks[4].id, inserted.bodyId);
});

test("新方案先创建后编辑，no_change 会丢弃未提交的工作副本", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const result = edit(upstream, { snapshot: null, allowNoChange: true });
  (await upstream.next()).tools(["insert_block", { after: null, type: "paragraph", text: "先写正文" }]);
  const create = await upstream.next();
  assert.match(results(create).at(-1), /请先调用 create_doc/);
  create.tools(["create_doc", { title: "   行程方案   " }]);
  (await upstream.next()).tools(["insert_block", { after: null, type: "paragraph", text: "讨论过的内容" }]);
  (await upstream.next()).tools(["no_change", { reason: "仍在讨论" }]);
  assert.deepEqual(await result, { changed: false, title: "", blocks: [], summary: "", noChangeReason: "仍在讨论" });
});

test("块编辑最多走八步，缺少 finish 时按实际改动生成说明，不用模型的过渡语", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const result = edit(upstream);
  const first = await upstream.next();
  first.write("I'll update the plan first.");
  first.tools(["delete_block", { id: paragraph.id }]);
  for (let n = 2; n <= 8; n++) (await upstream.next()).tools(["set_title", { title: `行程方案 ${n}` }]);
  assert.deepEqual(await result, {
    changed: true, title: "行程方案 8", blocks: [heading], summary: "删了 1 块", noChangeReason: null,
  });
  assert.equal(upstream.requestCount, 8);
});

test("缺少 finish 时，改了内容说明改了哪块，只改标题说明新标题", { timeout: 10_000 }, async t => {
  const changed = await fakeUpstream(t);
  const edited = edit(changed);
  (await changed.next()).tools(["replace_block", { id: paragraph.id, text: "西门见" }]);
  (await changed.next()).done();
  assert.equal((await edited).summary, "改了「西门见」");

  const renamed = await fakeUpstream(t);
  const titled = edit(renamed);
  (await renamed.next()).tools(["set_title", { title: "上海行程" }]);
  (await renamed.next()).done();
  assert.equal((await titled).summary, "把标题改为「上海行程」");
});

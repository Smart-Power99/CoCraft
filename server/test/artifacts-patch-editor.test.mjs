import assert from "node:assert/strict";
import { test } from "node:test";
import { readConfig } from "../src/hosted/config.mjs";
import { applyPatch, runPatchEditor } from "../src/hosted/artifacts/patch-editor.mjs";
import { bounded, testSecret } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";

const heading = { id: "heading1", type: "heading", text: "## 时间" };
const date = { id: "date0001", type: "paragraph", text: "12 月 2 日（小林）" };
const snapshot = { title: "上海之行", blocks: [heading, date] };
const shape = ({ blocks }) => blocks.map(({ type, text }) => [type, text]);

test("新方案：多块都写 after null 时按顺序排列，临时名能当 after，标题块多行会拆开", () => {
  const result = applyPatch(null, {
    title: "上海之行",
    ops: [
      { op: "insert", after: null, type: "heading", text: "时间", id: "n1" },
      { op: "insert", after: "n1", type: "paragraph", text: "12 月 2 日（小林）" },
      { op: "insert", after: "null", type: "heading", text: "## 集合\n9 点虹桥站（小林）" },
      { op: "add", after: "h-9", type: "bullet", text: "- 阿周订高铁票" },
    ],
    summary: "新建方案，记下时间和集合地点",
  });
  assert.equal(result.changed, true);
  assert.equal(result.title, "上海之行");
  assert.equal(result.summary, "新建方案，记下时间和集合地点");
  assert.deepEqual(shape(result), [
    ["heading", "## 时间"], ["paragraph", "12 月 2 日（小林）"],
    ["heading", "## 集合"], ["paragraph", "9 点虹桥站（小林）"],
    ["list", "- 阿周订高铁票"],
  ]);
  assert.ok(result.blocks.every(({ id }) => /^[A-Za-z0-9]{8}$/.test(id)));
});

test("已有方案：原地改日期，不认识的 replace 当作新增，不认识的 delete 跳过，没写说明时按改动生成", () => {
  const result = applyPatch(snapshot, {
    ops: [
      { op: "update", id: date.id, text: "12 月 3 日（小林）" },
      { op: "replace", id: "budget01", text: "每人 800 以内（阿周）" },
      { op: "delete", id: "missing1" },
    ],
  });
  assert.deepEqual(shape(result), [["heading", "## 时间"], ["paragraph", "12 月 3 日（小林）"], ["paragraph", "每人 800 以内（阿周）"]]);
  assert.equal(result.blocks[1].id, date.id);
  assert.equal(result.title, snapshot.title);
  assert.equal(result.summary, "改了「12 月 3 日（小林）」等 2 块");
  assert.deepEqual(snapshot.blocks, [heading, date]);
});

test("新小节不会切开已有小节的正文；只有 # 的半截标题不写入", () => {
  // glm-5.3-flash 实测：集合插在「## 地点」正下方，新小节接在它后面，原来的「上海」被挤到末尾
  const place = { id: "place001", type: "heading", text: "## 地点" };
  const city = { id: "city0001", type: "paragraph", text: "上海（小林）" };
  const result = applyPatch({ title: "上海之行", blocks: [heading, date, place, city] }, {
    ops: [
      { op: "insert", after: place.id, id: "n1", type: "paragraph", text: "9 点虹桥站集合" },
      { op: "insert", after: "n1", id: "n2", type: "heading", text: "## 分工" },
      { op: "insert", after: "n2", type: "paragraph", text: "阿周订高铁票" },
      { op: "insert", after: date.id, text: "##" },
    ],
  });
  assert.deepEqual(shape(result), [
    ["heading", "## 时间"], ["paragraph", "12 月 2 日（小林）"],
    ["heading", "## 地点"], ["paragraph", "9 点虹桥站集合"], ["paragraph", "上海（小林）"],
    ["heading", "## 分工"], ["paragraph", "阿周订高铁票"],
  ]);
});

test("no_change、空操作和没有实际改动都不产生新版本", () => {
  assert.deepEqual(applyPatch(snapshot, { no_change: "只是闲聊" }), {
    changed: false, ...snapshot, summary: "", noChangeReason: "只是闲聊",
  });
  assert.equal(applyPatch(snapshot, { ops: [] }).noChangeReason, "方案没有变化");
  assert.equal(applyPatch(snapshot, { ops: [{ op: "replace", id: date.id, text: date.text }] }).changed, false);
  assert.equal(applyPatch(null, { no_change: "还没有结论" }).changed, false);
});

test("预览可指定块 id，光标指向临时名对应的块或标题拆出的正文", () => {
  const reserved = { ...date, id: "P0000001" };
  let typingId;
  function preview(ops) {
    let sequence = 0;
    return applyPatch({ ...snapshot, blocks: [heading, reserved] }, { ops }, {
      newId: () => `P${String(++sequence).padStart(7, "0")}`,
      onTypingId: id => { typingId = id; },
    });
  }

  const insert = { op: "insert", id: "n1", type: "heading", text: "## 集合\n虹桥站" };
  const { blocks } = preview([insert]);
  assert.deepEqual(blocks.map(({ id }) => id), ["P0000002", "P0000003", heading.id, reserved.id]);
  assert.equal(typingId, "P0000003");
  preview([insert, { op: "replace", id: "n1", text: "## 交通" }]);
  assert.equal(typingId, "P0000002");
  preview([insert, { op: "delete", id: reserved.id }]);
  assert.equal(typingId, null);
});

function edit(upstream, options = {}) {
  const { defaultGateway: settings } = readConfig({ ...upstream.env, WE_FAMILY_SECRET: testSecret });
  return runPatchEditor({
    settings, snapshot, system: "整理聊天", messages: [{ role: "user", content: "新消息（JSON）\n[]" }],
    signal: AbortSignal.timeout(5000), ...options,
  });
}

test("一次请求只带 submit 工具，参数不完全合法时也按原始输入应用", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const result = edit(upstream);
  const request = await upstream.next();
  assert.deepEqual(request.body.tools.map(({ function: { name } }) => name), ["submit"]);
  assert.match(request.body.messages[1].content, /date0001/);
  // type 不在枚举里，schema 校验不通过，但仍应写进去
  request.tools(["submit", { ops: [{ op: "insert", after: date.id, type: "todo", text: "- 带充电宝" }], summary: "记下要带充电宝" }]);
  const { changed, blocks, summary } = await result;
  assert.equal(changed, true);
  assert.equal(summary, "记下要带充电宝");
  assert.deepEqual(blocks.at(-1).type, "list");
  assert.equal(upstream.requestCount, 1);
});

test("submit 的参数还没收完时即可解析，阶段只切换一次", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const firstPartial = Promise.withResolvers();
  const phases = [];
  const result = edit(upstream, {
    onPhase: phase => phases.push(phase),
    onPartial: patch => firstPartial.resolve(patch),
  });
  const request = await upstream.next();
  request.chunk({ reasoning_content: "比对当前安排。" });
  request.chunk({ reasoning_content: "准备更新日期。" });
  request.toolInput('{"ops":[{"op":"replace","id":"date0001","text":"12 月', "submit");
  assert.deepEqual(await bounded(firstPartial.promise, "未收到半截参数"), {
    ops: [{ op: "replace", id: date.id, text: "12 月" }],
  });
  request.toolInput(' 3 日"}]}');
  request.done("tool_calls");
  assert.equal((await result).blocks[1].text, "12 月 3 日");
  assert.deepEqual(phases, ["thinking", "writing"]);
});

test("模型直接在正文里写 JSON 也认；什么都没交回时报错", { timeout: 10_000 }, async t => {
  const upstream = await fakeUpstream(t);
  const phases = [];
  const fromText = edit(upstream, { onPhase: phase => phases.push(phase) });
  const first = await upstream.next();
  first.write('```json\n{"ops":[{"op":"replace","id":"date0001","text":"12 月 3 日"}]}\n```');
  first.done();
  assert.equal((await fromText).blocks[1].text, "12 月 3 日");
  assert.deepEqual(phases, ["writing"]);

  const empty = edit(upstream);
  const second = await upstream.next();
  second.write("好的，我来整理一下。");
  second.done();
  await assert.rejects(empty, /没有交回改动/);
});

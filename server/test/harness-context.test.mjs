import assert from "node:assert/strict";
import { Readable } from "node:stream";
import { test } from "node:test";
import { createHostedContextBuilder } from "../src/harness/context/hosted-context.mjs";

function fixture(rows = []) {
  const calls = [];
  const messages = {
    history: (roomId, seq) => { calls.push(["history", roomId, seq]); return structuredClone(rows); },
    modelHistory: (roomId, id) => { calls.push(["branch", roomId, id]); return structuredClone(rows); },
    latestPurpose: () => ({ text: "先前笔记" }),
    get: (_, id) => ({ text: id === "base" ? "指定作品基线" : "原始要求" }),
  };
  const reads = [];
  const streams = [];
  const storage = { get: async (key, { signal }) => {
    reads.push(key);
    signal.throwIfAborted();
    const stream = Readable.from([Buffer.from([1, 2, 3])]);
    streams.push(stream);
    return { stream, size: 3 };
  } };
  const build = createHostedContextBuilder({ messages, storage, roleName: { owner: "房主", editor: "编辑" },
    readMembers: () => [{ name: "甲", role: "owner" }, { name: "乙", role: "editor" }],
    readRecentWorks: () => [{ id: "version", title: "公共作品" }],
  });
  const room = { id: "public-room", name: "共同展厅", private_chat: false };
  const trigger = { id: "latest", roomId: room.id, seq: 30, text: "最新要求" };
  return { build, calls, reads, streams, room, trigger, storage };
}
function row(text, rest = {}) { return { id: "older", kind: "user", text, author_name: "甲", attachments: [], ...rest }; }

test("M1-06 私人模型聊天只读选定分支、工作区时间线截24条，空AI回复不占上下文", async () => {
  const f = fixture([row("", { kind: "ai" }), ...Array.from({ length: 30 }, (_, i) => row(`内容${i}`))]);
  const personal = { ...f.room, private_chat: true, model_chat: true };
  const branch = await f.build(personal, f.trigger, { options: {} }, false);
  assert.equal(f.calls[0][0], "branch");
  assert.equal(branch.request.messages.length, 30, "分支reader自身已有LIMIT24，builder不在另一维度截断");
  const timeline = await f.build({ ...personal, model_chat: false }, f.trigger, { options: {} }, false);
  assert.equal(f.calls[1][0], "history");
  assert.equal(timeline.request.messages.length, 23, "时间线24条内的空AI回复被过滤");
  assert.equal(timeline.request.messages.at(-1).content, "内容0");
  assert.ok(!f.calls.some(call => call[1] !== f.trigger.roomId));
});

test("M1-06 24000字符预算按Unicode码点计算，保留最近记录与顺序", async () => {
  const f = fixture([row("🧭".repeat(12_000)), row("🧭".repeat(12_000)), row("超预算的旧记录")]);
  const result = await f.build({ ...f.room, private_chat: true }, f.trigger, { options: {} }, false);
  assert.equal(result.request.messages.length, 2);
  assert.equal(Array.from(result.request.messages.map(message => message.content).join("")).length, 24_000);
});

test("M1-06 公共上下文保留成员身份、作品引用及@剥离，单人意见不变共识", async () => {
  const f = fixture([row("@CoCraft AI 请给建议", { id: "latest", askAi: true }), row("乙的意见", { author_name: "乙" })]);
  f.trigger.askAi = true;
  const result = await f.build(f.room, f.trigger, { groupAi: true, instructions: "共享助手规则" }, false);
  const input = JSON.parse(result.request.prompt);
  assert.match(result.request.system, /甲（房主）.*乙（编辑）/);
  assert.match(result.request.system, /不要把一个人的意见说成共识/);
  assert.match(result.request.system, /共享助手规则/);
  assert.equal(input.messages.at(-1).content, "甲（向 CoCraft AI 提问）：请给建议");
  assert.deepEqual(input.works, [{ id: "version", title: "公共作品" }]);
});

test("M1-06 视觉读取仍限最近三条中的四张，顺序稳定并关闭所有存储流", async () => {
  const file = index => ({ storage_key: `file-${index}`, size: 3, media_type: "image/png" });
  const f = fixture([row("最近", { attachments: [file(0), file(1), file(2)] }), row("较近", { attachments: [file(3), file(4)] }),
    row("再前"), row("过旧", { attachments: [file(5)] })]);
  const result = await f.build(f.room, f.trigger, { groupAi: true, vision: true }, false, new AbortController().signal);
  assert.deepEqual(f.reads, ["file-0", "file-1", "file-2", "file-3"]);
  assert.equal(result.request.messages[0].content.filter(part => part.type === "image").length, 4);
  assert.ok(f.streams.every(stream => stream.destroyed));
  f.reads.length = 0;
  const disabled = await f.build(f.room, f.trigger, { groupAi: true, vision: false }, false);
  assert.equal(f.reads.length, 0);
  assert.match(disabled.request.prompt, /发了 3 张图片/);
});

test("M1-06 图片大小不一致显式失败并关闭流，取消不吞错", async () => {
  const f = fixture([row("图", { attachments: [{ storage_key: "broken", size: 4, media_type: "image/png" }] })]);
  await assert.rejects(f.build(f.room, f.trigger, { groupAi: true, vision: true }, false, new AbortController().signal), /大小与记录不一致/);
  assert.ok(f.streams[0].destroyed);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(f.build(f.room, f.trigger, { groupAi: true, vision: true }, false, controller.signal), { name: "AbortError" });
});

test("M1-06 笔记和作品操作沿用独立输入，指定基线不换成最新采用版", async () => {
  const f = fixture([row("原话".repeat(300), { seq: 9 })]);
  const notes = await f.build(f.room, { ...f.trigger, purpose: "notes" }, { groupAi: true }, false);
  const discussion = JSON.parse(notes.request.prompt);
  assert.equal(discussion.discussion[0].text.length, 450);
  assert.equal(discussion.previous, "先前笔记");
  const operation = await f.build(f.room, { ...f.trigger, purpose: "operation", replyTo: "source", data: { baseId: "base" } },
    { groupAi: false, options: { additionalSystem: "创作规则" } }, false);
  assert.deepEqual(JSON.parse(operation.request.prompt), { request: "最新要求", source: "原始要求", version: "指定作品基线" });
  assert.match(operation.request.system, /创作规则/);
});

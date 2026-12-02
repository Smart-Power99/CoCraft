import assert from "node:assert/strict";
import test from "node:test";
import { joinMarkdown, splitMarkdown } from "../src/hosted/auto-markdown.mjs";
import { applyPatch } from "../src/hosted/auto-patch-editor.mjs";

test("Markdown 分块原样保留换行、空白、列表、表格、引用和代码", () => {
  const markdown = [
    "", "  ", "# 上海行程  ", "", "第一段  ", "下一行", " ", "- 带水", "  - 带杯子", "", "- 带地图",
    "", "| 项目 | 价格 |", "| :- | -: |", "| 奶茶 \\| 咖啡 | 50 |", "", "> 引用", "> 第二行",
    "", "~~~md", "# 这是代码里的标题", "", "~~~", "", "    缩进代码  ", " \t",
  ].join("\r\n");
  const snapshot = splitMarkdown(markdown);
  assert.deepEqual(snapshot.blocks.map(({ type }) => type), ["heading", "paragraph", "list", "table", "quote", "code", "code"]);
  assert.equal(joinMarkdown(snapshot), markdown);
  assert.equal(snapshot.blocks[2].text, "- 带水\r\n  - 带杯子\r\n\r\n- 带地图");
  for (const input of ["", "  \r\n\t", "正文", "\n正文\r末行  \r\n\r", "```md\n未结束的围栏\n\n", "  > 引用\r\n> 第二行\n"]) {
    assert.equal(joinMarkdown(splitMarkdown(input)), input);
  }
});

test("补丁识别别名和临时 id，顺序插块并宽容处理缺失的块 id", () => {
  const snapshot = { title: "行程", ...splitMarkdown("# 行程\r\n\r\n## 时间\r\n明天  \r\n\r\n## 人员\r\n阿周") };
  const [title, time, date, people, attendee] = snapshot.blocks;
  const patch = { ops: [
    { op: "UPDATE", id: date.id, text: "后天  " },
    { op: "add", id: "n1", after: "root", type: "h2", text: "交通\n高铁" },
    { op: "insert", id: "n2", after: "n1", type: "bullet", text: "- 9 点出发" },
    { op: "insert", after: "root", text: "- 带身份证" },
    { op: "delete", id: "missing" }, { op: "remove", id: attendee.id },
    { op: "replace", id: "missing", text: "预算每人 800 元" },
    { op: "insert", after: "missing", text: "自行订票" },
  ] };
  const preview = applyPatch(snapshot, patch, { idPrefix: "P" });
  assert.deepEqual(preview.blocks.map(({ id }) => id), [
    title.id, "P0000001", "P0000003", "P0000002", "P0000004", time.id, date.id, people.id, "P0000005", "P0000006",
  ]);
  assert.equal(preview.typingId, "P0000006");
  assert.match(preview.markdown, /## 时间\r\n后天  /);
  assert.match(preview.markdown, /## 交通\r\n\r\n- 9 点出发/);
  assert.match(preview.markdown, /预算每人 800 元\r\n\r\n自行订票$/);
  assert.equal(joinMarkdown(snapshot), "# 行程\r\n\r\n## 时间\r\n明天  \r\n\r\n## 人员\r\n阿周");
  assert.equal(applyPatch(snapshot, { no_change: "闲聊" }).changed, false);
  const added = applyPatch(null, { title: "上海行程", ops: [{ op: "insert", text: "## 时间\n明天" }] });
  assert.equal(added.markdown, "# 上海行程\n\n## 时间\n\n明天");
  assert.equal(applyPatch(snapshot, { title: "周末行程" }).markdown, "# 周末行程\r\n\r\n## 时间\r\n明天  \r\n\r\n## 人员\r\n阿周");
  assert.throws(() => applyPatch(null, { ops: [{ op: "insert", text: "行".repeat(30_000) }] }), /长度无效/);
});

test("人工版本中的原样块可重用 id，改动过或重复的块保留人工内容", () => {
  const base = splitMarkdown("# 方案\n\n同一段\n\n同一段\n\n原来在上海\n\n阿周负责订车票");
  const human = { title: "人的方案", ...splitMarkdown("# 人的方案\n\n新增正文\n\n同一段\n\n改去苏州\n\n阿周负责订车票", base.blocks) };
  const result = applyPatch(human, { title: "AI 的标题", ops: [
    { op: "delete", id: base.blocks[1].id },
    { op: "replace", id: base.blocks[3].id, text: "虹桥站集合" },
    { op: "replace", id: base.blocks[4].id, text: "阿周负责订高铁票" },
  ] }, { rebase: true });
  assert.equal(result.markdown, "# 人的方案\n\n新增正文\n\n同一段\n\n改去苏州\n\n阿周负责订高铁票\n\n虹桥站集合");
});

test("文首新小节保留作品标题，Setext 标题与原始空白可原样拼回", () => {
  const text = "已有正文。\n\n成员分工\n---------\n\n阿周订票";
  const snapshot = { title: "周末出行", ...splitMarkdown(text) };
  assert.deepEqual(snapshot.blocks.map(({ type }) => type), ["paragraph", "heading", "paragraph"]);
  assert.equal(joinMarkdown(snapshot), text);
  const result = applyPatch(snapshot, { ops: [{ op: "insert", after: "root", text: "## 时间\n明天" }] });
  assert.equal(result.title, "周末出行");
  assert.equal(result.markdown, "# 周末出行\n\n## 时间\n\n明天\n\n" + text);
});

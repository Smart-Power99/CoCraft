import assert from "node:assert/strict";
import { test } from "node:test";
import { blockHash } from "../src/hosted/artifacts/blocks.mjs";
import { changedCount, describeChange, diffTrees } from "../src/hosted/artifacts/diff.mjs";

const idOf = key => key.padStart(8, "0");

function diff(from, to) {
  const contents = new Map();
  function snapshot(tokens, title) {
    const tree = tokens.map(token => {
      const [key, text = key] = token.split(":", 2);
      const type = /^#{1,3} /.test(text) ? "heading" : "paragraph";
      const hash = blockHash(type, text);
      contents.set(hash, { type, text });
      return Object.freeze({ id: idOf(key), hash });
    });
    return Object.freeze({ title, tree: Object.freeze(tree) });
  }
  return diffTrees({
    from: from === null ? null : snapshot(from, "旧标题"),
    to: snapshot(to, "新标题"),
    blockOf: hash => contents.get(hash),
  });
}

const comparisons = [
  {
    name: "没有基线时全部新增",
    from: null,
    to: ["a:# 初稿", "b:活动内容"],
    order: [["a", "added"], ["b", "added"]],
    stats: { added: 2, removed: 0, changed: 0 },
  },
  {
    name: "只改标题时块保持原样",
    from: ["a", "b"],
    to: ["a", "b"],
    order: [["a", "same"], ["b", "same"]],
    stats: { added: 0, removed: 0, changed: 0 },
  },
  {
    name: "新增、修改和连续删除各自计数",
    from: ["a", "b", "c", "d"],
    to: ["x", "a:重新安排", "d", "y"],
    order: [["x", "added"], ["a", "changed"], ["b", "removed"], ["c", "removed"], ["d", "same"], ["y", "added"]],
    stats: { added: 2, removed: 2, changed: 1 },
  },
  {
    name: "删除的块随各自前驱移动，开头删除的块放在首位",
    from: ["p", "q", "a", "r", "b", "t", "c", "u"],
    to: ["z", "c", "a", "b"],
    order: [
      ["p", "removed"], ["q", "removed"], ["z", "added"], ["c", "moved"], ["u", "removed"],
      ["a", "same"], ["r", "removed"], ["b", "same"], ["t", "removed"],
    ],
    stats: { added: 1, removed: 5, changed: 0 },
  },
  {
    name: "完全替换时，删除项按原顺序列在新增项前面",
    from: ["a", "b"],
    to: ["c", "d"],
    order: [["a", "removed"], ["b", "removed"], ["c", "added"], ["d", "added"]],
    stats: { added: 2, removed: 2, changed: 0 },
  },
  {
    name: "纯重排使用 LCS，等长时匹配目标版本中靠前的块",
    from: ["a", "b", "c"],
    to: ["b", "a", "c"],
    order: [["b", "same"], ["a", "moved"], ["c", "same"]],
    stats: { added: 0, removed: 0, changed: 0 },
  },
  {
    name: "重排时同时改动内容的块算修改",
    from: ["a", "b", "c"],
    to: ["b", "a:新内容", "c"],
    order: [["b", "same"], ["a", "changed"], ["c", "same"]],
    stats: { added: 0, removed: 0, changed: 1 },
  },
  {
    name: "比较两个空作品",
    from: [], to: [], order: [],
    stats: { added: 0, removed: 0, changed: 0 },
  },
];

for (const { name, from, to, order, stats } of comparisons) {
  test(`版本差异：${name}`, () => {
    const result = diff(from, to);
    assert.deepEqual(result.entries.map(({ id, status }) => [id, status]), order.map(([key, status]) => [idOf(key), status]));
    assert.deepEqual(result.stats, stats);
    assert.equal(changedCount(result.stats), order.filter(([, status]) => ["added", "removed", "changed"].includes(status)).length);
  });
}

test("差异返回两边的完整块以及删除或新增对应的 null", () => {
  const { entries } = diff(["a:原来的安排\n原文第二行", "b:删除这块", "c:共享"], ["a:### 新安排", "c:共享", "x:新段落"]);
  assert.deepEqual(entries, [
    {
      id: idOf("a"), status: "changed",
      from: { id: idOf("a"), type: "paragraph", text: "原来的安排\n原文第二行" },
      to: { id: idOf("a"), type: "heading", text: "### 新安排" },
    },
    { id: idOf("b"), status: "removed", from: { id: idOf("b"), type: "paragraph", text: "删除这块" }, to: null },
    {
      id: idOf("c"), status: "same",
      from: { id: idOf("c"), type: "paragraph", text: "共享" }, to: { id: idOf("c"), type: "paragraph", text: "共享" },
    },
    { id: idOf("x"), status: "added", from: null, to: { id: idOf("x"), type: "paragraph", text: "新段落" } },
  ]);
});

for (const [from, to, expected] of [
  [["a:原文", "b:## 旧安排"], ["a:新段落", "b:## 时间安排"], "改了「时间安排」等 2 块"],
  [null, ["a:# 初稿"], "新增 1 块"],
  [["a:# 旧稿"], [], "删了 1 块"],
  [["a:旧内容"], ["a:一二三四五六七八九十甲🎉后续"], "改了「一二三四五六七八九十甲🎉」"],
  [["a:保留", "b:### 旧标题"], ["a:保留", "c:新段落"], "改了「旧标题」等 2 块"],
  [["a:旧内容"], ["a:"], "改了 1 块"],
  [["a", "b", "c"], ["c", "a", "b"], "调整了 1 块的顺序"],
  [["a"], ["a"], "没有块改动"],
]) {
  test(`变更说明：${expected}`, () => {
    const { entries } = diff(from, to);
    const blockOf = () => assert.fail("差异条目已经包含全文");
    assert.equal(describeChange({ entries, blockOf }), expected);
  });
}

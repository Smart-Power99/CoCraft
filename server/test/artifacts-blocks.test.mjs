import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import {
  BLOCK_TYPES, LIMITS, BlockError, blockHash, isBlockId, newBlockId, normalizeText, splitMarkdown,
  validateBlocks, validateTitle,
} from "../src/hosted/artifacts/blocks.mjs";

const paragraph = { id: "b4Xk2p9q", type: "paragraph", text: "甲" };
const blockError = { name: "BlockError", code: "block_invalid", message: /[\u4e00-\u9fff]/ };

test("规范化文本，哈希包含类型，生成八位 base62 id", () => {
  assert.equal(normalizeText(" \t甲\r\n  乙\r丙  \r\n"), "甲\n  乙\n丙");
  const expected = createHash("sha256").update("paragraph\n甲\n乙").digest("hex");
  assert.equal(blockHash("paragraph", " 甲\r\n乙 \n"), expected);
  assert.notEqual(blockHash("quote", "甲\n乙"), expected);
  assert.match(newBlockId(), /^[0-9A-Za-z]{8}$/);
  assert.equal(isBlockId("0AZaz019"), true);
  for (const id of ["short", "longer123", "abcd-123", "abcdefgh\n", 12345678, null]) {
    assert.equal(isBlockId(id), false);
  }
});

test("返回新的规范化块数组，保留合法的空文段和 Unicode 字符", () => {
  assert.deepEqual(BLOCK_TYPES, ["heading", "paragraph", "list", "quote", "table", "code"]);
  assert.deepEqual(LIMITS, { maxBlocks: 400, maxText: 8000, maxTitle: 60 });
  const input = Object.freeze([
    Object.freeze({ ...paragraph, text: "  甲\r乙 ", extra: "忽略" }),
    Object.freeze({ id: "b4Xk2p9r", type: "heading", text: "  ### 标题 " }),
    Object.freeze({ id: "b4Xk2p9s", type: "paragraph", text: "  " }),
  ]);
  const result = validateBlocks(input);
  assert.notEqual(result, input);
  assert.notEqual(result[0], input[0]);
  assert.deepEqual(result, [
    { ...paragraph, text: "甲\n乙" },
    { id: "b4Xk2p9r", type: "heading", text: "### 标题" },
    { id: "b4Xk2p9s", type: "paragraph", text: "" },
  ]);
  assert.deepEqual(validateBlocks([]), []);
  assert.equal(validateBlocks([{ ...paragraph, text: "🎉".repeat(8000) }])[0].text, "🎉".repeat(8000));
  assert.deepEqual(validateBlocks([paragraph], { maxBlocks: 1, maxText: 1 }), [paragraph]);
});

for (const [name, blocks, limits] of [
  ["列表类型", null],
  ["稀疏列表", Array(1)],
  ["块类型", [null]],
  ["非法 id", [{ ...paragraph, id: "b4Xk!p9q" }]],
  ["重复 id", [paragraph, paragraph]],
  ["非法块类型", [{ ...paragraph, type: "image" }]],
  ["文本类型", [{ ...paragraph, text: 1 }]],
  ["四级标题", [{ ...paragraph, type: "heading", text: "#### 标题" }]],
  ["井号后缺空格", [{ ...paragraph, type: "heading", text: "#标题" }]],
  ["标题只有井号", [{ ...paragraph, type: "heading", text: "# " }]],
  ["长度超限", [{ ...paragraph, text: "🎉".repeat(8001) }]],
  ["数量超限", Array.from({ length: 401 }, (_, index) => ({ ...paragraph, id: String(index).padStart(8, "0") }))],
  ["自定义长度超限", [{ ...paragraph, text: "甲乙" }], { maxText: 1 }],
  ["自定义数量超限", [paragraph], { maxBlocks: 0 }],
]) {
  test(`块校验拒绝${name}`, () => {
    assert.throws(() => validateBlocks(blocks, limits), error =>
      error instanceof BlockError && error.code === blockError.code && blockError.message.test(error.message));
  });
}

test("作品标题去掉首尾空白，接受 1 到 60 个字符", () => {
  assert.equal(validateTitle(" 甲\r\n"), "甲");
  assert.equal(validateTitle(` ${"🎉".repeat(60)} `), "🎉".repeat(60));
  for (const title of [null, 5, " \n ", "🎉".repeat(61)]) {
    assert.throws(() => validateTitle(title), blockError);
  }
});

const markdownCases = [
  {
    name: "顶层段落、标题和多余空行",
    md: " \r\n## 行程\r第一段\r\n续行\n \t \n\n第二段\n### 交通\n# 备注\n\n ",
    parts: [
      ["heading", "## 行程"], ["paragraph", "第一段\n续行"], ["paragraph", "第二段"],
      ["heading", "### 交通"], ["heading", "# 备注"],
    ],
  },
  {
    name: "连续列表、缩进续行和引用",
    md: "行前说明\n- 集合\n  带水\n    - 分组\n+ 出发\n2. 拍照\n3) 用餐\n\n> 下雨\n>\n> 则顺延\n收尾",
    parts: [
      ["paragraph", "行前说明"], ["list", "- 集合\n  带水\n    - 分组\n+ 出发\n2. 拍照\n3) 用餐"],
      ["quote", "> 下雨\n>\n> 则顺延"], ["paragraph", "收尾"],
    ],
  },
  {
    name: "带对齐标记的表格、转义竖线和新标题",
    md: "地点 \\| 别名 | 时间\n:--- | ---:\n南门 | 14:00\n| 北门 | 16:00 |\n# 说明 | 备注",
    parts: [
      ["table", "地点 \\| 别名 | 时间\n:--- | ---:\n南门 | 14:00\n| 北门 | 16:00 |"],
      ["heading", "# 说明 | 备注"],
    ],
  },
  {
    name: "普通竖线没有表头分隔行",
    md: "甲 | 乙\n丙 | 丁\n\n#### 四级标题\n#无空格",
    parts: [["paragraph", "甲 | 乙\n丙 | 丁"], ["paragraph", "#### 四级标题\n#无空格"]],
  },
  {
    name: "代码围栏中的空行、伪标题和较短围栏",
    md: "介绍\n````js\n// 甲\n\n# 仍然是代码\n```\n- 也是代码\n````\n后记",
    parts: [
      ["paragraph", "介绍"], ["code", "````js\n// 甲\n\n# 仍然是代码\n```\n- 也是代码\n````"],
      ["paragraph", "后记"],
    ],
  },
  {
    name: "未闭合的三个反引号围栏保留余下内容",
    md: "```\n第一行\n\n第二行\n ",
    parts: [["code", "```\n第一行\n\n第二行"]],
  },
  { name: "只有空白", md: " \t\n \r\n", parts: [] },
];

for (const { name, md, parts } of markdownCases) {
  test(`Markdown 分块保留${name}`, () => {
    const blocks = splitMarkdown(md);
    assert.deepEqual(blocks.map(({ type, text }) => [type, text]), parts);
    assert.equal(new Set(blocks.map(({ id }) => id)).size, blocks.length);
    assert.deepEqual(validateBlocks(blocks), blocks);
  });
}

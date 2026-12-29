import { test } from "node:test";
import assert from "node:assert/strict";
import { displayMarkdown, openFence, workTitle } from "../src/lib/stream-markdown.ts";

test("unfinished prose renders with closed styling but completed text stays exact", () => {
  for (const state of ["streaming", "interrupted"] as const) {
    assert.equal(displayMarkdown("- **09:30　入场", state), "- **09:30　入场**");
    assert.equal(displayMarkdown("写入 `main.ts", state), "写入 `main.ts`");
    assert.equal(displayMarkdown("请参阅 [操作手册](https://ex", state), "请参阅 操作手册");
  }
  assert.equal(displayMarkdown("前文 **", "streaming").trim(), "前文");
  assert.equal(displayMarkdown("前文 **", "interrupted"), "前文 **");
  assert.equal(displayMarkdown("- **测试"), "- **测试");
});
test("keep source samples intact and only mend the final paragraph", () => {
  for (const text of [
    "```md\n**示例文字 ",
    "~~~html\n<p>**示例",
    "    **缩进代码",
    "````html\n```\n**正文 ",
  ]) {
    assert.equal(displayMarkdown(text, "streaming"), text);
  }
  const code = "```md\n**未闭合\n```\n\n";
  assert.equal(displayMarkdown(code + "**花园", "streaming"), code + "**花园**");
});
test("preview readiness follows the enclosing fence independently of later text", () => {
  for (const block of [
    "```html",
    "~~~js\nconst a=1",
    "````md\n```",
    "```html\n~~~",
    "```html\n</html>```",
  ]) {
    assert.equal(openFence(block), true, block);
  }
  for (const block of [
    "```html\n<h1>hello</h1>\n  ````\n",
    "~~~js\n> code\n> ~~~",
    "    indented",
    "short",
  ]) {
    assert.equal(openFence(block), false, block);
  }
});
test("artifact labels use plain titles without rendering source markup", () => {
  assert.equal(workTitle("html", "<TITLE>  五月  花园 </TITLE>"), "五月 花园");
  assert.equal(workTitle("html", "<title>未写完"), undefined);
  assert.equal(workTitle("md", "# 参观手记\n正文"), "参观手记");
  assert.equal(workTitle("tsx", "export default function Garden(){}"), "Garden");
});

import { test } from "node:test";
import assert from "node:assert/strict";
import { changes } from "../src/lib/changes.ts";
import { previewKey, workOptions, type Preview } from "../src/components/preview.ts";

test("source comparison keeps whitespace, unchanged gaps and Unicode intact", () => {
  const before = "春天🌱\n  const count = 1;\n unchanged\nGarden party";
  const after = "夏天🌻\n  const count = 2;\n unchanged\nWinter outing";
  const spans = changes(before, after)!;
  assert.equal(
    spans
      .filter((s) => !s.added)
      .map((s) => s.value)
      .join(""),
    before,
  );
  assert.equal(
    spans
      .filter((s) => !s.removed)
      .map((s) => s.value)
      .join(""),
    after,
  );
  assert(spans.some((s) => !s.removed && !s.added && s.value.includes("unchanged")));
  assert.deepEqual(changes(after, after), []);
  assert.equal(changes("a".repeat(1000001), after), undefined);
});
test("draft keys separate same-name messages and file versions", () => {
  const name = "预览.tsx",
    text = "hello";
  const keys = [
    { inlineId: "a" },
    { inlineId: "b" },
    { url: "/sessions/1/files/1" },
    { url: "/sessions/1/files/2" },
  ].map((item) => previewKey({ name, text, ...item }));
  assert.equal(new Set(keys).size, 4);
});

test("workspace distinguishes repeated blocks and marks only the edited item", () => {
  const works = new Map<string, Preview>([
    ["a", { name: "预览.tsx", inlineId: "a" }],
    ["b", { name: "预览.mermaid", inlineId: "b" }],
    ["c", { name: "预览.jsx", inlineId: "c" }],
  ]);
  const drafts = new Map([["c", ""]]);
  const blocks = workOptions(works, drafts);
  assert.deepEqual(
    blocks.map((o) => o.label),
    ["React 组件 · 1", "Mermaid 图表", "React 组件 · 2"],
  );
  assert(blocks.every((o) => o.group === undefined));
  assert.deepEqual(
    blocks.filter((o) => o.detail).map((o) => o.value),
    ["c"],
  );
  works.set("/a", { name: "邀请函.html", url: "/a" });
  const mixed = workOptions(works, drafts);
  assert.equal(mixed[0]?.group, "消息作品");
  assert.equal(mixed.at(-1)?.group, "会话文件");
  assert.equal(mixed.at(-1)?.label, "邀请函.html");
});

test("the work picker uses readable titles, including duplicate names with different drafts", () => {
  const works = new Map<string, Preview>([
    ["one", { inlineId: "one", title: "邀请函", name: "预览.html" }],
    ["two", { inlineId: "two", title: "邀请函", name: "预览.html" }],
    ["three", { inlineId: "three", title: "参观手记", name: "预览.md" }],
  ]);
  const options = workOptions(works, new Map([["two", "edited"]]));
  assert.deepEqual(
    options.map((o) => o.label),
    ["邀请函 · 1", "邀请函 · 2", "参观手记"],
  );
  assert.equal(options[1]?.detail, "含本地修改");
});

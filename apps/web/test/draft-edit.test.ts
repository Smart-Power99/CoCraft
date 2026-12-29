import assert from "node:assert/strict";
import { test } from "node:test";
import { draftTarget, replaceDraft } from "../src/lib/draft-edit.ts";

test("selection rewrite preserves other occurrences, emoji and line breaks", () => {
  const text = "🌱 计划\n  计划  \n结尾";
  const part = draftTarget(text, [5, 12]);
  assert.equal(part.prompt, "计划");
  const next = replaceDraft(text, part, "执行清单");
  assert.equal(next.text, "🌱 计划\n  执行清单  \n结尾");
  assert.equal(next.text.slice(...next.range), "执行清单");
});
test("whitespace selection never falls back to sending the entire draft", () => {
  assert.equal(draftTarget("a   b", [1, 4]).prompt, "");
  const text = "  写一段话\n";
  const part = draftTarget(text, [1, 1]);
  assert.equal(part.selected, false);
  assert.deepEqual(replaceDraft(text, part, "邀请函"), { text: "  邀请函\n", range: [5, 5] });
});

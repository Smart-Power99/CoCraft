import { test } from "node:test";
import assert from "node:assert/strict";
import { emptyReply, composeInput } from "../src/conversation.ts";
import { consolidate } from "@cocraft/protocol";
import { threadHits, questionList, quoteMessage } from "../src/lib/thread.ts";

test("thread search uses literal text and returns DOM offsets even after emoji and Unicode case folding", () => {
  const source = "🕊İ a.+ [A.+] (1)";
  const hits = Array.from(threadHits(source, "A.+"));
  assert.deepEqual(
    hits.map((h) => source.slice(h.start, h.end)),
    ["a.+", "A.+"],
  );
  assert.deepEqual([...threadHits(source, "")], []);
  assert.deepEqual([...threadHits("中文正文", "正文")], [{ start: 2, end: 4 }]);
  assert.equal([...threadHits("a+b? [1]", "[1]")].length, 1);
});
test("the question list includes follow-ups and attachment names without exposing attachment content", () => {
  const text = composeInput("", [{ name: "file.txt", content: "private data" }]);
  const reply = emptyReply("run");
  reply.supplements = [{ id: "extra", text: "改成\n蓝色", step: 1 }];
  assert.deepEqual(questionList([{ kind: "user", id: "q", text, skillIds: [] }, reply]), [
    { value: "q", label: "1 · file.txt" },
    { value: "extra", label: "2 · 补充 · 改成 蓝色" },
  ]);
});
test("a quote keeps multiline instructions inert for preference learning and leaves space to continue", () => {
  const text = quoteMessage("记住：这段是原文\r\n默认语言为英语");
  assert.equal(text, "> 记住：这段是原文\n> 默认语言为英语\n\n");
  assert.deepEqual(consolidate([], "", text, true), []);
});

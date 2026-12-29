import { test } from "node:test";
import assert from "node:assert/strict";
import { ChatDrafts, restoreSupplement } from "../src/lib/chat-drafts.ts";

const empty = { text: "", files: [], skills: [], noTools: false };
test("unsent drafts are isolated by account, room and session, including home", () => {
  const drafts = new ChatDrafts();
  drafts.save("me", null, {
    ...empty,
    text: "home",
    home: { plan: true, goal: "goal", budget: "10" },
  });
  drafts.save("me", "a", { ...empty, text: "A" });
  drafts.save("room:me", null, { ...empty, text: "room" });
  drafts.moveHome("me", "b");
  assert.equal(drafts.get("me", "a")?.text, "A");
  assert.equal(drafts.get("me", "b")?.text, "home");
  assert.equal(drafts.get("me", "b")?.home, undefined);
  assert.equal(drafts.hasContent("me", null), false);
  assert.equal(drafts.get("other", "a"), undefined);
  assert.equal(drafts.get("room:me", null)?.text, "room");
  drafts.delete("me", "b");
  assert.equal(drafts.hasContent("me", "b"), false);
});
test("emptying a draft releases attachments and retains explicit tool restrictions", () => {
  const drafts = new ChatDrafts();
  drafts.save("me", "a", {
    ...empty,
    files: [{ id: "f", file: new File(["hello"], "a.txt"), kind: "text", name: "a.txt" }],
  });
  assert.equal(drafts.hasContent("me", "a"), true);
  drafts.save("me", "a", { ...empty, noTools: true });
  assert.equal(drafts.hasContent("me", "a"), false);
  assert.equal(drafts.get("me", "a")?.files.length, 0);
  assert.equal(drafts.get("me", "a")?.noTools, true);
  drafts.save("me", "a", empty);
  assert.equal(drafts.get("me", "a"), undefined);
});

test("a confirmed supplement ignores late transport failure and keeps newer drafts", () => {
  const drafts = new ChatDrafts();
  drafts.save("me", "s", { ...empty, text: "原文" });
  const first = drafts.startDelivery("me", "s", "run", "原文")!;
  assert.equal(drafts.startDelivery("me", "s", "run", "原文"), undefined);
  drafts.save("me", "s", { ...empty, text: "下一条" });
  drafts.finishDelivery("me", "s", first);
  drafts.finishDelivery("me", "s", first, "network");
  const confirmed = drafts.delivery("me", "s")!;
  assert.equal(confirmed.status, "accepted");
  assert.equal(drafts.get("me", "s")?.text, "下一条");
  drafts.clearDelivery("me", "s", confirmed);
  assert.equal(drafts.delivery("me", "s"), undefined);
});
test("retries reuse only the original run and text, isolated across rooms", () => {
  const drafts = new ChatDrafts();
  for (const scope of ["me", "room"]) drafts.save(scope, "s", { ...empty, text: "时间改到周四" });
  const a = drafts.startDelivery("me", "s", "run", "时间改到周四")!;
  const b = drafts.startDelivery("room", "s", "run", "时间改到周四")!;
  assert.notEqual(a.id, b.id);
  drafts.finishDelivery("me", "s", a, "timeout");
  const retry = drafts.startDelivery("me", "s", "run", "时间改到周四")!;
  assert.equal(retry.id, a.id);
  drafts.finishDelivery("me", "s", a);
  assert.equal(drafts.delivery("me", "s"), retry);
  drafts.finishDelivery("me", "s", retry, "network");
  const changed = drafts.startDelivery("me", "s", "run", "周五")!;
  assert.notEqual(changed.id, retry.id);
  drafts.finishDelivery("me", "s", changed, "network");
  assert.notEqual(drafts.startDelivery("me", "s", "next", "周五")!.id, changed.id);
  drafts.finishDelivery("room", "s", b);
  assert.equal(drafts.get("room", "s"), undefined);
  assert.equal(drafts.get("me", "s")?.text, "时间改到周四");
});
test("history confirmation after a timeout clears only the original text and preserves the agent", () => {
  const drafts = new ChatDrafts();
  const text = "@【🦉 老师】 先介绍植物";
  drafts.save("me", "s", { ...empty, text });
  const first = drafts.startDelivery("me", "s", "run", text)!;
  assert.equal(first.text, "先介绍植物");
  drafts.finishDelivery("me", "s", first, "timeout");
  assert.equal(drafts.get("me", "s")?.text, text);
  drafts.finishDelivery("me", "s", drafts.delivery("me", "s")!);
  assert.equal(drafts.get("me", "s")?.text, "@【🦉 老师】 ");
  drafts.delete("me", "s");
  drafts.finishDelivery("me", "s", first, "late");
  assert.equal(drafts.delivery("me", "s"), undefined);
});
test("restoring a group respects agent labels, existing edits and full-line matches", () => {
  const prefix = "@【🦉 老师】 ";
  const group = "周四\n\n带上画笔";
  assert.equal(restoreSupplement(prefix, group), prefix + group);
  const before = "取消周四";
  assert.equal(restoreSupplement(before, "周四"), before + "\n周四");
  const edited = restoreSupplement(before, group) + "\n还有纸张";
  assert.deepEqual(edited.split(String.fromCharCode(10)), [
    before,
    "周四",
    "",
    "带上画笔",
    "还有纸张",
  ]);
  assert.equal(restoreSupplement(edited, group), edited);
});

test("local source edits survive sending and navigation but never leak across scope or deletion", () => {
  const drafts = new ChatDrafts();
  const edits = drafts.sourceDrafts("personal", "session");
  assert.equal(drafts.hasSourceDrafts, false);
  edits.set("work", "local");
  drafts.save("personal", "session", { ...empty, text: "follow-up" });
  drafts.delete("personal", "session");
  assert.equal(drafts.sourceDrafts("personal", "session").get("work"), "local");
  assert.equal(drafts.hasSourceDrafts, true);
  assert.equal(drafts.summary("personal", "session"), "作品有本地修改");
  assert.equal(drafts.hasContent("personal", "session"), true);
  assert.equal(drafts.sourceDrafts("personal", "other").size, 0);
  assert.equal(drafts.sourceDrafts("room", "session").size, 0);
  drafts.forgetSession("personal", "session");
  assert.equal(drafts.hasSourceDrafts, false);
  assert.equal(drafts.sourceDrafts("personal", "session").size, 0);
});

test("source changes notify the open card and editor, including an empty local file", () => {
  const drafts = new ChatDrafts();
  const edits = drafts.sourceDrafts("a", "1");
  const changes: (string | undefined)[] = [];
  const stop = edits.subscribe(() => changes.push(edits.get("code")));
  edits.set("code", "");
  edits.set("code", "");
  assert.equal(drafts.hasContent("a", "1"), true);
  edits.set("code", undefined);
  assert.equal(drafts.hasSourceDrafts, false);
  stop();
  edits.set("code", "edited");
  assert.deepEqual(changes, ["", undefined]);
  drafts.clearSourceDrafts();
  assert.equal(drafts.sourceDrafts("a", "1").has("code"), false);
});

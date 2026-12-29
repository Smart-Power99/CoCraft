import { test } from "node:test";
import assert from "node:assert/strict";
import {
  combineSessions,
  groupSessions,
  sessionTime,
  matchesSession,
} from "../src/lib/session-list.ts";
import { ChatDrafts } from "../src/lib/chat-drafts.ts";
import { fileIndex, fileReference } from "../src/components/fileSeries.ts";

const session = (day: number) => {
  const updatedAt = new Date(2026, 2, day, 0, 5).toISOString();
  return { id: String(day), title: null, updatedAt, createdAt: updatedAt };
};

test("groups sessions by local calendar days and preserves server order across overlapping pages", () => {
  const now = new Date(2026, 2, 10);
  const records = combineSessions([session(10), session(9)], [session(9), session(4), session(3)]);
  assert.deepEqual(
    groupSessions(records, now).map((group) => [group.label, group.items.map((item) => item.id)]),
    [
      ["今天", ["10"]],
      ["昨天", ["9"]],
      ["最近 7 天", ["4"]],
      ["更早", ["3"]],
    ],
  );
  assert.equal(sessionTime(records[0]!.updatedAt, now), "00:05");
});
test("drawer matches project names, drafts and attachment names only in the requested scope", () => {
  const drafts = new ChatDrafts();
  drafts.save("me", "1", {
    text: "@【编辑】 资料\n整理",
    skills: [],
    noTools: false,
    files: [{ id: "1", file: new File(["x"], "Map.md"), name: "Map.md", kind: "text" }],
  });
  const summary = drafts.summary("me", "1");
  const chat = { title: null, projectName: "Picnic" };
  for (const key of ["picnic", "新对话", "资料 整理", "map.md"])
    assert.ok(matchesSession(chat, summary, key));
  for (const scope of ["someone", "room:me"])
    assert.equal(matchesSession(chat, drafts.summary(scope, "1"), "map.md"), false);
});
test("renamed historical files and unrelated same-name uploads retain their own identity", () => {
  const initial = { id: "a", name: "one.html" };
  const second = { id: "b", name: "two.html", parentId: "a" };
  const final = { id: "c", name: "three.html", parentId: "b" };
  const unrelated = { id: "d", name: "three.html" };
  const files = [unrelated, final, second, initial];
  assert.deepEqual(
    fileIndex(files).map((x) => [x.version, x.old, x.duplicate]),
    [
      [undefined, false, true],
      [3, false, true],
      [2, true, false],
      [1, true, false],
    ],
  );
  assert.equal(fileReference(initial, files), "「one.html（附件 ID a）」");
  assert.equal(fileReference(unrelated, files), "「three.html（附件 ID d）」");
  assert.equal(fileReference(final, [final, second, initial]), "「three.html」");
});

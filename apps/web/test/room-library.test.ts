import { test } from "node:test";
import assert from "node:assert/strict";
import { roomLibrary, keyOf, previewSequence } from "../src/rooms/room-library.ts";
import type { Item } from "../src/rooms/Board.tsx";

const a: Item = {
  id: "a",
  author: "m",
  title: "植物记录",
  body: "在南门领取纸笔，然后去温室集合。",
  onCanvas: true,
  kind: null,
  x: 0,
  y: 0,
  version: 1,
  createdAt: "",
};
const b = { ...a, id: "b", author: "n", body: "老路线", onCanvas: false };
const c = { ...a, id: "c", kind: "html" as const, title: "行程.html", body: "" };
const room = {
  cards: [a, b, c],
  people: [
    { id: "m", name: "Lin" },
    { id: "n", name: "Wei" },
  ],
};
const old = { id: "a", name: "第一份.md", kind: "text" as const, size: 30, runId: null };
const current = { ...old, id: "c", parentId: old.id, name: "植物记录" };
const personal = {
  sessionId: "s",
  files: [old, current, { ...old, id: "other", name: "行程.html", kind: "html" as const }],
};

test("room search combines member, type, filename and note text, and keeps duplicate titles distinct", () => {
  const found = roomLibrary(room, personal, " LIN  便签   温室 ", "all");
  assert.deepEqual(found.shared, [a]);
  assert.match(found.hints.get("a")!, /温室/);
  assert.equal(found.privateFiles.length, 0);
  assert(!found.duplicate(a));
  const all = roomLibrary(room, personal, "", "all");
  assert.deepEqual(all.shared, [c, b, a]);
  assert(all.duplicate(a));
  assert(!all.duplicate(c));
  assert.deepEqual(roomLibrary(room, personal, "网页", "canvas").shared, [c]);
  assert.deepEqual(roomLibrary(room, personal, "Wei", "removed").shared, [b]);
  assert.deepEqual(roomLibrary(room, personal, "温室", "private").privateFiles, []);
  assert.deepEqual(room.cards, [a, b, c]);
});
test("private search includes historical matches and separates files by session and revision", () => {
  const all = roomLibrary(room, personal, "", "private");
  assert.deepEqual(all.shared, []);
  assert.deepEqual(all.privateFiles.map(keyOf), ["s:other", "s:c"]);
  assert.deepEqual(all.revisions.get("c"), [old]);
  const history = roomLibrary(room, personal, "Markdown", "private");
  assert.deepEqual(history.privateFiles.map(keyOf), ["s:a"]);
  assert.equal(previewSequence(all, { sessionId: "other", file: current }, true), undefined);
});
test("preview follows the source order and never crosses from room into personal files", () => {
  const all = roomLibrary(room, personal, "", "all");
  assert.equal(previewSequence(all, a, true)?.next, c);
  assert.equal(previewSequence(all, c, true)?.previous, a);
  assert.equal(previewSequence(all, c, true)?.next, b);
  assert.equal(previewSequence(all, c, false)?.next, a);
  assert.equal(previewSequence(all, b, false), undefined);
  assert.equal(
    keyOf(previewSequence(all, { sessionId: "s", file: current }, true)!.next),
    "s:other",
  );
  const filtered = roomLibrary(room, personal, "植物", "all");
  assert.equal(previewSequence(filtered, b, true)?.next, a);
  assert.equal(previewSequence(filtered, c, true), undefined);
  assert.equal(previewSequence(filtered, c, false)?.next, a);
  assert.equal(
    previewSequence(roomLibrary({ ...room, cards: [a] }, personal, "", "all"), a, true),
    undefined,
  );
});

test("shared stacks keep separate copies, notes, access scopes and preview order", () => {
  const page = { ...c, title: "B.html" };
  const middle = { ...c, id: "middle", title: "A.html" };
  const copy = { ...page, id: "copy", author: "n", onCanvas: false };
  const source = { ...room, cards: [page, middle, copy, a, b] };
  const all = roomLibrary(source, personal, "", "all");
  assert.deepEqual(all.stacks.get("网页"), [[copy, page], [middle]]);
  assert.deepEqual(all.stacks.get("便签"), [[b], [a]]);
  assert.equal(previewSequence(all, copy, true)?.next, page);
  assert.equal(previewSequence(all, page, true)?.next, middle);
  assert.deepEqual(roomLibrary(source, personal, "", "canvas").stacks.get("网页"), [
    [middle],
    [page],
  ]);
  assert.deepEqual(roomLibrary(source, personal, "Lin", "all").stacks.get("网页"), [
    [middle],
    [page],
  ]);
  assert.deepEqual(roomLibrary(source, personal, "", "all", "name").stacks.get("网页"), [
    [middle],
    [copy, page],
  ]);
  assert.deepEqual(all.revisions.get("c"), [old]);
});

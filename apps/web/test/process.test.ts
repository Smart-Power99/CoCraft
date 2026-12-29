import { test } from "node:test";
import assert from "node:assert/strict";
import { visibleProcess, groupCalls, outputId, type Item } from "../src/lib/tool-process.ts";
const call = (id: string, name = "read", done = true) => ({
  kind: "tool" as const,
  key: id,
  tool: { id, name, done, args: {} },
});
test("groups three adjacent related calls without crossing prose or unfinished calls", () => {
  const calls = [call("1"), call("2", "find"), call("3", "grep")];
  const text: Item = { kind: "text", text: "note", key: "t", streaming: false };
  const rows = groupCalls([...calls, text, call("4"), call("5"), call("6", "read", false)]);
  assert.deepEqual(
    rows.map((row) => row.kind),
    ["group", "text", "tool", "tool", "tool"],
  );
  assert.deepEqual(rows[0]?.kind === "group" && rows[0].calls, calls);
});
test("groups MCP calls by server and preserves failed entries", () => {
  const first = call("1", "mcp__a__read");
  const failed = { ...first, key: "2", tool: { ...first.tool, id: "2", isError: true } };
  const rows = groupCalls([first, failed, call("3", "mcp__a__list"), call("4", "mcp__b__list")]);
  assert.equal(rows.length, 2);
  assert(rows[0]?.kind === "group" && rows[0].calls[1] === failed);
});
test("ignores failed, incomplete, remote and malformed file results", () => {
  const saved = { ...call("1", "text_create").tool, result: '{"id":"abc"}' };
  assert.equal(outputId(saved), "abc");
  for (const patch of [
    { done: false },
    { isError: true },
    { name: "mcp__files__write" },
    { result: "{" },
    { result: "null" },
    { result: '{"id":1}' },
  ])
    assert.equal(outputId({ ...saved, ...patch }), undefined);
});

test("intermediate failures stay in the transcript but not in live or completed progress", () => {
  const failed = ["one", "two", "three", "four"].map((id) => {
    const entry = call(id);
    return { ...entry, tool: { ...entry.tool, isError: true } };
  });
  const items: Item[] = [
    call("ok"),
    { kind: "text", key: "note", text: "继续", streaming: false },
    ...failed,
  ];
  items.push(call("pending", "read", false));
  assert.deepEqual(
    visibleProcess(items, true).map((i) => i.key),
    ["ok", "note", "pending"],
  );
  assert.deepEqual(
    visibleProcess(items, false).map((i) => i.key),
    ["ok", "note"],
  );
  assert.equal(items.length, 7);
});

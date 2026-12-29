import assert from "node:assert/strict";
import test from "node:test";
import { presetFor } from "@cocraft/protocol";
import { recipes, findSkills, slashToken } from "../src/components/recipes.ts";

const skills = ["text", "word", "excel", "extract", "pdf", "html", "user-leibox", "mcp-search"].map(
  (id) => ({
    id,
    name: id === "user-leibox" ? "组件设计" : id,
    description: "设计",
    installed: id.startsWith("user-"),
  }),
);
test("four built-in teams use real protocol roles and available skills", () => {
  const list = recipes([], skills);
  assert.equal(list.length, 4);
  for (const g of list) {
    assert.deepEqual(g.members, presetFor(g.team)?.members);
    assert.equal(g.members.length, 3);
    assert.ok(g.ids.length >= 2 && g.ids.every((id) => skills.some((s) => s.id === id)));
  }
  assert.deepEqual(
    recipes([], skills.slice(0, 2))
      .flatMap((t) => t.ids)
      .filter((id) => !["text", "word"].includes(id)),
    [],
  );
});
test("slash finds installed skills by id or name and keeps URLs intact", () => {
  assert.equal(findSkills(skills, "lei")[0]?.id, "user-leibox");
  assert.equal(findSkills(skills, "组件")[0]?.id, "user-leibox");
  assert.equal(
    findSkills(skills, "").some((s) => s.id.startsWith("mcp-")),
    false,
  );
  assert.deepEqual(slashToken("使用／组件继续", 5), { start: 2, end: 5, query: "组件" });
  for (const text of ["https://example.com/word", "src/html", "2025/12"])
    assert.equal(slashToken(text, text.length), undefined);
});

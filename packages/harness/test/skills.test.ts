import { it, expect, vi } from "vitest";
import { skillResource } from "../src/skills.ts";
import { checkProjectEdits } from "@cocraft/protocol";
it("checks all assigned skills before reading a bounded batch", async () => {
  const read = vi.fn(async () => ({ text: "x".repeat(7000) }));
  const tool = skillResource(
    (id) =>
      ["a", "b"].includes(id)
        ? { id, name: id, description: id, instructions: id, resource: read, tools: ["bash"] }
        : undefined,
    true,
    true,
  );
  const args = { skillId: "a", path: "a.md", also: [{ skillId: "b", path: "b.md", offset: 2000 }] };
  await expect(tool.execute("x", { ...args, input: "" })).rejects.toThrow();
  await expect(
    tool.execute("x", { ...args, also: [{ skillId: "c", path: "c.md" }] }),
  ).rejects.toThrow();
  expect(read).not.toHaveBeenCalled();
  const result = await tool.execute("x", args);
  expect(
    result.content.map((item) => item.type === "text" && JSON.parse(item.text).nextOffset),
  ).toEqual([6000, null]);
  expect(read).toHaveBeenCalledTimes(2);
});
it("rejects ambiguous, overlapping and unchanged proposals", () => {
  const edit = (oldText: string) => ({ oldText, newText: "x" });
  expect(() => checkProjectEdits("aaa", [edit("aa")])).toThrow();
  expect(() => checkProjectEdits("abc", [edit("ab"), edit("bc")])).toThrow();
  expect(() => checkProjectEdits("x", [edit("x")])).toThrow();
});

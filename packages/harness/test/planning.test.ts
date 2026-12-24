import { it, expect } from "vitest";
import { continuationTool } from "../src/checkpoints.ts";
it("reorders explicitly and forbids dropped tasks, rewritten history and weakened acceptance", async () => {
  const goal = "准备材料";
  const done = { title: "取材", status: "done" as const, note: "原件" };
  const first = { title: "整理", status: "active" as const };
  const second = { title: "发布", status: "pending" as const };
  const criteria = [{ filename: "报告.md", contains: ["日期"] }];
  const tool = continuationTool({
    goal,
    tasks: [done, first, second],
    criteria,
    agreements: "不外发",
  });
  const revision = { reason: "收到新材料", replace: ["整理"] };
  const next = { title: "分组", status: "active" as const };
  const input = { goal, tasks: [next, second], revision };
  await expect(tool.execute("1", { ...input, goal: "改变范围" })).rejects.toThrow("目标");
  await expect(tool.execute("2", { ...input, tasks: [next] })).rejects.toThrow("保留");
  await expect(
    tool.execute("3", { ...input, revision: { ...revision, replace: ["取材"] } }),
  ).rejects.toThrow("未完成步骤");
  await expect(
    tool.execute("4", { ...input, tasks: [{ ...next, status: "done" }, second] }),
  ).rejects.toThrow("勾选");
  const saved = await tool.execute("5", {
    ...input,
    criteria: [{ filename: "其他.md" }],
    agreements: "改变约定",
  });
  expect(JSON.parse((saved.content[0] as { text: string }).text)).toEqual({
    goal,
    criteria,
    agreements: "不外发",
    tasks: [done, { ...next, note: revision.reason }, second],
  });
  const reordered = await tool.execute("6", {
    goal,
    tasks: [second, next],
    revision: { reason: "重排", replace: [] },
  });
  expect(JSON.parse((reordered.content[0] as { text: string }).text).tasks[1]).toEqual(second);
});

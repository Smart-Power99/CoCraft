import { it, expect } from "vitest";
import { fauxToolCall, fauxProvider, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { delegateTool } from "../src/delegate.ts";
import { createModelGateway } from "../src/model-gateway.ts";

it("serializes assignments to one member and cancels queued work without extra requests", async () => {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "alpha" }] });
  const gateway = createModelGateway(
    { models: ["faux/alpha"], defaultModel: "faux/alpha" },
    { extraProviders: [faux.provider] },
  );
  const team = [{ name: "作者", face: "🐼", instructions: "写作" }];
  const job = { member: "🐼 作者", title: "撰写", task: "写一段话", material: "主题", needs: [] };
  const args = { jobs: [job] };
  let requests = 0;
  for (const cancel of [false, true]) {
    const tool = delegateTool(gateway, "faux/alpha", team);
    let active = 0;
    const work = async () => {
      requests++;
      active++;
      await new Promise((r) => setTimeout(r, 30));
      const result = fauxAssistantMessage(active === 1 ? "完成" : "重叠");
      active--;
      return result;
    };
    faux.setResponses([work, work]);
    const stop = new AbortController();
    const first = tool.execute("a", args);
    const second = tool.execute("b", args, stop.signal);
    if (cancel) stop.abort();
    expect(JSON.stringify(await first)).toContain("完成");
    if (cancel) await expect(second).rejects.toThrow();
    else expect(JSON.stringify(await second)).toContain("完成");
  }
  expect(requests).toBe(3);
  const tool = delegateTool(gateway, "faux/alpha", team);
  await expect(tool.execute("c", { jobs: [job, job] })).rejects.toThrow("重复");
  await expect(tool.execute("d", { jobs: [{ ...job, member: "🦉 其他" }] })).rejects.toThrow(
    "已选成员",
  );
});

it("rejects invalid dependencies before dispatch and skips a failed branch", async () => {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "alpha" }] });
  const gateway = createModelGateway(
    { models: ["faux/alpha"], defaultModel: "faux/alpha" },
    { extraProviders: [faux.provider] },
  );
  const tool = delegateTool(gateway, "faux/alpha", [], undefined, true);
  const step = (member: string, ...needs: string[]) => ({
    member,
    title: member,
    task: "交付",
    material: "材料",
    needs,
  });
  await expect(tool.execute("a", { jobs: [step("甲", "乙"), step("乙", "甲")] })).rejects.toThrow(
    "依赖",
  );
  await expect(tool.execute("b", { jobs: [step("甲"), step("甲")] })).rejects.toThrow("重复");
  faux.setResponses([fauxAssistantMessage(""), fauxAssistantMessage("正常")]);
  const result = await tool.execute("c", {
    jobs: [step("甲"), step("乙", "甲"), step("丙"), step("丁", "乙", "丙")],
  });
  expect(JSON.stringify(result)).toContain("正常");
  await expect(tool.execute("retry", { jobs: [step("甲")] })).rejects.toThrow("不要重新委派");
  faux.setResponses([fauxAssistantMessage("独立工作完成")]);
  expect(JSON.stringify(await tool.execute("new", { jobs: [step("戊")] }))).toContain(
    "独立工作完成",
  );
  const block = result.content[0];
  if (block?.type !== "text") throw new Error("missing status");
  expect(JSON.parse(block.text).jobs).toMatchObject([
    { status: "failed" },
    { status: "blocked" },
    {
      status: "succeeded",
      startedAt: expect.any(Number),
      lastActivityAt: expect.any(Number),
      finishedAt: expect.any(Number),
    },
    { status: "blocked" },
  ]);
});

it("blocks dependent work after an invalid patch but accepts a corrected retry", async () => {
  const faux = fauxProvider({ provider: "faux", models: [{ id: "alpha" }] });
  const gateway = createModelGateway(
    { models: ["faux/alpha"], defaultModel: "faux/alpha" },
    { extraProviders: [faux.provider] },
  );
  const proposal = (oldText: string) =>
    fauxAssistantMessage(fauxToolCall("propose_edits", { edits: [{ oldText, newText: "blue" }] }), {
      stopReason: "toolUse",
    });
  const job = {
    member: "样式",
    title: "配色",
    task: "调整颜色",
    codePath: "style.css",
    material: "main{color:red}",
    needs: [],
  };
  const review = { member: "复核", title: "复核", task: "核对", material: "", needs: ["样式"] };
  const tool = () => delegateTool(gateway, "faux/alpha", [], undefined, true);
  faux.setResponses([proposal("missing"), fauxAssistantMessage("改好了")]);
  const failed = JSON.stringify(await tool().execute("bad", { jobs: [job, review] }));
  expect(failed).toContain("blocked");
  expect(failed).toContain("原文校验");
  expect(failed).not.toContain("改好了");
  faux.setResponses([proposal("missing"), proposal("red"), fauxAssistantMessage("已提交")]);
  const ok = JSON.stringify(await tool().execute("good", { jobs: [job] }));
  expect(ok).toContain("succeeded");
  expect(ok).toContain("blue");
});

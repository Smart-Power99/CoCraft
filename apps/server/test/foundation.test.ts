import { fileHistory } from "@cocraft/protocol";
import { createHash, randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { accounts as accountsTable, officeFiles } from "../src/db/schema.ts";
import { projectReference, referencePhrase } from "../src/project-reference.ts";
import { consolidate } from "../src/project-memory.ts";
import { approvalFor } from "../src/approval-policy.ts";
import { pageText, searchResults, webTools } from "../src/web-tools.ts";
import { parseSkill } from "../src/skill-library.ts";
import { accessForRun } from "../src/tool-access.ts";
import { it, expect, vi } from "vitest";
import { fauxToolCall, fauxAssistantMessage, getCurrentTools } from "@earendil-works/pi-ai";
import { provision } from "../src/auth.ts";
import { SessionFiles } from "../src/session-files.ts";
import { setup, expectContiguous } from "./helpers.ts";
import { runSandbox } from "../src/sandbox.ts";

async function accounts(tokensPerSecond?: number) {
  const t = await setup({ auth: true, office: true, mcp: true, tokensPerSecond });
  async function login(name: string) {
    await provision(t.db, name, "fixture-only");
    const response = await t.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { username: name, password: "fixture-only" },
    });
    return { cookie: "cocraft=" + response.cookies[0]!.value };
  }
  const owner = await login("alice");
  const other = await login("bob");
  const post = (url: string, payload: object, headers = owner) =>
    t.app.inject({ method: "POST", url, payload, headers });
  const session = (await post("/sessions", {})).json().id as string;
  const start = async (input: object = {}) => {
    const res = await post("/sessions/" + session + "/runs", {
      input: "test",
      interactive: true,
      ...input,
    });
    expect(res.statusCode, res.body).toBe(202);
    return res.json().id as string;
  };
  return { ...t, owner, other, post, session, start };
}
it("checks the actor and exact external invocation for every approval", async () => {
  const t = await accounts();
  const mcp = t.mcp.tools[0]!;
  const spy = vi.spyOn(mcp, "execute");
  const call = (text: string) =>
    fauxAssistantMessage(fauxToolCall(mcp.name, { text }), { stopReason: "toolUse" });
  t.faux.setResponses([call("first"), call("changed"), fauxAssistantMessage("done")]);
  const run = await t.start();
  const events = () => t.store.listEvents(run, 0);
  const pending = (n: number) =>
    vi.waitFor(
      async () => {
        const approval = (await events()).filter((e) => e.type === "approval.requested")[n];
        if (!approval)
          throw new Error("no approval: " + JSON.stringify((await events()).slice(-2)));
        return approval.data;
      },
      { timeout: 4000 },
    );
  const url = "/runs/" + run + "/approvals";
  const a = await pending(0);
  expect(a.arguments).toEqual({ text: "first" });
  expect(spy).not.toHaveBeenCalled();
  expect(
    (await t.post(url, { approvalId: a.approvalId, decision: "allow_web_run" })).statusCode,
  ).toBe(409);
  const allow = { approvalId: a.approvalId, decision: "allow" };
  expect((await t.post(url, allow, t.other)).statusCode).toBe(404);
  expect((await t.post(url, allow)).statusCode).toBe(200);
  const b = await pending(1);
  expect(b.arguments).toEqual({ text: "changed" });
  expect(b.approvalId).not.toBe(a.approvalId);
  expect((await t.post(url, allow)).statusCode).toBe(409);
  expect((await t.post(url, { approvalId: b.approvalId, decision: "deny" })).statusCode).toBe(200);
  await t.finishedRun(run);
  expect(spy).toHaveBeenCalledTimes(1);
  expect(expectContiguous(await events())).toBe(true);
  expect((await events())[0]).toMatchObject({
    data: { scope: { sessionId: t.session, fileLimits: { maxFiles: 64 } } },
  });
  t.faux.setResponses([call("cancel")]);
  const next = await t.start();
  const approval = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(next, 0)).find(
        (e) => e.type === "approval.requested",
      );
      if (!event) throw new Error("no approval");
      return event.data;
    },
    { timeout: 3000 },
  );
  t.runs.cancel(next);
  expect((await t.finishedRun(next)).status).toBe("cancelled");
  expect(
    (
      await t.post("/runs/" + next + "/approvals", {
        approvalId: approval.approvalId,
        decision: "allow",
      })
    ).statusCode,
  ).toBe(409);
  expect(spy).toHaveBeenCalledTimes(1);
}, 30000);

it("limits workspace reads to the owner and keeps edits as copies", async () => {
  const t = await accounts();
  const other = (await t.post("/sessions", {}, t.other)).json().id;
  const files = new SessionFiles(t.db);
  const foreign = "a".repeat(32);
  await files.upload(other, foreign, "hidden.txt", Buffer.from("PRIVATE"));
  const get = vi.spyOn(SessionFiles.prototype, "getForTool");
  const call = (name: string, args: Record<string, string>) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  t.faux.setResponses([call("read", { fileId: foreign }), fauxAssistantMessage("blocked")]);
  const blocked = await t.start({ sessionId: other });
  await t.finishedRun(blocked);
  expect(get).not.toHaveBeenCalled();
  expect(JSON.stringify(await t.store.listEvents(blocked, 0))).not.toContain("PRIVATE");
  get.mockRestore();
  t.faux.setResponses([
    call("write", { filename: "note.txt", content: "one" }),
    call("find", { query: "note" }),
    call("grep", { query: "one" }),
    call("bash", { command: "cat note.txt | wc -c" }),
    call("edit", { fileId: "note.txt", find: "one", replace: "two" }),
    fauxAssistantMessage("done"),
  ]);
  const run = await t.start();
  const done = await t.finishedRun(run);
  const results = (await t.store.listEvents(run, 0))
    .filter((e) => e.type === "tool.completed")
    .map((e) => e.data);
  expect(done.status, JSON.stringify(results)).toBe("succeeded");
  expect(results).toHaveLength(5);
  expect(results[2]?.text).toContain("one");
  expect(JSON.parse(results[3]!.text).stdout.trim()).toBe("3");
  expect(await files.list(t.session)).toHaveLength(2);
  expect((await files.getForTool(t.session, "note.txt")).bytes.toString()).toBe("one");
}, 30000);
it("discards virtual shell writes and never imports host environment", async () => {
  const first = JSON.parse(
    await runSandbox("echo test > note; cat note; echo $HOME; command -v curl", {}),
  );
  expect(first.stdout).toContain("test");
  expect(first.stdout).not.toContain("/Users/");
  expect(first.exitCode).not.toBe(0);
  expect(JSON.parse(await runSandbox("cat note", {})).exitCode).not.toBe(0);
}, 15000);

it("recreates a pending question from durable history without repeating writes", async () => {
  const t = await accounts();
  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("write", { filename: "one.md", content: "draft" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage(
      fauxToolCall("request_user_input", { questions: [{ question: "希望面向哪些读者？" }] }),
      { stopReason: "toolUse" },
    ),
    ({ messages }) =>
      fauxAssistantMessage(
        JSON.stringify(messages).includes("读者A") &&
          JSON.stringify(messages.at(-1)).includes("补充附录")
          ? "resumed"
          : "missing",
      ),
  ]);
  const id = await t.start({ context: { memory: "never-persist", historyTurns: 0 } });
  const question = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(id, 0)).at(-1);
      if (event?.type !== "tool.started" || event.data.toolName !== "request_user_input")
        throw new Error("waiting");
      return event.data;
    },
    { timeout: 3500 },
  );
  expect(
    (await t.post("/runs/" + id + "/supplements", { id: "a".repeat(32), text: "补充附录" }))
      .statusCode,
  ).toBe(202);
  await t.runs.shutdown();
  expect((await t.store.getRun(id))?.status).toBe("running");
  const next = t.manager();
  const files = new SessionFiles(t.db);
  try {
    expect(
      await next.recoverInterruptedRuns(async (actor, run, input) => {
        if (!(await t.store.ownsActiveRun(actor, run))) return;
        return accessForRun(
          { store: t.store, sessionFiles: files, extensions: t.extensions, tools: t.mcp.tools },
          actor,
          run.sessionId,
          input,
        );
      }),
    ).toEqual([]);
    const reply = { toolCallId: question.toolCallId, answers: ["读者A"] };
    await vi.waitFor(() => expect(next.answer(id, reply)).toBe(true));
    expect(next.answer(id, reply)).toBe(false);
    await next.waitForRun(id);
    expect((await t.store.getRun(id))?.status).toBe("succeeded");
    expect(await files.list(t.session)).toHaveLength(1);
    const events = await t.store.listEvents(id, 0);
    expect(events.filter((e) => e.type === "run.started")).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("never-persist");
    expect(JSON.stringify(events)).toContain("resumed");
    expect(expectContiguous(events)).toBe(true);
  } finally {
    await next.shutdown();
  }
}, 30000);

it("enforces revised policies even while an external call awaits approval", async () => {
  const t = await accounts();
  const url = "/sessions/" + t.session + "/context";
  const save = (policy: string, revision: number, headers = t.owner) =>
    t.app.inject({
      method: "PUT",
      url,
      headers,
      payload: { policy, revision, rules: "独立的会话规则", memory: "项目代号红杉" },
    });
  expect((await save("standard", 0, t.other)).statusCode).toBe(404);
  expect((await save("standard", 0)).statusCode).toBe(200);
  expect((await save("standard", 0)).statusCode).toBe(409);
  const mcp = t.mcp.tools[0]!,
    spy = vi.spyOn(mcp, "execute");
  let prompt = "";
  t.faux.setResponses([
    ({ messages }) => {
      prompt = JSON.stringify(messages);
      return fauxAssistantMessage(fauxToolCall(mcp.name, { text: "summary" }), {
        stopReason: "toolUse",
      });
    },
    fauxAssistantMessage("done"),
  ]);
  const id = await t.start();
  const pending = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
      if (!event) throw new Error("no approval");
      return event.data;
    },
    { timeout: 4500 },
  );
  expect(prompt).toContain("独立的会话规则");
  expect(prompt).toContain("项目代号红杉");
  expect((await save("readonly", 1)).statusCode).toBe(200);
  expect(
    (
      await t.post("/runs/" + id + "/approvals", {
        approvalId: pending.approvalId,
        decision: "allow",
      })
    ).statusCode,
  ).toBe(200);
  await t.finishedRun(id);
  expect(spy).not.toHaveBeenCalled();
  t.faux.setResponses([fauxAssistantMessage("ok")]);
  const next = await t.start();
  await t.finishedRun(next);
  const e = (await t.store.listEvents(next, 0)).find((e) => e.type === "run.started");
  expect(e?.data.scope?.tools).not.toContain("write");
  expect(e?.data.scope?.tools).toContain("read");
}, 30000);

it("restricts an installed skill to its manifest", async () => {
  const source =
    "---\nname: viewer\ndescription: Read notes\ncocraft-tools: [read, grep]\n---\nReview.";
  expect(() => parseSkill(source.replace("grep", "image_gen"))).toThrow();
  const t = await accounts();
  const skill = await t.extensions.skills.install(source);
  t.faux.setResponses([fauxAssistantMessage("ok")]);
  const id = await t.start({ skillIds: [skill.id] });
  await t.finishedRun(id);
  const event = (await t.store.listEvents(id, 0)).find((e) => e.type === "run.started");
  expect(event?.data.scope?.tools.slice().sort()).toEqual(["grep", "read", "request_user_input"]);
}, 30000);

it("resumes only a successful unfinished checklist in the current session without prior history", async () => {
  const t = await accounts();
  const call = (tasks: Record<string, string>[]) =>
    fauxAssistantMessage(fauxToolCall("update_tasks", { goal: "修订研究报告", tasks }), {
      stopReason: "toolUse",
    });
  const done = { title: "准备底稿", status: "done", note: "draft.md" };
  t.faux.setResponses([
    call([done, { title: "复核附录", status: "active" }]),
    call([
      { title: "无效变更", status: "active" },
      { title: "重复工作", status: "active" },
    ]),
    fauxAssistantMessage("paused"),
  ]);
  const id = await t.start();
  await t.finishedRun(id);
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "tool.completed").map((e) => e.data.isError)).toEqual([
    false,
    true,
  ]);
  const body = {
    checkpointRunId: id,
    input: "继续",
    interactive: true,
    context: { historyTurns: 0 },
  };
  const second = (await t.post("/sessions", {})).json().id;
  expect((await t.post("/sessions/" + second + "/runs", body)).statusCode).toBe(409);
  expect(
    (await t.post("/sessions/" + t.session + "/runs", { ...body, planMode: true })).statusCode,
  ).toBe(409);
  let prompt = "";
  t.faux.setResponses([
    ({ messages }) => {
      prompt = JSON.stringify(messages);
      return call([done, { title: "复核附录", status: "done" }]);
    },
    fauxAssistantMessage("done"),
  ]);
  const next = await t.start(body);
  await t.finishedRun(next);
  expect(prompt).toContain("复核附录");
  expect(prompt).toContain("draft.md");
  expect(prompt).not.toContain("无效变更");
  expect(
    (await t.post("/sessions/" + t.session + "/runs", { ...body, checkpointRunId: next }))
      .statusCode,
  ).toBe(409);
  const messages = (
    await t.app.inject({
      method: "GET",
      headers: t.owner,
      url: "/sessions/" + t.session + "/messages",
    })
  ).json().messages;
  expect(messages).toContainEqual(expect.objectContaining({ role: "user", checkpointRunId: id }));
}, 30000);

it("isolates opt-in account memory and delegates only approved material", async () => {
  const t = await accounts();
  const url = "/auth/memory";
  const save = (revision: number, enabled: boolean) =>
    t.app.inject({
      method: "PUT",
      headers: t.owner,
      url,
      payload: { revision, enabled, memory: "偏好紫色插画" },
    });
  expect((await t.app.inject({ method: "GET", url })).statusCode).toBe(401);
  expect((await save(0, true)).statusCode).toBe(200);
  expect((await save(0, false)).statusCode).toBe(409);
  expect((await t.app.inject({ method: "GET", url, headers: t.other })).json()).toEqual({
    revision: 0,
    enabled: false,
    memory: "",
  });
  const prompts: string[] = [];
  const args = { role: "planner", task: "核对用词", material: "旅行计划" };
  t.faux.setResponses([
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
      return fauxAssistantMessage(fauxToolCall("delegate_task", args), { stopReason: "toolUse" });
    },
    (context) => {
      prompts.push(JSON.stringify(context));
      return fauxAssistantMessage("独立意见");
    },
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
      return fauxAssistantMessage("完成");
    },
  ]);
  const id = await t.start({ input: "不应发给复核助手" });
  const approval = await vi.waitFor(
    async () => {
      const e = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
      if (!e) throw new Error("not pending");
      return e.data;
    },
    { timeout: 4000 },
  );
  expect(prompts).toHaveLength(1);
  expect(approval.arguments).toEqual(args);
  expect(
    (
      await t.post("/runs/" + id + "/approvals", {
        approvalId: approval.approvalId,
        decision: "allow",
      })
    ).statusCode,
  ).toBe(200);
  await t.finishedRun(id);
  expect(prompts[0]).toContain("偏好紫色插画");
  expect(prompts[1]).toContain("核对用词");
  expect(prompts[1]).toContain("你负责策划");
  expect(prompts[1]).not.toContain("偏好紫色插画");
  expect(prompts[1]).not.toContain("不应发给复核助手");
  expect(prompts[2]).toContain("独立意见");
  const other = (await t.post("/sessions", {})).json().id;
  for (const [enabled, excludeAccountMemory] of [
    [true, false],
    [true, true],
    [false, false],
  ] as const) {
    if (!enabled) expect((await save(1, false)).statusCode).toBe(200);
    t.faux.setResponses([
      ({ messages }) => {
        prompts.push(JSON.stringify(messages));
        return fauxAssistantMessage("ok");
      },
    ]);
    const r = await t.post("/sessions/" + other + "/runs", {
      input: "hello",
      interactive: true,
      context: { excludeAccountMemory },
    });
    await t.finishedRun(r.json().id);
    expect(prompts.at(-1)?.includes("偏好紫色插画")).toBe(enabled && !excludeAccountMemory);
  }
}, 30000);

it("rejects unsafe web destinations and extracts sources without executing scripts", async () => {
  expect(
    pageText(
      "<head><title>Hello</title></head><nav>links</nav><p>A &amp; B</p><script>bad</script>",
    ),
  ).toEqual({ title: "Hello", text: "A & B" });
  expect(
    searchResults(
      "<rss><item><title>One</title><link>https://example.com</link><description>OK</description></item><item><link>javascript:alert(1)</link><title>no</title></item></rss>",
    ),
  ).toEqual([{ url: "https://example.com/", title: "One", snippet: "OK" }]);
  const read = webTools.find((t) => t.name === "web_read")!;
  for (const url of [
    "https://127.0.0.1/",
    "https://[::1]/",
    "http://example.com",
    "https://example.com:5050",
    "https://user:pwd@example.org",
  ])
    await expect(read.execute("test", { url })).rejects.toThrow();
});

it("blocks research before dispatch on denial or permission change", async () => {
  const t = await accounts();
  const spy = vi.spyOn(webTools[0]!, "execute").mockRejectedValue(new Error("unexpected dispatch"));
  try {
    for (const decision of ["deny", "allow"]) {
      t.faux.setResponses([
        fauxAssistantMessage(fauxToolCall("web_search", { query: "test" }), {
          stopReason: "toolUse",
        }),
        fauxAssistantMessage("done"),
      ]);
      const id = await t.start();
      const approval = await vi.waitFor(
        async () => {
          const e = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
          if (!e) throw new Error("not pending");
          return e.data;
        },
        { timeout: 4000 },
      );
      if (decision === "allow")
        expect(
          (
            await t.app.inject({
              method: "PUT",
              url: "/sessions/" + t.session + "/context",
              headers: t.owner,
              payload: { policy: "local", revision: 0, rules: "", memory: "" },
            })
          ).statusCode,
        ).toBe(200);
      await t.post("/runs/" + id + "/approvals", { approvalId: approval.approvalId, decision });
      await t.finishedRun(id);
      expect(spy).not.toHaveBeenCalled();
    }
  } finally {
    spy.mockRestore();
  }
}, 30000);

it("shares consent within one web run only and preserves an answer after a failed page", async () => {
  const t = await accounts();
  const search = vi
    .spyOn(webTools[0]!, "execute")
    .mockResolvedValue({ content: [{ type: "text", text: "ok" }], details: undefined });
  const read = vi.spyOn(webTools[1]!, "execute").mockRejectedValue(new Error("网站限制访问。"));
  const responses = () => [
    fauxAssistantMessage(fauxToolCall("web_search", { query: "docs" }), {
      stopReason: "toolUse" as const,
    }),
    fauxAssistantMessage(fauxToolCall("web_read", { url: "https://example.org" }), {
      stopReason: "toolUse" as const,
    }),
    fauxAssistantMessage("根据已取得的资料回答。"),
  ];
  try {
    for (const decision of ["allow_web_run", "deny", "allow"]) {
      t.faux.setResponses(responses());
      const id = await t.start();
      const pending = (index: number) =>
        vi.waitFor(
          async () => {
            const e = (await t.store.listEvents(id, 0)).filter(
              (e) => e.type === "approval.requested",
            )[index];
            if (!e) throw new Error("missing approval");
            return e.data.approvalId;
          },
          { timeout: 3500 },
        );
      const url = "/runs/" + id + "/approvals";
      expect((await t.post(url, { approvalId: await pending(0), decision })).statusCode).toBe(200);
      if (decision === "allow")
        await t.post(url, { approvalId: await pending(1), decision: "deny" });
      await vi.waitFor(async () => expect((await t.store.getRun(id))?.status).toBe("succeeded"), {
        timeout: 3500,
      });
      const events = await t.store.listEvents(id, 0);
      expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(
        decision === "allow" ? 2 : 1,
      );
      expect(events.some((e) => e.type === "tool.completed" && e.data.isError)).toBe(true);
    }
    expect(search).toHaveBeenCalledTimes(2);
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    search.mockRestore();
    read.mockRestore();
  }
}, 30000);
it("retries transient web errors once, follows same-site redirects and stops at access boundaries", async () => {
  const get = vi.spyOn(globalThis, "fetch");
  const read = () => webTools[1]!.execute("page", { url: "https://example.org/docs" });
  try {
    get
      .mockResolvedValueOnce(new Response(null, { status: 503 }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "/article" } }))
      .mockResolvedValueOnce(
        new Response("<p>ok</p>", { headers: { "content-type": "text/html" } }),
      );
    expect(JSON.stringify(await read())).toContain("ok");
    expect(get).toHaveBeenCalledTimes(3);
    get.mockResolvedValueOnce(
      new Response(null, { status: 302, headers: { location: "https://other.example.org" } }),
    );
    await expect(read()).rejects.toThrow("跳转");
    get.mockResolvedValueOnce(new Response(null, { status: 403 }));
    await expect(read()).rejects.toThrow("限制访问");
    expect(get).toHaveBeenCalledTimes(5);
  } finally {
    get.mockRestore();
  }
});

it("auto approves ordinary MCP, image and review calls and asks only on risk", async () => {
  const t = await accounts();
  const tool = t.mcp.tools[0]!;
  const simulate = (name: string) => ({ ...tool, name, description: "" });
  for (const name of [
    "image_gen",
    "delegate_task",
    "web_search",
    "web_read",
    "mcp__demo__list_files",
  ]) {
    const args = { url: "https://example.org", prompt: "画一张风景图" };
    expect(approvalFor("auto", simulate(name), args)).toBe("allow");
    expect(approvalFor("ask", simulate(name), args)).toBe("confirm");
  }
  for (const name of ["mcp__demo__delete_file", "mcp__demo__mystery", "mcp__demo__getAndSend"]) {
    expect(approvalFor("auto", simulate(name), {})).toHaveProperty("reason");
    expect(approvalFor("full", simulate(name), {})).toBe("allow");
  }
  expect(
    approvalFor("auto", simulate("image_gen"), { prompt: "person@example.org" }),
  ).toHaveProperty("reason");
  const spy = vi.spyOn(tool, "execute");
  const call = (text: string) =>
    fauxAssistantMessage(fauxToolCall(tool.name, { text }), { stopReason: "toolUse" });
  t.faux.setResponses([call("normal"), call("person@example.org"), fauxAssistantMessage("done")]);
  const id = await t.start({ approvalMode: "auto" });
  const pending = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
      if (!event) throw new Error("expected risk approval");
      return event.data;
    },
    { timeout: 3500 },
  );
  expect(spy).toHaveBeenCalledTimes(1);
  expect(pending.reason).toContain("个人信息");
  await t.post("/runs/" + id + "/approvals", { decision: "deny", approvalId: pending.approvalId });
  await t.finishedRun(id);
  expect(spy).toHaveBeenCalledTimes(1);
  t.faux.setResponses([call("person@example.org"), fauxAssistantMessage("done")]);
  const full = await t.start({ approvalMode: "full" });
  await vi.waitFor(async () => expect((await t.store.getRun(full))?.status).toBe("succeeded"), {
    timeout: 3500,
  });
  expect(spy).toHaveBeenCalledTimes(2);
  expect((await t.store.listEvents(full, 0))[0]).toMatchObject({
    data: { scope: { approvalMode: "full" } },
  });
  expect(
    (
      await t.app.inject({
        method: "PUT",
        url: "/sessions/" + t.session + "/context",
        headers: t.owner,
        payload: { policy: "readonly", revision: 0, rules: "", memory: "" },
      })
    ).statusCode,
  ).toBe(200);
  t.faux.setResponses([fauxAssistantMessage("ok")]);
  const restricted = await t.start({ approvalMode: "full" });
  await t.finishedRun(restricted);
  const e = (await t.store.listEvents(restricted, 0)).find((e) => e.type === "run.started");
  for (const name of [tool.name, "image_gen", "web_read", "delegate_task", "write"])
    expect(e?.data.scope?.tools).not.toContain(name);
}, 30000);

it("shares only explicit project notes, copies and checkpoints across owned sessions", async () => {
  const t = await accounts();
  const get = (url: string, headers = t.owner) => t.app.inject({ method: "GET", url, headers });
  const path = "/projects/" + (await t.post("/projects", { name: "海报设计" })).json().id;
  expect((await get(path, t.other)).statusCode).toBe(404);
  expect((await t.post(path + "/sessions", { sessionId: t.session }, t.other)).statusCode).toBe(
    404,
  );
  expect((await t.post(path + "/sessions", { sessionId: t.session })).statusCode).toBe(200);
  const dest = (await t.post(path + "/sessions", {})).json().id;
  const outsider = (await t.post("/sessions", {})).json().id;
  const update = () =>
    t.app.inject({
      method: "PUT",
      url: path,
      headers: t.owner,
      payload: { revision: 0, name: "海报设计", notes: "* 简体中文\n海报 使用暖色\n财务 月度报表" },
    });
  expect((await update()).statusCode).toBe(200);
  expect((await update()).statusCode).toBe(409);
  const files = new SessionFiles(t.db),
    fileId = "c".repeat(32);
  await files.upload(t.session, fileId, "brief.txt", Buffer.from("draft"));
  expect((await t.post(path + "/copy", { from: t.session, to: outsider, fileId })).statusCode).toBe(
    404,
  );
  expect(
    (await t.post(path + "/copy", { from: t.session, to: dest, fileId }, t.other)).statusCode,
  ).toBe(404);
  expect((await t.post(path + "/copy", { from: t.session, to: dest, fileId })).statusCode).toBe(
    200,
  );
  expect((await files.getForTool(dest, "brief.txt")).bytes.toString()).toBe("draft");
  t.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("update_tasks", {
        goal: "海报",
        tasks: [
          { title: "布局", status: "done" },
          { title: "配色", status: "active" },
        ],
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("pause"),
  ]);
  const checkpointRunId = await t.start({ input: "不应共享的对话历史" });
  await t.finishedRun(checkpointRunId);
  const details = (await get(path)).json();
  expect(details.checkpoints).toEqual([
    { sessionId: t.session, runId: checkpointRunId, goal: "海报", remaining: ["配色"] },
  ]);
  const input = { input: "继续", checkpointRunId, interactive: true, context: { historyTurns: 0 } };
  expect((await t.post("/sessions/" + outsider + "/runs", input)).statusCode).toBe(409);
  let prompt = "";
  t.faux.setResponses([
    ({ messages }) => {
      prompt = JSON.stringify(messages);
      return fauxAssistantMessage(
        fauxToolCall("update_tasks", { goal: "海报", tasks: [{ title: "配色", status: "done" }] }),
        { stopReason: "toolUse" },
      );
    },
    fauxAssistantMessage("done"),
  ]);
  const run = await t.post("/sessions/" + dest + "/runs", input);
  expect(run.statusCode, run.body).toBe(202);
  await t.finishedRun(run.json().id);
  expect((await get(path)).json().checkpoints).toEqual([]);
  expect(prompt).toContain("配色");
  expect(prompt).toContain("简体中文");
  expect(prompt).toContain("暖色");
  expect(prompt).not.toContain("财务");
  expect(prompt).not.toContain("不应共享的对话历史");
}, 30000);
it("validates skill upgrades, keeps disabled state and restores the previous revision", async () => {
  const t = await accounts();
  const source = "---\nname: viewer\ndescription: Read notes\ncocraft-tools: [read]\n---\nReview.";
  const lib = t.extensions.skills;
  const { id } = await lib.install(source);
  await t.extensions.toggle("skill-" + id, false);
  const url = "/skills/" + id + "/version";
  expect((await t.app.inject({ method: "GET", url, headers: t.other })).statusCode).toBe(403);
  await expect(lib.update(id, 1, source.replace("read]", "image_gen]"))).rejects.toThrow();
  expect((await lib.version(id)).revision).toBe(1);
  expect((await lib.update(id, 1, source.replace("read]", "grep]"))).revision).toBe(2);
  expect(lib.get(id)?.tools).toEqual(["grep"]);
  expect(t.extensions.available(id)).toBe(false);
  await expect(lib.update(id, 1)).rejects.toThrow();
  await lib.update(id, 2);
  expect(lib.get(id)?.tools).toEqual(["read"]);
  expect((await lib.version(id)).revision).toBe(3);
}, 30000);

it("keeps concise project decisions across conversations and respects opt out", async () => {
  const t = await accounts();
  const path = "/projects/" + (await t.post("/projects", { name: "设计" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const dest = (await t.post(path + "/sessions", {})).json().id;
  const get = async () =>
    (await t.app.inject({ method: "GET", url: path, headers: t.owner })).json();
  async function turn(input: string) {
    t.faux.setResponses([fauxAssistantMessage("主色为白色")]);
    await t.finishedRun(await t.start({ input }));
  }
  await turn("项目主色为暖灰色。");
  await turn("这次主色为黑色");
  await turn("项目主色为暖灰色");
  expect((await get()).revision).toBe(1);
  await turn("主色改为松绿色");
  expect((await get()).autoNotes).toEqual(["主色：松绿色"]);
  let prompt = "";
  t.faux.setResponses([
    ({ messages }) => {
      prompt = JSON.stringify(messages);
      return fauxAssistantMessage("ok");
    },
  ]);
  const run = await t.post("/sessions/" + dest + "/runs", {
    input: "主色是什么？",
    interactive: true,
  });
  await t.finishedRun(run.json().id);
  expect(prompt).toContain("松绿色");
  expect(
    (
      await t.app.inject({
        method: "PUT",
        url: path,
        headers: t.owner,
        payload: {
          revision: 2,
          name: "设计",
          notes: "* 手写",
          autoEnabled: false,
          clearAuto: true,
        },
      })
    ).statusCode,
  ).toBe(200);
  await turn("默认语言是中文");
  expect(await get()).toMatchObject({ autoNotes: [], notes: "* 手写", revision: 3 });
}, 30000);

it("rejects transient and sensitive project notes and preserves explicit notes", () => {
  const prior = ["主色：深灰"];
  for (const text of [
    "今天主色为红色",
    "主色为黑色？",
    "目标是生成一份周报",
    "技术栈：password",
    "示例。主色为绿色",
    "请不要记住。主色为蓝色",
    "项目主色为深灰",
    "<attachment>主色为白色",
  ]) {
    expect(consolidate(prior, "", text)).toBe(prior);
  }
  expect(consolidate(prior, "* 主色为奶白", "主色为深黑")).toBe(prior);
  expect(consolidate(prior, "", "项目技术栈：React Native")).toEqual([
    "技术栈：React Native",
    ...prior,
  ]);
});

it("limits folder changes to the owner and keeps conversations and files on delete", async () => {
  const t = await accounts();
  const path = "/projects/" + (await t.post("/projects", { name: "设计" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const files = new SessionFiles(t.db);
  const file = await files.upload(t.session, "a".repeat(32), "note.txt", Buffer.from("keep"));
  const change = (method: "DELETE" | "PATCH", headers = t.owner) =>
    t.app.inject({
      url: path,
      headers,
      method,
      ...(method === "PATCH" ? { payload: { name: " 新设计 " } } : {}),
    });
  expect((await change("PATCH", t.other)).statusCode).toBe(404);
  expect((await change("DELETE", t.other)).statusCode).toBe(404);
  expect((await change("PATCH")).json().name).toBe("新设计");
  expect((await t.store.getSession(t.session))?.projectName).toBe("新设计");
  expect((await change("DELETE")).statusCode).toBe(204);
  expect(await t.store.getSession(t.session)).toMatchObject({ id: t.session });
  expect((await t.store.getSession(t.session))?.projectId).toBeUndefined();
  expect((await files.get(t.session, file.id)).bytes.toString()).toBe("keep");
}, 30000);

it("recovers interrupted outputs exactly once, gates side effects and continues after cancellation", async () => {
  const t = await accounts();
  const path = "/projects/" + (await t.post("/projects", { name: "接手" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const dest = async () => (await t.post(path + "/sessions", {})).json().id as string;
  const b = await dest(),
    c = await dest();
  const files = new SessionFiles(t.db);
  const run = await t.store.createRun({ sessionId: t.session, model: "fixture" });
  const tasks = [
    { title: "草稿", status: "done" },
    { title: "校对", status: "active" },
  ];
  await t.store.appendMessage({
    sessionId: t.session,
    runId: run.id,
    message: {
      role: "toolResult",
      toolCallId: "snapshot",
      toolName: "update_tasks",
      content: [
        { type: "text", text: JSON.stringify({ goal: "公告", agreements: "只用中文", tasks }) },
      ],
      isError: false,
      timestamp: Date.now(),
    },
  });
  const bytes = Buffer.from("原始正文");
  const file = await t.store.track(run, "text_create", false, () =>
    files.output(t.session, run.id, "draft.txt", "text", bytes),
  );
  const tool = t.mcp.tools[0]!;
  await expect(
    t.store.track(run, tool.name, true, async () => {
      throw Error("private upstream response");
    }),
  ).rejects.toThrow();
  const original = await t.store.progress(run.id);
  expect(original?.outcomes).toEqual(
    expect.arrayContaining([
      { tool: "text_create", state: "saved", task: "校对", fileId: file.id },
      { tool: tool.name, state: "unknown", task: "校对" },
    ]),
  );
  expect(await t.runs.recoverInterruptedRuns()).toContain(run.id);
  const submit = (session: string, checkpointRunId = run.id, headers = t.owner) =>
    t.post(
      "/sessions/" + session + "/runs",
      { input: "继续", interactive: true, checkpointRunId, approvalMode: "full" },
      headers,
    );
  expect((await submit(b, run.id, t.other)).statusCode).toBe(404);
  await t.store.saveContext(b, { policy: "readonly", revision: 0, rules: "", memory: "" });
  expect((await submit(b)).statusCode).toBe(409);
  await t.store.saveContext(b, { policy: "standard", revision: 1, rules: "", memory: "" });
  const where = eq(officeFiles.id, file.id);
  await t.db
    .update(officeFiles)
    .set({ bytes: Buffer.from("篡改正文") })
    .where(where);
  expect((await submit(b)).statusCode).toBe(409);
  const [removed] = await t.db.delete(officeFiles).where(where).returning();
  expect((await submit(b)).statusCode).toBe(409);
  expect(await files.list(b)).toEqual([]);
  await t.db.insert(officeFiles).values({ ...removed!, bytes });
  const spy = vi.spyOn(tool, "execute");
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  t.faux.setResponses([call(tool.name, { text: "external" })]);
  const replies = await Promise.all([submit(b), submit(c)]);
  expect(replies.map((r) => r.statusCode).sort()).toEqual([202, 409]);
  const id = replies.find((r) => r.statusCode === 202)!.json().id;
  const winner = replies[0]!.statusCode === 202 ? b : c;
  expect((await files.get(winner, file.id)).bytes.toString()).toBe("原始正文");
  await vi.waitFor(
    async () =>
      expect((await t.store.listEvents(id, 0)).some((e) => e.type === "approval.requested")).toBe(
        true,
      ),
    { timeout: 4000 },
  );
  const approval = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
  expect(approval?.data.reason).toContain("执行结果未知");
  t.runs.cancel(id);
  expect((await t.finishedRun(id)).status).toBe("cancelled");
  expect((await t.store.progress(id))?.outcomes).toHaveLength(2);
  expect(spy).not.toHaveBeenCalled();
  let prompt = "";
  t.faux.setResponses([
    () => call("read_attachment", { fileId: file.id }),
    ({ messages }) => {
      prompt = JSON.stringify(messages);
      return call("update_tasks", {
        goal: "公告",
        tasks: tasks.map((t) => ({ ...t, status: "done" })),
      });
    },
    fauxAssistantMessage("完成"),
  ]);
  const next = await submit(winner === b ? c : b, id);
  expect(next.statusCode, next.body).toBe(202);
  expect((await t.finishedRun(next.json().id)).status).toBe("succeeded");
  expect(prompt).toContain("只用中文");
  expect(prompt).toContain("原始正文");
  expect(prompt).toContain("unknown");
  expect(prompt).not.toContain("private upstream response");
  expect(
    (await t.app.inject({ method: "GET", url: path, headers: t.owner })).json().checkpoints,
  ).toEqual([]);
}, 30000);

it("attributes parallel writes and reuses only verified copies after a stale checklist", async () => {
  const t = await accounts();
  const files = new SessionFiles(t.db);
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const draft = { filename: "memo.txt", content: "固定内容" };
  t.faux.setResponses([
    call("update_tasks", { goal: "报告", tasks: [{ title: "写初稿", status: "active" }] }),
    call("text_create", draft),
    fauxAssistantMessage("暂停"),
  ]);
  const first = await t.start();
  await t.finishedRun(first);
  const progress = await t.store.progress(first);
  const id = progress?.files[0]?.id;
  expect(id).toBeTruthy();
  expect(progress?.outcomes).toEqual([
    { tool: "text_create", state: "saved", task: "写初稿", fileId: id },
  ]);
  t.faux.setResponses([
    call("text_create", draft),
    call("text_create", { ...draft, content: "修订内容" }),
    fauxAssistantMessage("已修订"),
  ]);
  const next = await t.start({ checkpointRunId: first });
  await t.finishedRun(next);
  expect(await files.list(t.session)).toHaveLength(2);
  expect((await t.store.progress(next))?.outcomes.filter((o) => o.fileId === id)).toHaveLength(2);
  const run = await t.store.createRun({
    sessionId: t.session,
    model: "fixture",
    recovery: {
      parent: next,
      actor: (
        await t.db.select().from(accountsTable).where(eq(accountsTable.username, "alice"))
      )[0]!.id,
    },
  });
  const [a, b] = await Promise.all(
    ["a", "b"].map((name) =>
      t.store.track(run, name, false, () =>
        files.output(t.session, run.id, name + ".txt", "text", Buffer.from(name)),
      ),
    ),
  );
  await expect(
    t.store.track(run, "pdf_write", false, async () => {
      throw Error("invalid");
    }),
  ).rejects.toThrow();
  await t.store.track(run, "mcp__fixture", true, async () => "private");
  expect((await t.store.progress(run.id))?.outcomes).toEqual(
    expect.arrayContaining([
      { tool: "a", state: "saved", task: "写初稿", fileId: a!.id },
      { tool: "b", state: "saved", task: "写初稿", fileId: b!.id },
      { tool: "pdf_write", state: "failed", task: "写初稿" },
      { tool: "mcp__fixture", state: "returned", task: "写初稿" },
    ]),
  );
  await t.runs.recoverInterruptedRuns();
}, 30000);

it("advances an explicit goal through Pi, verifies its artifact and leaves only one user turn", async () => {
  const t = await accounts();
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const goal = "整理公告";
  const plan = call("update_tasks", {
    goal,
    tasks: [
      { title: "起草", status: "active" },
      { title: "复核", status: "pending" },
    ],
  });
  let reminder = "";
  t.faux.setResponses([
    plan,
    call("text_create", { filename: "notice.txt", content: "测试公告" }),
    fauxAssistantMessage("已写初稿"),
    ({ messages }) => {
      reminder = JSON.stringify(messages.at(-1));
      return call("read_attachment", { fileId: "notice.txt" });
    },
    ({ messages }) => {
      expect(JSON.stringify(messages.at(-1))).toContain("测试公告");
      return call("update_tasks", {
        goal,
        tasks: [
          { title: "起草", status: "done" },
          { title: "复核", status: "done" },
        ],
      });
    },
    fauxAssistantMessage("复核完成"),
  ]);
  const id = await t.start({ goal, advanceGoal: true, context: { historyTurns: 0 } });
  const run = await t.finishedRun(id);
  expect(run.error).toBeNull();
  expect(reminder).toContain("核验已有成果");
  expect(reminder).toContain("notice.txt");
  expect((await t.store.listEvents(id, 0)).filter((e) => e.type === "goal.advanced")).toHaveLength(
    1,
  );
  expect(
    (await t.store.listMessages(t.session)).filter((m) => m.message.role === "user"),
  ).toHaveLength(1);
  expect(await t.store.progress(id)).toBeUndefined();
  expect((await t.store.progress(id, true))?.files).toHaveLength(1);
}, 30000);

it("pauses stalled and blocked goals without extending ordinary chat or plan mode", async () => {
  const t = await accounts();
  const goal = "整理公告";
  const plan = (status: string) =>
    fauxAssistantMessage(
      fauxToolCall("update_tasks", { goal, tasks: [{ title: "审核", status, note: "等待原件" }] }),
      { stopReason: "toolUse" },
    );
  const end = () => fauxAssistantMessage("待继续");
  for (const [advanceGoal, status, count] of [
    [false, "active", 0],
    [true, "active", 1],
    [true, "blocked", 0],
  ] as const) {
    t.faux.setResponses([plan(status), end(), end()]);
    const id = await t.start({ goal, advanceGoal });
    const run = await t.finishedRun(id);
    expect(run.error?.code).toBe(advanceGoal ? "goal_paused" : undefined);
    expect(
      (await t.store.listEvents(id, 0)).filter((e) => e.type === "goal.advanced"),
    ).toHaveLength(count);
  }
  expect(
    (
      await t.post("/sessions/" + t.session + "/runs", {
        input: "继续",
        goal,
        interactive: true,
        advanceGoal: true,
        planMode: true,
      })
    ).statusCode,
  ).toBe(400);
}, 30000);

it("suppresses duplicate writes and stops on denied side effects", async () => {
  const t = await accounts();
  const goal = "准备材料",
    input = { goal, advanceGoal: true, approvalMode: "full" };
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const plan = () => call("update_tasks", { goal, tasks: [{ title: "整理", status: "active" }] });
  const write = () => call("text_create", { filename: "report.txt", content: "一份" });
  t.faux.setResponses([plan(), write(), write()]);
  const duplicate = await t.start(input);
  expect((await t.finishedRun(duplicate)).error?.message).toContain("重复操作");
  expect(await new SessionFiles(t.db).list(t.session)).toHaveLength(1);
  const tool = t.mcp.tools[0]!;
  const spy = vi.spyOn(tool, "execute");
  t.faux.setResponses([plan(), call(tool.name, { text: "external" })]);
  const denied = await t.start(input);
  const approval = await vi.waitFor(
    async () => {
      const e = (await t.store.listEvents(denied, 0)).find((e) => e.type === "approval.requested");
      if (!e) throw Error("no approval");
      return e.data;
    },
    { timeout: 3000 },
  );
  await t.post("/runs/" + denied + "/approvals", {
    decision: "deny",
    approvalId: approval.approvalId,
  });
  expect((await t.finishedRun(denied)).error?.code).toBe("goal_paused");
  expect(spy).not.toHaveBeenCalled();
}, 30000);

it("keeps advancing while results grow, unless the user sets a token budget", async () => {
  const t = await accounts();
  const goal = "校阅十个章节",
    input = { goal, advanceGoal: true };
  const update = (completed: number) =>
    fauxAssistantMessage(
      fauxToolCall("update_tasks", {
        goal,
        tasks: Array.from({ length: 10 }, (_, i) => ({
          title: "章节" + i,
          status: i < completed ? "done" : i === completed ? "active" : "pending",
        })),
      }),
      { stopReason: "toolUse" },
    );
  const responses = [update(0)];
  for (let n = 1; n <= 10; n++) {
    responses.push(
      fauxAssistantMessage("阶段小结"),
      fauxAssistantMessage(
        fauxToolCall("text_create", { filename: n + ".txt", content: "章节" + n }),
        { stopReason: "toolUse" },
      ),
      update(n),
    );
  }
  responses.push(fauxAssistantMessage("已完成"));
  t.faux.setResponses(responses);
  const id = await t.start(input);
  expect((await t.finishedRun(id)).error).toBeNull();
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "step.started")).toHaveLength(32);
  expect(events.filter((e) => e.type === "goal.advanced")).toHaveLength(10);
  expect((await t.store.progress(id, true))?.files).toHaveLength(10);
  t.faux.setResponses([update(0), fauxAssistantMessage("不应调用")]);
  const limited = await t.start({ ...input, goalTokenBudget: 1 });
  expect((await t.finishedRun(limited)).error).toMatchObject({
    code: "goal_paused",
    message: expect.stringContaining("预算"),
  });
  expect(
    (await t.store.listEvents(limited, 0)).filter((e) => e.type === "step.started"),
  ).toHaveLength(1);
  expect((await t.store.progress(limited))?.tasks).toHaveLength(10);
  t.faux.setResponses(
    ["处理中", "仍在处理"].map((note) =>
      fauxAssistantMessage(
        fauxToolCall("update_tasks", { goal, tasks: [{ title: "整理", status: "active", note }] }),
        { stopReason: "toolUse" },
      ),
    ),
  );
  const stalled = await t.start(input);
  expect((await t.finishedRun(stalled)).error?.message).toContain("没有实质变化");
}, 30000);

it("reopens a failed delivery, repairs a same-name copy and verifies the new version against pinned criteria", async () => {
  const t = await accounts();
  const goal = "交付公告",
    filename = "notice.txt";
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const criteria = [{ filename, contains: ["周五"], excludes: ["待定"] }];
  const finish = () =>
    call("update_tasks", {
      goal,
      criteria: [{ filename }],
      tasks: [{ title: "公告", status: "done" }],
    });
  let feedback = "";
  t.faux.setResponses([
    call("update_tasks", { goal, criteria, tasks: [{ title: "公告", status: "active" }] }),
    call("text_create", { filename, content: "日期待定" }),
    finish(),
    ({ messages }) => {
      feedback = JSON.stringify(messages.at(-1));
      return call("text_replace", { fileId: filename, filename, find: "待定", replace: "周五" });
    },
    finish(),
    fauxAssistantMessage("复验通过"),
  ]);
  const id = await t.start({ goal, advanceGoal: true });
  const run = await t.finishedRun(id);
  expect(run.error).toBeNull();
  expect(feedback).toContain("缺少「周五」");
  expect(feedback).toContain("仍包含「待定」");
  const plan = await t.store.progress(id, true);
  expect(plan?.criteria).toEqual(criteria);
  expect(plan?.files).toHaveLength(2);
  expect(plan?.review).toMatchObject([{ filename, passed: true, fileId: plan!.files[1]!.id }]);
  expect(plan?.tasks).toEqual([{ title: "公告", status: "done" }]);
  expect((await new SessionFiles(t.db).get(t.session, plan!.files[1]!.id)).bytes.toString()).toBe(
    "日期周五",
  );
}, 30000);

it("rejects unrelated copies, stops repeated defects and keeps criteria when another chat repairs the output", async () => {
  const t = await accounts();
  const goal = "交付说明",
    filename = "说明.txt";
  const path = "/projects/" + (await t.post("/projects", { name: "验收项目" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const dest = (await t.post(path + "/sessions", {})).json().id;
  await new SessionFiles(t.db).upload(t.session, "b".repeat(32), filename, Buffer.from("合格"));
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const criteria = [{ filename, contains: ["合格"] }];
  const done = () => call("update_tasks", { goal, tasks: [{ title: "整理", status: "done" }] });
  t.faux.setResponses([
    call("update_tasks", { goal, criteria, tasks: [{ title: "整理", status: "active" }] }),
    done(),
    call("list_attachments", {}),
    done(),
  ]);
  const id = await t.start({ goal, advanceGoal: true });
  expect((await t.finishedRun(id)).error?.code).toBe("goal_paused");
  expect((await t.store.progress(id))?.review).toMatchObject([
    { passed: false, detail: "尚未产出指定文件" },
  ]);
  t.faux.setResponses([
    call("text_create", { filename, content: "合格" }),
    done(),
    fauxAssistantMessage("完成"),
  ]);
  const next = await t.post("/sessions/" + dest + "/runs", {
    input: "继续",
    checkpointRunId: id,
    interactive: true,
  });
  expect(next.statusCode).toBe(202);
  expect((await t.finishedRun(next.json().id)).error).toBeNull();
  expect((await t.store.progress(next.json().id, true))?.review).toMatchObject([{ passed: true }]);
}, 30000);

it("combines Office and HTML checks, ignoring invisible script text", async () => {
  const t = await accounts();
  const goal = "发布资料";
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const criteria = ["计划.docx", "排期.xlsx", "首页.html"].map((filename) => ({
    filename,
    contains: ["周五"],
    excludes: ["草稿"],
  }));
  const plan = (status: string) =>
    call("update_tasks", { goal, tasks: [{ title: "制作", status }], criteria });
  t.faux.setResponses([
    plan("active"),
    call("word_create", { filename: "计划.docx", paragraphs: ["周五"] }),
    call("excel_create", { filename: "排期.xlsx", sheet: "安排", rows: [["周五"]] }),
    call("text_create", { filename: "首页.html", content: "<script>草稿</script><h1>周五</h1>" }),
    plan("done"),
    fauxAssistantMessage("已完成"),
  ]);
  const id = await t.start({ goal, advanceGoal: true });
  const run = await t.finishedRun(id);
  expect(run.error).toBeNull();
  const results = (await t.store.progress(id, true))?.review;
  expect(results?.map((r) => r.passed)).toEqual([true, true, true]);
}, 30000);

it("requires independent review of each exact revision and isolates the reviewer", async () => {
  const t = await accounts();
  const filename = "审稿.txt",
    focus = "能否确定集合地点",
    goal = "交付通知";
  const criteria = [{ filename, reviewFocus: focus }];
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const plan = (status: string) =>
    call("update_tasks", { goal, criteria, tasks: [{ title: "发布前检查", status }] });
  const prompts: string[] = [];
  const review = async () => {
    const file = (await new SessionFiles(t.db).list(t.session)).at(-1)!;
    return call("review_file", { filename, fileId: file.id, focus });
  };
  const result = (passed: boolean) =>
    fauxAssistantMessage(JSON.stringify({ passed, reason: passed ? "地点明确" : "缺少集合地点" }));
  t.faux.setResponses([
    plan("active"),
    call("text_create", { filename, content: "周五集合" }),
    review,
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
      return result(false);
    },
    plan("done"),
    ({ messages }) => {
      expect(JSON.stringify(messages.at(-1))).toContain("缺少集合地点");
      return call("text_create", { filename, content: "周五在北门集合" });
    },
    plan("done"),
    async ({ messages }) => {
      expect(JSON.stringify(messages.at(-1))).toContain("待独立复核");
      return review();
    },
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
      return result(true);
    },
    plan("done"),
    fauxAssistantMessage("已交付"),
  ]);
  const id = await t.start({
    input: "仅主助手可见的内容",
    goal,
    advanceGoal: true,
    approvalMode: "full",
  });
  const pending = async (index: number) =>
    vi.waitFor(
      async () => {
        const event = (await t.store.listEvents(id, 0)).filter(
          (e) => e.type === "approval.requested",
        )[index];
        if (!event) throw Error("缺少复核审批");
        return event.data;
      },
      { timeout: 4500 },
    );
  const first = await pending(0);
  expect(prompts).toHaveLength(0);
  const reply = (approvalId: string) =>
    t.post("/runs/" + id + "/approvals", { approvalId, decision: "allow" });
  expect((await reply(first.approvalId)).statusCode).toBe(200);
  const second = await pending(1);
  expect(second.arguments).not.toEqual(first.arguments);
  expect(prompts).toHaveLength(1);
  expect((await reply(second.approvalId)).statusCode).toBe(200);
  expect((await t.finishedRun(id)).error).toBeNull();
  expect(prompts[0]).toContain("周五集合");
  expect(prompts[1]).toContain("周五在北门集合");
  expect(prompts.join("")).not.toContain("仅主助手可见的内容");
  expect(prompts.join("")).not.toContain("update_tasks");
  const final = await t.store.progress(id, true);
  expect(final?.review).toMatchObject([
    { passed: true, detail: "独立复核通过 · 地点明确", fileId: final!.files[1]!.id },
  ]);
}, 30000);

it("withholds file content after denial or revoked policy and rejects malformed reviews", async () => {
  const t = await accounts();
  const filename = "说明.txt",
    focus = "检查内容",
    goal = "发布说明";
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  let sent = 0;
  for (const scenario of ["deny", "invalid", "revoked"]) {
    t.faux.setResponses([
      call("update_tasks", {
        goal,
        criteria: [{ filename, reviewFocus: focus }],
        tasks: [{ title: "检查", status: "active" }],
      }),
      call("text_create", { filename, content: "待审正文" }),
      async () =>
        call("review_file", {
          filename,
          fileId: (await new SessionFiles(t.db).list(t.session)).at(-1)!.id,
          focus,
        }),
      () => {
        sent++;
        return fauxAssistantMessage("看起来不错");
      },
    ]);
    const id = await t.start({ goal, advanceGoal: true });
    const approvalId = await vi.waitFor(
      async () => {
        const event = (await t.store.listEvents(id, 0)).find(
          (e) => e.type === "approval.requested",
        );
        if (!event) throw Error("缺少审批");
        return event.data.approvalId;
      },
      { timeout: 4000 },
    );
    if (scenario === "revoked")
      await t.store.saveContext(t.session, {
        policy: "readonly",
        revision: 0,
        rules: "",
        memory: "",
      });
    await t.post("/runs/" + id + "/approvals", {
      approvalId,
      decision: scenario === "deny" ? "deny" : "allow",
    });
    expect((await t.finishedRun(id)).error?.code).toBe("goal_paused");
    expect(sent).toBe(scenario === "deny" ? 0 : 1);
    expect((await t.store.progress(id))?.tasks[0]?.status).toBe("active");
  }
}, 30000);

it("isolates agents, rejects stale edits and applies only the named lead", async () => {
  const t = await accounts();
  const url = "/auth/agents";
  const a = { face: "🦊", name: "小橘", instructions: "先整理版面约束" };
  const save = (revision: number, agents: (typeof a)[]) =>
    t.app.inject({ method: "PUT", url, headers: t.owner, payload: { revision, agents } });
  expect((await t.app.inject({ method: "GET", url })).statusCode).toBe(401);
  expect((await save(0, [a, a])).statusCode).toBe(409);
  expect((await save(0, [{ ...a, instructions: " " }])).statusCode).toBe(400);
  expect((await save(0, [a])).json()).toEqual({ revision: 1, agents: [a] });
  expect((await save(0, [])).statusCode).toBe(409);
  expect((await t.app.inject({ method: "GET", url, headers: t.other })).json().agents).toEqual([]);
  const input = "@【🦊 小橘】 整理提案";
  const other = (await t.post("/sessions", {}, t.other)).json().id;
  expect((await t.post("/sessions/" + other + "/runs", { input }, t.other)).statusCode).toBe(409);
  const prompts: string[] = [];
  t.faux.setResponses(
    [1, 2].map(() => (ctx) => {
      prompts.push(JSON.stringify(ctx));
      return fauxAssistantMessage("完成");
    }),
  );
  await t.finishedRun(await t.start({ input }));
  await t.finishedRun(await t.start());
  expect(prompts[0]).toContain(a.instructions);
  expect(prompts[1]).not.toContain(a.instructions);
  expect((await save(1, [])).statusCode).toBe(200);
  expect((await t.post("/sessions/" + t.session + "/runs", { input })).statusCode).toBe(409);
});

it("routes a saved team to its own models and skills without sharing chat or tools", async () => {
  const t = await accounts();
  const lead = {
    name: "主编",
    face: "🦊",
    instructions: "整合访谈",
    model: "faux/beta",
    skillIds: ["word"],
    members: ["作者"],
  };
  const writer = {
    name: "作者",
    face: "🐼",
    instructions: "以短句为主",
    model: "faux/alpha",
    skillIds: ["text"],
    policy: "readonly",
  };
  const put = (agents: object[], revision = 0) =>
    t.app.inject({
      method: "PUT",
      url: "/auth/agents",
      headers: t.owner,
      payload: { agents, revision },
    });
  expect((await put([lead])).statusCode).toBe(409);
  expect((await put([lead, writer])).statusCode).toBe(200);
  const args = {
    jobs: [{ title: "起草", member: "🐼 作者", task: "起草引言", material: "一场展览", needs: [] }],
  };
  const seen: string[] = [];
  t.faux.setResponses([
    (ctx, _opts, _s, m) => {
      seen.push(m.id, JSON.stringify(ctx));
      return fauxAssistantMessage(fauxToolCall("delegate_task", args), { stopReason: "toolUse" });
    },
    (ctx, _opts, _s, m) => {
      seen.push(m.id, JSON.stringify(ctx));
      return fauxAssistantMessage("展览开幕");
    },
    () => fauxAssistantMessage("已汇总"),
  ]);
  const id = await t.start({ input: "@【🦊 主编】 私有背景", approvalMode: "full" });
  const waitApproval = (run: string) =>
    vi.waitFor(
      async () => {
        const e = (await t.store.listEvents(run, 0)).find((e) => e.type === "approval.requested");
        if (!e) throw new Error("not pending");
        return e.data;
      },
      { timeout: 3500 },
    );
  const decision = await waitApproval(id);
  expect(decision.reason).toContain("faux/alpha");
  expect(seen).toHaveLength(2);
  await t.post("/runs/" + id + "/approvals", {
    approvalId: decision.approvalId,
    decision: "allow",
  });
  expect((await t.finishedRun(id)).model).toBe("faux/beta");
  expect(seen[0]).toBe("beta");
  expect(seen[1]).toContain("本轮已选择的技能：Word 文档");
  expect(seen[2]).toBe("alpha");
  expect(seen[3]).toContain("以短句为主");
  expect(seen[3]).toContain("文本与 Markdown");
  expect(seen[3]).not.toMatch(/私有背景|整合访谈|delegate_task/);
  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("delegate_task", args), { stopReason: "toolUse" }),
    fauxAssistantMessage("停止"),
  ]);
  const changed = await t.start({ input: "@【🦊 主编】 再写" });
  const pending = await waitApproval(changed);
  expect((await put([writer], 1)).statusCode).toBe(200);
  await t.post("/runs/" + changed + "/approvals", {
    approvalId: pending.approvalId,
    decision: "allow",
  });
  await t.finishedRun(changed);
  expect(JSON.stringify(await t.store.listEvents(changed, 0))).toContain("配置已变化");
  const access = await accessForRun(
    { store: t.store },
    (await t.db.select().from(accountsTable)).find((a) => a.username === "alice")!.id,
    t.session,
    { input: "@【🐼 作者】 草稿" },
  );
  expect(access.permits("text_create")).toBe(false);
  expect(access.permits("delegate_task")).toBe(false);
  expect(access.permits("read_attachment")).toBe(true);
}, 15000);

it("schedules isolated parallel members, declared handoffs and blocked successors", async () => {
  const t = await accounts();
  const agents = [
    { name: "主编", face: "🦊", instructions: "组织任务", members: ["作者", "策划"] },
    { name: "作者", face: "🐼", instructions: "写作", memberTools: ["save_draft"] },
    {
      name: "策划",
      face: "🦉",
      instructions: "分析",
      policy: "readonly",
      memberTools: ["search_material"],
    },
  ];
  expect(
    (
      await t.app.inject({
        method: "PUT",
        url: "/auth/agents",
        headers: t.owner,
        payload: { agents, revision: 0 },
      })
    ).statusCode,
  ).toBe(200);
  const call = (afterFirst: boolean) =>
    fauxAssistantMessage(
      fauxToolCall("delegate_task", {
        jobs: [
          { member: "🐼 作者", task: "撰写", title: "初稿", material: "原稿", needs: [] },
          {
            member: "🦉 策划",
            task: "修订",
            title: "复核",
            material: "节日",
            needs: afterFirst ? ["🐼 作者"] : [],
          },
        ],
      }),
      { stopReason: "toolUse" },
    );
  async function run() {
    const id = await t.start({ input: "@【🦊 主编】 秘密背景" });
    const approval = await vi.waitFor(
      async () => {
        const e = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
        if (!e) throw new Error("no approval");
        return e.data;
      },
      { timeout: 3500 },
    );
    expect(approval.reason).toContain("检索材料");
    await t.post("/runs/" + id + "/approvals", {
      approvalId: approval.approvalId,
      decision: "allow",
    });
    await t.finishedRun(id);
    const events = await t.store.listEvents(id, 0);
    expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(1);
    const result = events.find((e) => e.type === "tool.completed");
    if (!result) throw new Error("no result");
    return {
      jobs: JSON.parse(result.data.text).jobs,
      updates: events.filter((e) => e.type === "tool.updated").map((e) => e.data.text),
    };
  }
  let active = 0,
    max = 0;
  const seen: string[] = [];
  async function work(ctx: unknown) {
    seen.push(JSON.stringify(ctx));
    max = Math.max(++active, max);
    await new Promise((r) => setTimeout(r, 80));
    active--;
    return fauxAssistantMessage("并行结果");
  }
  const done = fauxAssistantMessage("汇总");
  t.faux.setResponses([call(false), work, work, done]);
  const parallel = await run();
  expect(max).toBe(2);
  expect(parallel.jobs).toMatchObject([{ status: "succeeded" }, { status: "succeeded" }]);
  expect(parallel.updates.some((u) => u.match(/running/g)?.length === 2)).toBe(true);
  expect(seen.join()).not.toContain("秘密背景");
  expect(seen.find((x) => x.includes("原稿"))).not.toMatch(/节日|search_material/);
  expect(seen.find((x) => x.includes("节日"))).not.toMatch(/原稿|save_draft/);
  let handoff = "";
  t.faux.setResponses([
    call(true),
    fauxAssistantMessage(fauxToolCall("save_draft", { markdown: "草稿正文" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("交接结果"),
    (ctx) => {
      handoff = JSON.stringify(ctx);
      return fauxAssistantMessage(fauxToolCall("search_material", { query: "节日" }), {
        stopReason: "toolUse",
      });
    },
    fauxAssistantMessage("核对通过"),
    done,
  ]);
  expect((await run()).jobs).toMatchObject([
    { draft: "草稿正文", used: ["生成草稿"], actions: ["已接收任务", "已生成草稿"] },
    {
      status: "succeeded",
      used: ["检索材料"],
      actions: ["已收到 🐼 作者 的交付", "检索材料 · 返回 1 行"],
    },
  ]);
  expect(handoff).toContain("草稿正文");
  expect(handoff).toContain("交接结果");
  expect(handoff).not.toContain("原稿");
  t.faux.setResponses([call(true), work, work, done]);
  const auto = await t.start({ input: "@【🦊 主编】 继续创作", approvalMode: "auto" });
  expect((await t.finishedRun(auto)).status).toBe("succeeded");
  const log = await t.store.listEvents(auto, 0);
  expect(log.some((e) => e.type === "approval.requested")).toBe(false);
  expect(log.some((e) => e.type === "tool.completed" && e.data.text.includes("并行结果"))).toBe(
    true,
  );
  t.faux.setResponses([call(true), fauxAssistantMessage(""), done]);
  expect((await run()).jobs).toMatchObject([{ status: "failed" }, { status: "blocked" }]);
  t.faux.setResponses([
    call(true),
    async () => {
      await t.app.inject({
        method: "PUT",
        url: "/auth/agents",
        headers: t.owner,
        payload: { agents: [], revision: 1 },
      });
      return fauxAssistantMessage("已完成");
    },
    done,
  ]);
  expect((await run()).jobs).toMatchObject([{ status: "succeeded" }, { status: "failed" }]);
}, 20000);
it("lets the coordinator assemble a team from one goal and join only named results", async () => {
  const t = await accounts();
  const jobs = ["路线", "游戏", "预算", "复核"].map((member, i) => ({
    member,
    title: "准备" + member,
    task: "完成" + member,
    material: "材料" + i,
    needs: i === 3 ? ["路线", "游戏"] : [],
  }));
  const call = fauxAssistantMessage(fauxToolCall("delegate_task", { jobs }), {
    stopReason: "toolUse",
  });
  let active = 0,
    peak = 0;
  const contexts: string[] = [];
  async function work(ctx: unknown) {
    const data = JSON.stringify(ctx);
    contexts.push(data);
    peak = Math.max(peak, ++active);
    await new Promise((r) => setTimeout(r, 60));
    active--;
    return fauxAssistantMessage("交付" + data.match(/材料(\d)/)?.[1]);
  }
  t.faux.setResponses([call, work, work, work, work, fauxAssistantMessage("家长群邀请")]);
  const input = "@【✦ 自动团队】 做一份亲子活动邀请";
  const id = await t.start({ input });
  const approval = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
      if (!event) throw new Error("no pending approval");
      return event.data;
    },
    { timeout: 3800 },
  );
  expect(contexts).toHaveLength(0);
  expect(approval.arguments).toEqual({ jobs });
  expect(
    (
      await t.post(
        "/runs/" + id + "/approvals",
        { approvalId: approval.approvalId, decision: "allow" },
        t.other,
      )
    ).statusCode,
  ).not.toBe(200);
  expect(contexts).toHaveLength(0);
  await t.post("/runs/" + id + "/approvals", {
    approvalId: approval.approvalId,
    decision: "allow",
  });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(peak).toBe(3);
  expect(contexts).toHaveLength(4);
  expect(contexts[3]).toContain("交付0");
  expect(contexts[3]).toContain("交付1");
  expect(contexts[3]).not.toMatch(/交付2|材料0|材料1|亲子活动邀请/);
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(1);
  const completed = events.find((e) => e.type === "tool.completed");
  if (!completed) throw new Error("missing team");
  expect(JSON.parse(completed.data.text).jobs.map((j: { status: string }) => j.status)).toEqual(
    Array(4).fill("succeeded"),
  );
  const agents = [
    ...jobs.map(({ member }) => ({ name: member, face: "🐼", instructions: "负责" + member })),
    { name: "主控", face: "🦊", instructions: "自行组织", members: jobs.map((j) => j.member) },
  ];
  expect(
    (
      await t.app.inject({
        method: "PUT",
        url: "/auth/agents",
        headers: t.owner,
        payload: { agents, revision: 0 },
      })
    ).statusCode,
  ).toBe(200);
  const mixed = async (member: string) =>
    t.app.inject({
      method: "PUT",
      url: "/auth/agents",
      headers: t.owner,
      payload: {
        revision: 1,
        agents: [agents[0], { ...agents.at(-1), members: ["路线", member] }],
      },
    });
  expect((await mixed("✦不存在")).statusCode).toBe(409);
  expect((await mixed("✦文字编辑")).statusCode).toBe(200);
}, 15000);

it("automatically approves low-risk team batches but asks before sending personal data", async () => {
  const t = await accounts();
  const input = "@【✦ 自动团队】 准备邀请";
  const batch = (material: string) =>
    fauxAssistantMessage(
      fauxToolCall("delegate_task", {
        jobs: [{ member: "策划", title: "确认主题", task: "概括活动", material, needs: [] }],
      }),
      { stopReason: "toolUse" },
    );
  t.faux.setResponses([
    batch("亲子市集"),
    fauxAssistantMessage("活动主题"),
    batch("核对场地"),
    fauxAssistantMessage("地点明确"),
    fauxAssistantMessage("完成"),
  ]);
  const id = await t.start({ input, approvalMode: "auto" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "approval.requested")).toHaveLength(0);
  expect(
    events.filter((e) => e.type === "tool.completed" && e.data.text.includes("succeeded")),
  ).toHaveLength(2);
  t.faux.setResponses([batch("contact@example.org"), fauxAssistantMessage("已跳过")]);
  const second = await t.start({ input, approvalMode: "auto" });
  const approval = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(second, 0)).find(
        (e) => e.type === "approval.requested",
      );
      if (!event) throw Error("no approval");
      return event.data;
    },
    { timeout: 3500 },
  );
  expect(approval.reason).toContain("个人信息");
  await t.post("/runs/" + second + "/approvals", {
    approvalId: approval.approvalId,
    decision: "deny",
  });
  await t.finishedRun(second);
}, 15000);

it("lets only the owner close the current team batch, preserving completed work and skipping dependents", async () => {
  const t = await accounts();
  const jobs = [
    { member: "编辑", task: "校对", needs: ["作者"] },
    { member: "策划", task: "定位", needs: [] },
    { member: "作者", task: "写稿", needs: [] },
  ];
  const call = fauxAssistantMessage(fauxToolCall("delegate_task", { jobs }), {
    stopReason: "toolUse",
  });
  let release!: () => void;
  const hold = new Promise<void>((resolve) => {
    release = resolve;
  });
  let delivered = "";
  t.faux.setResponses([
    call,
    fauxAssistantMessage("保留策划"),
    async () => {
      await hold;
      return fauxAssistantMessage("不应交付");
    },
    (ctx) => {
      delivered = JSON.stringify(ctx);
      return fauxAssistantMessage("依据现有结果完成");
    },
  ]);
  const id = await t.start({ input: "@【✦ 自动团队】 准备文案", approvalMode: "auto" });
  try {
    const batchId = await vi.waitFor(
      async () => {
        const updates = (await t.store.listEvents(id, 0)).filter((e) => e.type === "tool.updated");
        const recent = updates.at(-1);
        if (!recent) throw Error("no activity");
        const jobs = JSON.parse(recent.data.text).jobs;
        if (jobs[1].status !== "succeeded" || jobs[2].status !== "running")
          throw Error("not ready");
        return jobs[1].batchId;
      },
      { timeout: 4000 },
    );
    const url = "/runs/" + id + "/team/finish";
    expect((await t.post(url, { batchId }, t.other)).statusCode).not.toBe(200);
    expect((await t.post(url, { batchId: crypto.randomUUID() })).statusCode).not.toBe(200);
    expect((await t.post(url, { batchId })).statusCode).toBe(200);
    expect((await t.post(url, { batchId })).statusCode).not.toBe(200);
    await vi.waitFor(() => expect(delivered).toContain("保留策划"), { timeout: 3000 });
  } finally {
    release();
  }
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(delivered).toContain("保留策划");
  expect(delivered).not.toContain("不应交付");
  const result = (await t.store.listEvents(id, 0)).find((e) => e.type === "tool.completed");
  expect(JSON.parse(result!.data.text).jobs).toMatchObject([
    { status: "cancelled" },
    { status: "succeeded" },
    { status: "cancelled" },
  ]);
}, 15000);

it("uses account role instructions in automatic and fixed teams and restores the default", async () => {
  const t = await accounts();
  const role = {
    name: "✦资料研究",
    face: "🦊",
    instructions: "按证据编号R18对照",
    memberTools: ["search_material", "save_draft"],
  };
  const lead = { name: "调研组", face: "🐼", instructions: "组织调研", members: [role.name] };
  const save = (agents: object[], revision: number) =>
    t.app.inject({
      method: "PUT",
      url: "/auth/agents",
      headers: t.owner,
      payload: { agents, revision },
    });
  expect((await save([{ ...role, members: ["调研组"] }, lead], 0)).statusCode).not.toBe(200);
  expect((await save([role, lead], 0)).statusCode).toBe(200);
  const others = await t.app.inject({ method: "GET", url: "/auth/agents", headers: t.other });
  expect(others.json().agents).toEqual([]);
  for (const [i, label] of ["✦ 研究决策", "🐼 调研组", "✦ 自动团队"].entries()) {
    if (i === 2) expect((await save([lead], 1)).statusCode).toBe(200);
    let seen = "";
    t.faux.setResponses([
      fauxAssistantMessage(
        fauxToolCall("delegate_task", {
          jobs: [{ member: "资料研究", task: "提取证据", needs: [] }],
        }),
        { stopReason: "toolUse" },
      ),
      (ctx) => {
        seen = JSON.stringify(ctx);
        return fauxAssistantMessage("摘要");
      },
      fauxAssistantMessage("结论"),
    ]);
    const id = await t.start({ input: "@【" + label + "】 核实信息", approvalMode: "auto" });
    expect((await t.finishedRun(id)).status).toBe("succeeded");
    expect(seen).toContain(i === 2 ? "一手材料" : "证据编号R18");
    expect((await t.store.listEvents(id, 0)).some((e) => e.type === "approval.requested")).toBe(
      false,
    );
  }
}, 20000);

it("delivers a sourced invitation and revises only its imported copy", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db),
    fileId = "a".repeat(32);
  const project = "/projects/" + (await t.post("/projects", { name: "活动" })).json().id;
  await t.post(project + "/sessions", { sessionId: t.session });
  const dest = randomUUID();
  await files.upload(
    t.session,
    fileId,
    "活动.txt",
    Buffer.from("周六十点，松林公园，内部编号C782"),
  );
  await files.upload(t.session, "b".repeat(32), "内部.txt", Buffer.from("不可转交"));
  const jobs = [
    {
      member: "核对",
      task: "查时间地点",
      title: "核对",
      material: "",
      fileIds: [fileId],
      needs: [],
    },
    { member: "撰稿", fileIds: [], title: "写邀请", task: "写邀请", material: "", needs: ["核对"] },
  ];
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const seen: string[] = [];
  const body = "周六十点，松林公园见！";
  t.faux.setResponses([
    call("ls", {}),
    ({ messages }) => {
      seen.push(JSON.stringify(messages.at(-1)));
      return call("delegate_task", { jobs });
    },
    (ctx) => {
      seen.push(JSON.stringify(ctx));
      return fauxAssistantMessage("活动.txt：周六十点，松林公园");
    },
    (ctx) => {
      seen.push(JSON.stringify(ctx));
      return fauxAssistantMessage(body);
    },
    ({ messages }) => {
      seen.push(JSON.stringify(messages.at(-1)));
      return call("write", { filename: "邀请.md", content: body });
    },
    call("read", { fileId: "邀请.md" }),
    ({ messages }) => {
      seen.push(JSON.stringify(messages.at(-1)));
      return fauxAssistantMessage("邀请已就绪");
    },
  ]);
  const id = await t.start({ input: "@【✦ 自动团队】 准备活动邀请", approvalMode: "auto" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(seen[0]).toContain(fileId);
  expect(seen[1]).toContain("内部编号C782");
  expect(seen[1]).not.toContain("不可转交");
  expect(seen[2]).toContain("松林公园");
  expect(seen[2]).toContain(fileId);
  expect(seen[2]).not.toContain("内部编号C782");
  expect(seen[3]).toContain("digest");
  expect(seen[3]).not.toContain("内部编号C782");
  expect(seen[4]).toContain(body);
  const source = await files.get(t.session, fileId);
  const preview = (digest: string, headers = t.owner) =>
    t.app.inject({
      headers,
      url: "/sessions/" + t.session + "/files/" + fileId + "/preview?digest=" + digest,
    });
  const digest = createHash("sha256").update(source.bytes).digest("hex");
  expect((await preview(digest)).json().text).toBe(source.bytes.toString());
  expect((await preview(digest, t.other)).statusCode).toBe(404);
  expect((await preview("0".repeat(64))).json().error.code).toBe("source_changed");
  const original = await files.getForTool(t.session, "邀请.md");
  expect((await files.list(t.session)).filter((f) => f.runId === id)).toHaveLength(1);
  expect(
    (
      await t.post(project + "/copy", {
        from: t.session,
        to: dest,
        create: true,
        fileId: original.id,
      })
    ).statusCode,
  ).toBe(200);
  const copy = await files.getForTool(dest, "邀请.md");
  const logistics = (await t.post(project + "/sessions", {})).json().id;
  const checklist = await files.upload(logistics, fileId, "物资.md", Buffer.from("请带水"));
  const other = await t.post(project + "/copy", {
    from: logistics,
    to: dest,
    fileId: checklist.id,
  });
  expect(other.statusCode).toBe(200);
  expect(copy.source?.sessionId).toBe(t.session);
  expect(other.json().source.sessionId).toBe(logistics);
  let checked = false;

  t.faux.setResponses([
    call("read", { fileId: other.json().id }),
    ({ messages }) => {
      checked = JSON.stringify(messages.at(-1)).includes("请带水");
      return call("read", { fileId: copy.id });
    },
    ({ messages }) =>
      call("edit", {
        fileId: copy.id,
        find: body,
        filename: "新版.md",
        replace:
          checked && JSON.stringify(messages.at(-1)).includes(body) ? body + "请带水" : "缺少原文",
      }),
    fauxAssistantMessage("已更新"),
  ]);
  const revision = await t.post("/sessions/" + dest + "/runs", {
    input: "根据物资清单补充邀请函",
    interactive: true,
    approvalMode: "auto",
  });
  expect((await t.finishedRun(revision.json().id)).status).toBe("succeeded");
  expect((await files.getForTool(dest, "新版.md")).parentId).toBe(copy.id);
  expect((await files.getForTool(dest, "新版.md")).bytes.toString()).toBe(body + "请带水");
  expect((await files.get(t.session, original.id)).bytes.toString()).toBe(body);
}, 20000);
it("pins sensitive attachments through approval and rejects foreign or changed bytes", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db),
    fileId = "d".repeat(32);
  const other = (await t.post("/sessions", {}, t.other)).json().id;
  await files.upload(other, fileId, "私有.txt", Buffer.from("其他账户"));
  const call = fauxAssistantMessage(
    fauxToolCall("delegate_task", {
      jobs: [
        {
          member: "核对",
          task: "核对时间",
          title: "核实",
          material: "",
          fileIds: [fileId],
          needs: [],
        },
      ],
    }),
    { stopReason: "toolUse" },
  );
  const start = () => t.start({ input: "@【✦ 自动团队】 准备邀请", approvalMode: "auto" });
  const seen: string[] = [];
  const done = (ctx: unknown) => {
    seen.push(JSON.stringify(ctx));
    return fauxAssistantMessage("结束");
  };
  t.faux.setResponses([call, done]);
  await t.finishedRun(await start());
  expect(seen[0]).toContain("找不到");
  expect(seen[0]).not.toContain("其他账户");
  await files.upload(t.session, fileId, "名单.txt", Buffer.from("alice@example.org"));
  t.faux.setResponses([call, done]);
  const run = await start();
  const approval = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(run, 0)).find((e) => e.type === "approval.requested");
      if (!event) throw new Error("缺少审批");
      return event.data;
    },
    { timeout: 4000 },
  );
  expect(approval.reason).toContain("名单.txt");
  expect(JSON.stringify(approval)).not.toContain("alice@example.org");
  await t.db
    .update(officeFiles)
    .set({ bytes: Buffer.from("替换后") })
    .where(eq(officeFiles.sessionId, t.session));
  await t.post("/runs/" + run + "/approvals", {
    approvalId: approval.approvalId,
    decision: "allow",
  });
  await t.finishedRun(run);
  expect(seen[1]).toContain("文件已变化");
  expect(seen[1]).not.toContain("替换后");
}, 20000);

it("keeps revisions separate from names and restores a previous version exactly once", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db);
  const a = "1".repeat(32),
    b = "2".repeat(32),
    name = "预算.md";
  for (const id of [a, b])
    await files.upload(t.session, id, name, Buffer.from("地点：松林公园，预算：10000"));
  const edit = (fileId: string, find: string, replace: string) =>
    fauxAssistantMessage(fauxToolCall("text_replace", { fileId, find, replace, filename: name }), {
      stopReason: "toolUse",
    });
  t.faux.setResponses([edit(a, "10000", "20000"), fauxAssistantMessage("已更新")]);
  const run = await t.start({ input: "只调整预算为两万元", approvalMode: "auto" });
  expect((await t.finishedRun(run)).status).toBe("succeeded");
  const list = () => files.list(t.session);
  const latest = (await list()).find((f) => f.runId === run)!;
  expect(latest.parentId).toBe(a);
  expect((await files.get(t.session, latest.id)).bytes.toString()).toBe(
    "地点：松林公园，预算：20000",
  );
  const restore = (id: string, headId: string, headers = t.owner) =>
    t.post("/sessions/" + t.session + "/files/" + id + "/restore", { headId }, headers);
  expect((await restore(a, latest.id, t.other)).statusCode).toBe(404);
  expect((await restore(b, latest.id)).statusCode).toBe(400);
  const replies = await Promise.all([restore(a, latest.id), restore(a, latest.id)]);
  expect(replies.map((r) => r.statusCode)).toEqual([200, 200]);
  const restored = replies[0]!.json();
  expect(restored.id).toBe(replies[1]!.json().id);
  expect(restored.restoredFrom).toBe(a);
  expect(fileHistory(await list(), latest.id).map((f) => f.id)).toEqual([
    a,
    latest.id,
    restored.id,
  ]);
  expect((await files.get(t.session, restored.id)).bytes.toString()).toContain("10000");
  expect((await restore(latest.id, a)).statusCode).toBe(409);
  t.faux.setResponses([edit(latest.id, "20000", "30000"), fauxAssistantMessage("已停止")]);
  await t.finishedRun(await t.start({ approvalMode: "auto" }));
  expect(await list()).toHaveLength(4);
  await t.store.saveContext(t.session, { policy: "readonly", revision: 0, rules: "", memory: "" });
  expect((await restore(latest.id, restored.id)).statusCode).toBe(400);
  expect(await list()).toHaveLength(4);
}, 20000);

it("forks a precise project snapshot with local picture links, atomically and once", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db);
  const path = "/projects/" + (await t.post("/projects", { name: "故事集" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const fileId = "f".repeat(32),
    imageId = "e".repeat(32),
    to = randomUUID();
  await files.upload(t.session, fileId, "故事.html", Buffer.from('<img src="cover.png">'));
  await files.upload(
    t.session,
    imageId,
    "封面.png",
    Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  );
  await files.upload(t.session, "c".repeat(32), "私密.txt", Buffer.from("不应复制"));
  const body = {
    from: t.session,
    to,
    fileId,
    create: true,
    images: [{ ref: "cover.png", id: imageId }],
  };
  const fork = (data = body) => t.post(path + "/copy", data);
  expect((await t.post(path + "/copy", body, t.other)).statusCode).toBe(404);
  expect(
    (await fork({ ...body, images: [...body.images, { ref: "invalid.png", id: "b".repeat(32) }] }))
      .statusCode,
  ).toBe(400);
  expect((await t.app.inject({ url: path, headers: t.owner })).json().sessions).toHaveLength(1);
  const [a, b] = await Promise.all([fork(), fork()]);
  expect(a.statusCode, a.body).toBe(200);
  expect(b.json().id).toBe(a.json().id);
  expect(await files.list(to)).toHaveLength(2);
  const image = await files.getForTool(to, "封面.png");
  expect(image.id).not.toBe(imageId);
  expect(a.json().source).toMatchObject({
    sessionId: t.session,
    fileId,
    version: 1,
    images: [{ ref: "cover.png", id: image.id }],
  });
  expect(JSON.stringify(await files.listForTools(to))).not.toContain(t.session);
  const dest = (await t.post(path + "/sessions", {})).json().id;
  await t.store.saveContext(dest, { policy: "readonly", revision: 0, rules: "", memory: "" });
  expect((await fork({ ...body, create: false, to: dest })).statusCode).toBe(400);
  expect(await files.list(dest)).toHaveLength(0);
  await t.db
    .update(officeFiles)
    .set({ bytes: Buffer.from("changed") })
    .where(eq(officeFiles.id, imageId));
  expect((await fork()).statusCode).toBe(409);
  expect((await files.get(to, image.id)).bytes.equals(image.bytes)).toBe(true);
}, 20000);

it("limits project references to an explicit source and reads a verified snapshot to make a new delivery", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db);
  const path = "/projects/" + (await t.post("/projects", { name: "秋游" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const dest = (await t.post(path + "/sessions", {})).json().id;
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const source = "活动方案.md",
    goal = "根据上次的活动方案制作一份邀请函";
  expect(referencePhrase("制作一份邀请函")).toBe("");
  expect(referencePhrase("不要参考上次的活动方案")).toBe("");
  expect(referencePhrase(goal)).not.toContain("邀请函");
  await files.upload(t.session, "d".repeat(32), "活动方案.txt", Buffer.from("未公开"));
  t.faux.setResponses([
    call("write", { filename: source, content: "松林公园，周六十点" }),
    fauxAssistantMessage("完成"),
  ]);
  expect(
    (await t.finishedRun(await t.start({ input: "起草活动方案", approvalMode: "auto" }))).status,
  ).toBe("succeeded");
  const original = await files.getForTool(t.session, source);
  const start = async (input: string) =>
    (
      await t.post("/sessions/" + dest + "/runs", {
        interactive: true,
        input,
        approvalMode: "auto",
      })
    ).json().id;
  const scoped = async (id: string) =>
    (await t.store.listEvents(id, 0)).find((e) => e.type === "run.started")?.data.scope?.tools;
  t.faux.setResponses([fauxAssistantMessage("好的")]);
  expect(await scoped((await t.finishedRun(await start("制作一份邀请函"))).id)).not.toContain(
    "use_project_file",
  );
  let seen = "",
    result = "";
  t.faux.setResponses([
    (ctx) => {
      seen = JSON.stringify(ctx);
      return call("use_project_file", { filename: source });
    },
    call("use_project_file", { filename: source }),
    ({ messages }) => {
      const reply = JSON.stringify(messages.at(-1));
      const id = reply.match(/[a-f0-9]{32}/)?.[0] ?? "missing";
      return call("read", { fileId: id });
    },
    ({ messages }) => {
      result = JSON.stringify(messages.at(-1));
      return call("write", {
        filename: "邀请函.md",
        content: result.includes("松林公园") ? "周六十点，松林公园见！" : "缺少资料",
      });
    },
    fauxAssistantMessage("已交付"),
  ]);
  const run = await start(goal);
  expect((await t.finishedRun(run)).status).toBe("succeeded");
  expect(await scoped(run)).toContain("use_project_file");
  expect(seen).not.toContain("未公开");
  expect(seen).not.toContain("松林公园");
  expect(seen).not.toContain("活动方案.txt");
  expect((await files.list(dest)).filter((f) => f.source?.fileId === original.id)).toHaveLength(1);
  expect(result).toContain("松林公园");
  expect((await files.getForTool(dest, "邀请函.md")).bytes.toString()).toContain("松林公园");
  expect((await files.get(t.session, original.id)).bytes.toString()).toBe("松林公园，周六十点");
}, 20000);

it("pins project choices across approval, content changes and policy changes", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db);
  const path = "/projects/" + (await t.post("/projects", { name: "展会" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const filename = "布展方案.md",
    input = "根据上次的布展方案制作邀请函";
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const start = async (session: string, input: string) =>
    (
      await t.post("/sessions/" + session + "/runs", {
        interactive: true,
        input,
        approvalMode: "auto",
      })
    ).json().id;
  for (const content of ["东厅", "西厅"]) {
    const from = (await t.post(path + "/sessions", {})).json().id;
    t.faux.setResponses([call("write", { filename, content }), fauxAssistantMessage("已生成")]);
    expect((await t.finishedRun(await start(from, "准备布展方案"))).status).toBe("succeeded");
  }
  const pending = async () => {
    t.faux.setResponses([
      call("use_project_file", { filename: filename + " #1" }),
      fauxAssistantMessage("结束"),
    ]);
    const id = await start(t.session, input);
    const approval = await vi.waitFor(
      async () => {
        const event = (await t.store.listEvents(id, 0)).find(
          (e) => e.type === "approval.requested",
        );
        if (!event) throw new Error("missing confirmation");
        return event.data;
      },
      { timeout: 3500 },
    );
    expect(approval.reason).toContain("来自");
    return async (decision: string) => {
      expect(
        (await t.post("/runs/" + id + "/approvals", { approvalId: approval.approvalId, decision }))
          .statusCode,
      ).toBe(200);
      await t.finishedRun(id);
      expect(await files.list(t.session)).toHaveLength(0);
    };
  };
  await (
    await pending()
  )("deny");
  const changed = await pending();
  await t.db
    .update(officeFiles)
    .set({ bytes: Buffer.from("已替换") })
    .where(eq(officeFiles.name, filename));
  await changed("allow");
  const restricted = await pending();
  await t.store.saveContext(t.session, { policy: "readonly", revision: 0, rules: "", memory: "" });
  await restricted("allow");
}, 20000);

it("streams intermediate team writing and keeps the complete handoff", async () => {
  const t = await accounts(250);
  const paragraph = "活动将于周六开始，集合地点在公园东门。".repeat(12);
  t.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("delegate_task", {
        jobs: [
          { member: "撰稿", task: "撰写邀请函", title: "写邀请", material: "周六", needs: [] },
        ],
      }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage(paragraph),
    fauxAssistantMessage("写好了"),
  ]);
  const id = await t.start({ input: "@【✦ 自动团队】 写邀请", approvalMode: "auto" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  const events = await t.store.listEvents(id, 0);
  const updates = events
    .filter((e) => e.type === "tool.updated")
    .map((e) => JSON.parse(e.data.text).jobs[0]);
  const parts = updates.filter(
    (j) => j.status === "running" && j.result && j.result.length < paragraph.length,
  );
  expect(new Set(parts.map((j) => j.result)).size).toBeGreaterThan(1);
  expect(parts.every((j) => paragraph.startsWith(j.result))).toBe(true);
  expect(updates.at(-1)).toMatchObject({ result: paragraph, status: "succeeded" });
}, 20000);

it("combines separate project outputs and asks before using an indirect match", async () => {
  const t = await accounts(),
    files = new SessionFiles(t.db);
  const path = "/projects/" + (await t.post("/projects", { name: "亲子秋游" })).json().id;
  await t.post(path + "/sessions", { sessionId: t.session });
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const create = async (input: string, filename: string, content: string) => {
    const from = (await t.post(path + "/sessions", {})).json().id;
    t.faux.setResponses([call("write", { filename, content }), fauxAssistantMessage("已完成")]);
    const run = (
      await t.post("/sessions/" + from + "/runs", {
        interactive: true,
        input,
        approvalMode: "auto",
      })
    ).json().id;
    expect((await t.finishedRun(run)).status).toBe("succeeded");
    return from;
  };
  const source = await create("周末安排", "活动方案.md", "松林公园，周六十点，内部编号A123");
  await create("准备出行装备", "物资清单.txt", "每人带水");
  await files.upload(source, "a".repeat(32), "私人笔记.md", Buffer.from("松林公园，未授权"));
  const [owner] = await t.db
    .select({ id: accountsTable.id })
    .from(accountsTable)
    .where(eq(accountsTable.username, "alice"));
  const ref = (input: string, enabled: (name: string) => boolean = () => true) =>
    projectReference(files, owner!.id, path.split("/").at(-1)!, t.session, input, enabled);
  expect(
    referencePhrase(
      '概括这段话\n<attachment name="资料">\n根据上次的活动方案写一封信\n</attachment>',
    ),
  ).toBe("");
  expect(await ref("无需参考上次的活动方案")).toBeUndefined();
  expect(await ref("参考上次的松林公园", (n) => n !== "read_attachment")).toBeUndefined();
  expect((await ref("参考上次的出行装备"))?.check({ filename: "物资清单.txt" })).toMatchObject({
    reason: expect.stringContaining("标题"),
  });
  const indirect = await ref("根据上次的松林公园制作邀请函");
  expect(indirect?.check({ filename: "活动方案.md" })).toMatchObject({
    reason: expect.stringContaining("正文"),
  });
  expect(() => indirect!.check({ filename: "私人笔记.md" })).toThrow();
  let afterDenial = "";
  t.faux.setResponses([
    call("use_project_file", { filename: "活动方案.md" }),
    (ctx) => {
      afterDenial = JSON.stringify(ctx);
      return fauxAssistantMessage("没有引用。");
    },
  ]);
  const denied = await t.start({
    input: "参考上次提到松林公园的那份方案，写一封邀请函",
    approvalMode: "auto",
  });
  const approval = await vi.waitFor(
    async () => {
      const event = (await t.store.listEvents(denied, 0)).find(
        (e) => e.type === "approval.requested",
      );
      if (!event) throw new Error("missing topic confirmation");
      return event.data;
    },
    { timeout: 4000 },
  );
  expect(approval.reason).toContain("正文");
  expect(
    (
      await t.post("/runs/" + denied + "/approvals", {
        approvalId: approval.approvalId,
        decision: "deny",
      })
    ).statusCode,
  ).toBe(200);
  await t.finishedRun(denied);
  expect(afterDenial).toContain("拒绝");
  expect(afterDenial).not.toContain("A123");
  expect(afterDenial).not.toContain("未授权");
  expect(await files.list(t.session)).toHaveLength(0);
  let before = "",
    first = "",
    second = "";
  t.faux.setResponses([
    (ctx) => {
      before = JSON.stringify(ctx);
      return call("use_project_file", { filename: "活动方案.md" });
    },
    call("use_project_file", { filename: "物资清单.txt" }),
    call("read", { fileId: "活动方案.md" }),
    ({ messages }) => {
      first = JSON.stringify(messages.at(-1));
      return call("read", { fileId: "物资清单.txt" });
    },
    ({ messages }) => {
      second = JSON.stringify(messages.at(-1));
      return call("write", {
        filename: "邀请函.md",
        content:
          first.includes("松林公园") && second.includes("每人带水")
            ? "周六十点，松林公园见，请带水。"
            : "缺少资料",
      });
    },
    fauxAssistantMessage("已整合两份资料"),
  ]);
  const run = await t.start({
    input: "请结合上次的活动方案和物资清单，制作一份邀请函",
    approvalMode: "auto",
  });
  expect((await t.finishedRun(run)).status).toBe("succeeded");
  expect(before).not.toContain("A123");
  expect(before).not.toContain("私人笔记");
  expect((await files.list(t.session)).filter((f) => f.source)).toHaveLength(2);
  expect((await files.getForTool(t.session, "邀请函.md")).bytes.toString()).toBe(
    "周六十点，松林公园见，请带水。",
  );
  expect((await t.store.listEvents(run, 0)).some((e) => e.type === "approval.requested")).toBe(
    false,
  );
}, 20000);

it("loads an installed skill only for the current request and enforces its manifest", async () => {
  const t = await accounts();
  const { id } = await t.extensions.skills.install(
    "---\nname: outline\ndescription: 整理提纲\ncocraft-tools: [read]\n---\n提纲专属规则甲乙丙",
  );
  const seen: string[] = [];
  t.faux.setResponses([
    ({ messages }) => {
      seen.push(JSON.stringify(messages));
      return fauxAssistantMessage(fauxToolCall("load_skill", { id }), { stopReason: "toolUse" });
    },
    ({ messages }) => {
      seen.push(JSON.stringify(messages));
      return fauxAssistantMessage(
        fauxToolCall("text_create", { filename: "oops.txt", content: "oops" }),
        { stopReason: "toolUse" },
      );
    },
    fauxAssistantMessage("完成"),
    ({ messages }) => {
      seen.push(JSON.stringify(messages));
      return fauxAssistantMessage("ok");
    },
  ]);
  await t.finishedRun(await t.start({ input: "把想法整理成提纲" }));
  expect(seen[0]).toContain("整理提纲");
  expect(seen[0]).not.toContain("提纲专属规则甲乙丙");
  expect(seen[1]).toContain("提纲专属规则甲乙丙");
  expect(await new SessionFiles(t.db).list(t.session)).toHaveLength(0);
  expect(JSON.stringify(await t.store.listMessages(t.session))).not.toContain("提纲专属规则甲乙丙");
  await t.extensions.toggle("skill-" + id, false);
  await t.finishedRun(await t.start({ input: "继续", context: { historyTurns: 0 } }));
  expect(seen[2]).not.toContain("整理提纲");
  expect(seen[2]).not.toContain("提纲专属规则甲乙丙");
}, 20000);
it("recovers local file errors with actionable model-only feedback, including goals", async () => {
  const t = await accounts();
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const files = new SessionFiles(t.db);
  await files.upload(t.session, "b".repeat(32), "notice.txt", Buffer.from("Friday"));
  for (const advanceGoal of [false, true]) {
    const goal = "核对原文";
    const plan = (status: string) =>
      call("update_tasks", { goal, tasks: [{ title: "核对", status }] });
    let feedback = "";
    t.faux.setResponses([
      ...(advanceGoal ? [plan("active")] : []),
      call("read", { fileId: "missing.txt" }),
      ({ messages }) => {
        feedback = JSON.stringify(messages.at(-1));
        return call("read", { fileId: "notice.txt" });
      },
      ...(advanceGoal ? [plan("done")] : []),
      fauxAssistantMessage("Friday"),
    ]);
    const id = await t.start(advanceGoal ? { advanceGoal, goal } : {});
    expect((await t.finishedRun(id)).status).toBe("succeeded");
    expect(feedback).toContain("最新版本");
    const events = await t.store.listEvents(id, 0);
    expect(JSON.stringify(events)).not.toContain("调度提示");
    expect(JSON.stringify(await t.store.listMessages(t.session))).not.toContain("调度提示");
    expect(
      events.flatMap((e) =>
        e.type === "tool.completed" && e.data.toolName === "read" ? [e.data.isError] : [],
      ),
    ).toEqual([true, false]);
  }
}, 30000);

it("prevents replay of an external action and allows a grounded text response after repeated failures", async () => {
  const t = await accounts();
  const tool = t.mcp.tools[0]!;
  const spy = vi.spyOn(tool, "execute");
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const submit = () => call(tool.name, { text: "once" });
  let closing = "";
  t.faux.setResponses([
    submit(),
    call("ls", {}),
    submit(),
    call("read", { fileId: "missing.txt" }),
    call("read", { fileId: "missing.txt" }),
    ({ messages }) => {
      closing = JSON.stringify([
        messages.findLast((m) => m.role === "toolResult"),
        getCurrentTools(messages).length,
      ]);
      return fauxAssistantMessage("未找到附件");
    },
  ]);
  const id = await t.start({ approvalMode: "full" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(spy).toHaveBeenCalledTimes(1);
  expect(closing).toContain("不再调用工具");
  expect(JSON.parse(closing)[1]).toBe(0);
  const events = await t.store.listEvents(id, 0);
  expect(JSON.stringify(events)).toContain("重复操作已拦截");
  expect(JSON.stringify(events)).toContain("上次相同参数");
}, 30000);
it("checks real local delivery, repairs only the missing file and keeps the premature claim out of history", async () => {
  const t = await accounts();
  const write = (filename: string, content: string) =>
    fauxAssistantMessage(fauxToolCall("write", { filename, content }), { stopReason: "toolUse" });
  const files = new SessionFiles(t.db);
  await files.upload(t.session, "a".repeat(32), "须知.md", Buffer.from("同名旧资料"));
  let seen = "",
    tools: string[] = [];
  t.faux.setResponses([
    write("活动.md", "周六"),
    fauxAssistantMessage("全部完成，两个附件均可下载。"),
    ({ messages }) => {
      seen = JSON.stringify(messages.at(-1));
      tools = getCurrentTools(messages).map((t) => t.name);
      return write("须知.md", "九点集合");
    },
    fauxAssistantMessage("已交付两份文件。"),
  ]);
  const id = await t.start({ input: "生成《活动.md》和《须知.md》" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(seen).toContain("尚未生成 须知.md");
  expect(tools).toContain("write");
  expect(tools).not.toContain("delegate_task");
  expect(tools.some((n) => n.startsWith("mcp__"))).toBe(false);
  const history = JSON.stringify(await t.store.listMessages(t.session));
  expect(history).not.toContain("均可下载");
  expect(history).not.toContain("本轮交付核对");
  expect(history).toContain("已交付两份文件");
  expect((await files.list(t.session)).filter((f) => f.runId === id)).toHaveLength(2);
}, 30000);
it("feeds exact content issues to the model and checks the revised file before completion", async () => {
  const t = await accounts();
  const call = (name: string, args: Record<string, string>) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const filename = "通知.md";
  let hint = "";
  t.faux.setResponses([
    call("write", { filename, content: "待定" }),
    ({ messages }) => {
      hint = JSON.stringify(messages.at(-1));
      return call("edit", { fileId: filename, filename, find: "待定", replace: "周六" });
    },
    fauxAssistantMessage("已生成通知。"),
  ]);
  const id = await t.start({ input: "创建《通知.md》，正文必须包含「周六」，不得包含「待定」" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(hint).toContain("缺少「周六」");
  expect(hint).toContain("仍包含「待定」");
  const messages = await t.store.listMessages(t.session);
  expect(JSON.stringify(messages.at(-1))).toContain("已生成通知");
  expect(JSON.stringify(messages)).not.toContain("交付核对");
}, 30000);
it("does not accept two unsupported claims, or retry a failed file operation on a completion claim", async () => {
  const t = await accounts();
  const claim = () => fauxAssistantMessage("已生成 PDF，点击下载。");
  t.faux.setResponses([claim(), claim()]);
  const id = await t.start({ input: "帮我生成 PDF" });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "step.started")).toHaveLength(2);
  expect(JSON.stringify((await t.store.listMessages(t.session)).at(-1))).toContain("尚未生成 .pdf");
  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("edit", { fileId: "missing.md", find: "a", replace: "b" }), {
      stopReason: "toolUse",
    }),
    fauxAssistantMessage("已修改文件。"),
  ]);
  const next = await t.start({ input: "修改 missing.md" });
  expect((await t.finishedRun(next)).status).toBe("succeeded");
  expect(JSON.stringify((await t.store.listMessages(t.session)).at(-1))).toContain(
    "最后一次文件操作没有成功",
  );
}, 30000);

it("does not close an explicit file goal just because the checklist says done", async () => {
  const t = await accounts();
  const goal = "生成《活动流程.md》";
  t.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("update_tasks", { goal, tasks: [{ title: "整理", status: "done" }] }),
      { stopReason: "toolUse" },
    ),
    fauxAssistantMessage("已完成"),
  ]);
  const id = await t.start({ goal, advanceGoal: true, input: "继续" });
  const run = await t.finishedRun(id);
  expect(run.error?.code).toBe("goal_paused");
  expect(run.error?.message).toContain("活动流程.md");
  expect(JSON.stringify((await t.store.listMessages(t.session)).at(-1))).not.toContain("已完成");
}, 30000);
it("replans remaining work after a missing source, hands off a draft and delivers one checked file in ordinary chat", async () => {
  const t = await accounts();
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  const goal = "制作通知",
    filename = "通知.md";
  const plan = (tasks: Record<string, string>[], extra: object = {}) =>
    call("update_tasks", { goal, tasks, ...extra });
  const first = { title: "核对日期", status: "done" };
  const old = { title: "整理附件", status: "active" };
  const last = { title: "交付通知", status: "pending" };
  const jobs = [
    { member: "文案", title: "整理要点", task: "起草", material: "周六北门", needs: [] },
    { member: "校对", title: "核对地点", task: "核对集合信息", material: "", needs: ["文案"] },
  ];
  const seen: string[] = [];
  t.faux.setResponses([
    plan([first, old, last], {
      agreements: "不编造信息",
      criteria: [{ filename, contains: ["周六"] }],
    }),
    call("read", { fileId: "missing.md" }),
    ({ messages }) => {
      seen.push(JSON.stringify(messages.at(-1)));
      return plan([{ title: "核对已知信息", status: "active" }, last], {
        revision: { reason: "附件缺失，使用已确认的信息", replace: ["整理附件"] },
      });
    },
    call("delegate_task", { jobs }),
    ({ messages }) => {
      seen.push(JSON.stringify(messages));
      return fauxAssistantMessage("周六北门见");
    },
    ({ messages }) => {
      seen.push(JSON.stringify(messages));
      return fauxAssistantMessage("时间地点齐全");
    },
    ({ messages }) => {
      seen.push(JSON.stringify(messages.at(-1)));
      return call("write", { filename, content: "周六北门见" });
    },
    plan([
      { title: "核对已知信息", status: "done" },
      { ...last, status: "done" },
    ]),
    fauxAssistantMessage("已完成"),
  ]);
  const id = await t.start({
    input: "根据资料制作《通知.md》，私有备注不外发，已确认周六北门",
    approvalMode: "auto",
  });
  const run = await t.finishedRun(id);
  const events = await t.store.listEvents(id, 0);
  const failures = events.flatMap((e) =>
    e.type === "tool.completed" && e.data.isError ? [e.data.text] : [],
  );
  expect(failures, JSON.stringify(failures)).toHaveLength(1);
  expect(run.status).toBe("succeeded");
  expect(seen[0]).toContain("调整剩余计划");
  expect(seen[1]).not.toContain("私有备注");
  expect(seen[2]).toContain("周六北门见");
  expect(seen[3]).toContain("分工已返回");
  const snapshot = await t.store.progress(id, true);
  expect(snapshot?.tasks.map((t) => t.title)).toEqual(["核对日期", "核对已知信息", "交付通知"]);
  expect(snapshot?.agreements).toBe("不编造信息");
  expect(snapshot?.review?.[0]?.passed).toBe(true);
  expect(snapshot?.files).toHaveLength(1);
  expect(JSON.stringify(events)).not.toContain("进度核对（仅供参考");
}, 30000);

it("keeps simple turns direct and continues independent steps while one item is blocked", async () => {
  const t = await accounts();
  t.faux.setResponses([fauxAssistantMessage("四")]);
  const simple = await t.start({ input: "二加二是多少" });
  await t.finishedRun(simple);
  const log = await t.store.listEvents(simple, 0);
  expect(log.filter((e) => e.type === "step.started")).toHaveLength(1);
  expect(log.some((e) => e.type === "tool.started")).toBe(false);
  const goal = "整理活动";
  const blocked = { title: "补全名单", status: "blocked", note: "等待用户补充" };
  const step = { title: "确认日期", status: "pending" };
  const plan = (status: string) =>
    fauxAssistantMessage(
      fauxToolCall("update_tasks", { goal, tasks: [blocked, { ...step, status }] }),
      { stopReason: "toolUse" },
    );
  t.faux.setResponses([plan("pending"), fauxAssistantMessage("正在等名单"), plan("done")]);
  const id = await t.start({ goal, advanceGoal: true });
  expect((await t.finishedRun(id)).error?.code).toBe("goal_paused");
  const events = await t.store.listEvents(id, 0);
  expect(events.filter((e) => e.type === "goal.advanced")).toMatchObject([
    { data: { next: "确认日期" } },
  ]);
  expect((await t.store.progress(id))?.tasks[1]?.status).toBe("done");
}, 30000);

it("honours solo work and denial before any dynamic member receives a prompt", async () => {
  const t = await accounts();
  t.faux.setResponses([
    ({ messages }) => {
      expect(getCurrentTools(messages).map((t) => t.name)).not.toContain("delegate_task");
      return fauxAssistantMessage("直接完成");
    },
  ]);
  const solo = await t.start({ input: "不用分工，直接帮我整理" });
  expect((await t.finishedRun(solo)).status).toBe("succeeded");
  const jobs = [{ member: "核对", title: "检查", task: "检查日期", material: "周六", needs: [] }];
  t.faux.setResponses([
    fauxAssistantMessage(fauxToolCall("delegate_task", { jobs }), { stopReason: "toolUse" }),
    fauxAssistantMessage("主助手已收尾"),
  ]);
  const id = await t.start({ input: "整理活动并核对" });
  const pending = await vi.waitFor(
    async () => {
      const e = (await t.store.listEvents(id, 0)).find((e) => e.type === "approval.requested");
      if (!e) throw new Error("等待审批");
      return e.data;
    },
    { timeout: 3500 },
  );
  expect(pending.arguments).toEqual({ jobs });
  await t.post("/runs/" + id + "/approvals", { decision: "deny", approvalId: pending.approvalId });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  const events = await t.store.listEvents(id, 0);
  expect(events.some((e) => e.type === "tool.updated")).toBe(false);
  expect(JSON.stringify(events)).toContain("主助手已收尾");
}, 30000);

it("pins package resources to the selected skill and gives each member just its assigned method", async () => {
  const t = await accounts();
  const { compile } = await import("../src/code-project.ts");
  const id = "d".repeat(32);
  await new SessionFiles(t.db).upload(
    t.session,
    id,
    "page.html",
    Buffer.from(
      await compile("<html><head></head><body>private-heading</body></html>", [
        { path: "main.ts", content: "import './style.css'; console.log('private-module')" },
        { path: "style.css", content: "main{color:red}/*style-only*/" },
      ]),
    ),
  );
  const lib = t.extensions.skills;
  const source = (name: string) =>
    "---\nname: " + name + "\ndescription: Audit\ncocraft-tools: [read]\n---\nMethod-" + name;
  const files = (content: string) => [{ path: "references/spec.md", content }];
  await expect(
    lib.install(source("bad"), [{ path: "assets/../private.txt", content: "x" }]),
  ).rejects.toThrow();
  const a = await lib.install(source("layout"), files("layout-only"));
  const b = await lib.install(source("copy"), files("copy-only"));
  await lib.update(a.id, 1, source("layout"), files("new"));
  await lib.update(a.id, 2);
  expect((await lib.version(a.id)).files).toEqual(files("layout-only"));
  await t.extensions.load();
  const seen: string[] = [];
  const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
    fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
  t.faux.setResponses([
    call("delegate_task", {
      jobs: [
        {
          member: "设计",
          title: "审查布局",
          task: "检查首页",
          material: "",
          fileIds: [id],
          codePath: "style.css",
          needs: [],
          skillIds: [a.id],
        },
        {
          member: "编辑",
          title: "审查文案",
          task: "检查标题",
          material: "示例",
          needs: ["设计"],
          skillIds: [b.id],
        },
      ],
    }),
    (ctx) => {
      seen.push(JSON.stringify(ctx));
      return call("skill_resource", { skillId: a.id, path: "references/spec.md" });
    },
    (ctx) => {
      seen.push(JSON.stringify(ctx));
      return call("propose_edits", { edits: [{ oldText: "color:red", newText: "color:blue" }] });
    },
    fauxAssistantMessage("布局建议"),
    (ctx) => {
      seen.push(JSON.stringify(ctx));

      return fauxAssistantMessage("标题建议");
    },
    fauxAssistantMessage("整合建议"),
  ]);
  const run = await t.start({
    input: "@【✦ 自动团队】 优化页面",
    approvalMode: "auto",
    skillIds: [a.id, b.id],
  });
  const done = await t.finishedRun(run);
  const events = await t.store.listEvents(run, 0);
  expect(seen.length, JSON.stringify(events.slice(-4))).toBe(3);
  expect(done.status).toBe("succeeded");
  expect(seen[0]).toContain("style-only");
  expect(seen[0]).not.toMatch(/private-heading|private-module/);
  expect(seen[2]).not.toContain("style-only");
  expect(seen[0]).toContain("Method-layout");
  expect(seen[0]).not.toMatch(/layout-only|Method-copy/);
  expect(seen[1]).toContain("layout-only");
  expect(seen[2]).toContain("Method-copy");
  expect(seen[2]).toContain("color:blue");
  expect(seen[2]).toContain("style.css");
  expect(seen[2]).not.toContain("propose_edits");
  expect(seen[2]).not.toMatch(/layout-only|Method-layout/);
}, 30000);

it.each(["same", "incremental", "disabled", "resource-changed", "explicit-changed"])(
  "pins installed methods across a pending question (%s)",
  async (scenario) => {
    const t = await accounts();
    const lib = t.extensions.skills;
    const source = (name: string, tools: string) =>
      "---\nname: " +
      name +
      "\ndescription: 审查\ncocraft-tools: [" +
      tools +
      "]\n---\nprivate-method-" +
      name;
    const refs = (content: string) => [{ path: "references/spec.md", content }];
    const a = await lib.install(source("layout", "read, write"), refs("layout-ref"));
    const b = await lib.install(source("copy", "read"), refs("copy-ref"));
    const explicit = scenario === "explicit-changed";
    const incremental = scenario === "incremental";
    const shouldResume = scenario === "same" || incremental;
    const call = (name: string, args: Parameters<typeof fauxToolCall>[1]) =>
      fauxAssistantMessage(fauxToolCall(name, args), { stopReason: "toolUse" });
    const contexts: string[] = [];
    t.faux.setResponses([
      ...(explicit
        ? []
        : incremental
          ? [call("load_skill", { id: a.id }), call("load_skill", { id: b.id })]
          : [call("load_skill", { id: a.id, also: [b.id] })]),
      (ctx) => {
        contexts.push(JSON.stringify(ctx));
        return call("request_user_input", { questions: [{ question: "选择版本？" }] });
      },
      (ctx) => {
        contexts.push(JSON.stringify(ctx));
        return call("skill_resource", {
          skillId: a.id,
          path: "references/spec.md",
          also: [{ skillId: b.id, path: "references/spec.md" }],
        });
      },
      (ctx) => {
        contexts.push(JSON.stringify(ctx));
        return fauxAssistantMessage("完成");
      },
    ]);
    const id = await t.start({
      input: "整理版式和文案",
      ...(explicit ? { skillIds: [a.id, b.id] } : {}),
    });
    const question = await vi.waitFor(
      async () => {
        const e = (await t.store.listEvents(id, 0)).at(-1);
        if (e?.type !== "tool.started" || e.data.toolName !== "request_user_input")
          throw Error("waiting");
        return e.data;
      },
      { timeout: 4000 },
    );
    await t.runs.shutdown();
    expect(contexts[0]).toContain("private-method-layout");
    expect(contexts[0]).toContain("private-method-copy");
    expect(JSON.stringify(await t.store.listMessages(t.session))).not.toContain("private-method");
    expect((await t.store.recentRequests(t.session, 1))[0]?.skills?.slice().sort()).toEqual([
      b.id,
      a.id,
    ]);
    if (scenario === "disabled") await t.extensions.toggle("skill-" + b.id, false);
    else if (!shouldResume) await lib.update(b.id, 1, source("copy", "read"), refs("new-ref"));
    await lib.load();
    const next = t.manager();
    try {
      const interrupted = await next.recoverInterruptedRuns((actor, run, input) =>
        accessForRun(
          {
            store: t.store,
            sessionFiles: new SessionFiles(t.db),
            extensions: t.extensions,
            tools: t.mcp.tools,
          },
          actor,
          run.sessionId,
          input,
        ),
      );
      if (!shouldResume) {
        expect(interrupted).toContain(id);
        expect(contexts).toHaveLength(1);
        return;
      }
      expect(interrupted).toEqual([]);
      await vi.waitFor(() =>
        expect(next.answer(id, { toolCallId: question.toolCallId, answers: ["第二版"] })).toBe(
          true,
        ),
      );
      await next.waitForRun(id);
      expect(contexts[1]).toContain("private-method-copy");
      expect(contexts[1]).not.toContain('"name":"write"');
      expect(contexts[2]).toContain("layout-ref");
      expect(contexts[2]).toContain("copy-ref");
      expect(
        (await t.store.listEvents(id, 0)).filter(
          (e) => e.type === "tool.started" && e.data.toolName === "load_skill",
        ),
      ).toHaveLength(incremental ? 2 : 1);
    } finally {
      await next.shutdown();
    }
  },
  30000,
);

it("keeps pure chat free of builtin, interactive and discovered tools", async () => {
  const t = await accounts();
  let names: string[] | undefined;
  t.faux.setResponses([
    ({ messages }) => {
      names = getCurrentTools(messages).map((x) => x.name);
      return fauxAssistantMessage("你好");
    },
  ]);
  const id = await t.start({ noTools: true });
  expect((await t.finishedRun(id)).status).toBe("succeeded");
  expect(names).toEqual([]);
  expect(
    (
      await t.post("/sessions/" + t.session + "/runs", {
        input: "test",
        noTools: true,
        skillId: "html",
      })
    ).statusCode,
  ).toBe(400);
}, 30000);

it("optimizes only the supplied draft with an enabled tool model", async () => {
  const t = await accounts();
  const url = "/tools/optimize",
    body = { prompt: "写篇文章", model: "faux/beta" };
  expect((await t.app.inject({ method: "POST", url, payload: body })).statusCode).toBe(401);
  expect((await t.post(url, { ...body, prompt: "   " })).statusCode).toBe(400);
  expect((await t.post(url, { ...body, model: "faux/missing" })).statusCode).toBe(400);
  let input = "";
  t.faux.setResponses([
    ({ messages }) => {
      input = JSON.stringify(messages);
      return fauxAssistantMessage("「请写一篇文章」");
    },
  ]);
  const result = await t.post(url, body);
  expect(result.json()).toEqual({ prompt: "请写一篇文章" });
  expect(input).toContain("prompt optimizer");
  expect(input).toContain(body.prompt);
  expect(await t.store.listMessages(t.session)).toHaveLength(0);
}, 30000);

it("rewrites a private memory query without the account profile or tools", async () => {
  const t = await accounts();
  const url = "/tools/memory-query",
    body = { prompt: "页面配色", model: "faux/alpha" };
  expect((await t.app.inject({ method: "POST", url, payload: body })).statusCode).toBe(401);
  expect((await t.post(url, { ...body, prompt: "a".repeat(2001) })).statusCode).toBe(400);
  expect((await t.post(url, { ...body, model: "faux/none" })).statusCode).toBe(400);
  await t.app.inject({
    method: "PUT",
    url: "/auth/memory",
    headers: t.owner,
    payload: { revision: 0, enabled: true, memory: "不可外发的账号资料" },
  });
  let seen = "";
  t.faux.setResponses([
    ({ messages }) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("视觉 色彩 风格");
    },
  ]);
  const result = await t.post(url, body);
  expect(result.json()).toEqual({ prompt: "视觉 色彩 风格" });
  expect(seen).toContain("页面配色");
  expect(seen).not.toContain("不可外发的账号资料");
  expect(await t.store.listMessages(t.session)).toHaveLength(0);
}, 30000);
it("steers the live owner run once at the next model call without dropping the task or tool results", async () => {
  const t = await accounts();
  let received = "";
  t.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("request_user_input", { questions: [{ question: "面向谁？" }] }),
      { stopReason: "toolUse" },
    ),
    ({ messages }) => {
      received = JSON.stringify(messages);
      return fauxAssistantMessage("已修改");
    },
  ]);
  const run = await t.start({ input: "写一篇邀请函", context: { historyTurns: 0 } });
  const base = "/runs/" + run;
  const listed = async () =>
    (await t.app.inject({ url: "/sessions", headers: t.owner }))
      .json()
      .sessions.find((s: { id: string }) => s.id === t.session);
  expect((await listed()).running).toBe(true);
  expect(
    (await t.app.inject({ url: "/sessions/" + t.session + "/messages", headers: t.owner })).json()
      .running,
  ).toBe(true);
  expect((await t.app.inject({ url: "/sessions/" + t.session, headers: t.other })).statusCode).toBe(
    404,
  );
  const question = await vi.waitFor(
    async () => {
      const last = (await t.store.listEvents(run, 0)).at(-1);
      if (last?.type !== "tool.started") throw Error("waiting for question");
      return last.data;
    },
    { timeout: 4000 },
  );
  const a = { id: "a".repeat(32), text: "改在周五" },
    b = { id: "b".repeat(32), text: "加上集合地点" };
  const url = base + "/supplements";
  expect((await t.post(url, a, t.other)).statusCode).toBe(404);
  expect((await t.post(url, { ...a, text: "  " })).statusCode).toBe(400);
  expect((await t.post(url, { ...a, text: "x".repeat(16001) })).statusCode).toBe(400);
  const results = await Promise.all([t.post(url, a), t.post(url, a), t.post(url, b)]);
  expect(results.map((r) => r.statusCode)).toEqual([202, 202, 202]);
  expect((await t.post(url, { ...a, text: "不同内容" })).statusCode).toBe(409);
  expect(
    (await t.post(base + "/answers", { toolCallId: question.toolCallId, answers: ["家长"] }))
      .statusCode,
  ).toBe(200);
  expect((await t.finishedRun(run)).status).toBe("succeeded");
  expect((await listed()).running).toBeUndefined();
  for (const text of ["写一篇邀请函", "家长", a.text, b.text]) expect(received).toContain(text);
  expect((await t.post(url, a)).statusCode).toBe(409);
  const events = await t.store.listEvents(run, 0);
  expect(expectContiguous(events)).toBe(true);
  expect(events.filter((e) => e.type === "input.queued")).toHaveLength(2);
  expect(events.flatMap((e) => (e.type === "input.applied" ? [e.data.id] : []))).toEqual([
    a.id,
    b.id,
  ]);
  const saved = (
    await t.app.inject({ url: "/sessions/" + t.session + "/messages", headers: t.owner })
  ).json();
  expect(await t.store.recentRequests(t.session, 8)).toMatchObject([
    { runId: run, text: "写一篇邀请函" },
  ]);
  expect(saved.running).toBeUndefined();
  expect(saved.pending).toBeUndefined();
  expect(saved.messages.filter((m: { supplementId?: string }) => m.supplementId)).toMatchObject([
    { supplementId: a.id, text: a.text },
    { supplementId: b.id, text: b.text },
  ]);
}, 15000);
it("keeps undelivered supplements out of model history on cancellation", async () => {
  const t = await accounts();
  t.faux.setResponses([
    fauxAssistantMessage(
      fauxToolCall("request_user_input", { questions: [{ question: "地点？" }] }),
      { stopReason: "toolUse" },
    ),
  ]);
  const run = await t.start();
  await vi.waitFor(
    async () => expect((await t.store.listEvents(run, 0)).at(-1)?.type).toBe("tool.started"),
    { timeout: 4000 },
  );
  const input = { id: "a".repeat(32), text: "稍后确认" };
  expect((await t.post("/runs/" + run + "/supplements", input)).statusCode).toBe(202);
  await t.post("/runs/" + run + "/cancel", {});
  expect((await t.finishedRun(run)).status).toBe("cancelled");
  const saved = (
    await t.app.inject({ url: "/sessions/" + t.session + "/messages", headers: t.owner })
  ).json();
  expect(saved.pending).toEqual([{ runId: run, input }]);
  expect(JSON.stringify(saved.messages)).not.toContain(input.text);
}, 15000);

it("accepts text while a plain answer streams and continues the same run without a tool call", async () => {
  const t = await accounts(60);
  const input = { id: "b".repeat(32), text: "周四上午" };
  let seen = "";
  t.faux.setResponses([
    fauxAssistantMessage("花园开放日的初步安排，包含植物拓印、晨间漫步和茶会。".repeat(4)),
    ({ messages }) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("已调整");
    },
  ]);
  const run = await t.start({ input: "拟定展览安排", context: { historyTurns: 0 } });
  await vi.waitFor(
    async () =>
      expect((await t.store.listEvents(run, 0)).some((e) => e.type === "message.delta")).toBe(true),
    { timeout: 4000 },
  );
  expect((await t.post("/runs/" + run + "/supplements", input)).statusCode).toBe(202);
  expect((await t.finishedRun(run)).status).toBe("succeeded");
  expect(seen).toContain("拟定展览安排");
  expect(seen).toContain(input.text);
  const events = await t.store.listEvents(run, 0);
  expect(events.filter((e) => e.type === "step.started")).toHaveLength(2);
  expect(events.filter((e) => e.type === "input.applied")).toHaveLength(1);
  expect(expectContiguous(events)).toBe(true);
}, 15000);

it("runs a fixed composition with two installed methods and isolates each assignment", async () => {
  const t = await accounts();
  const methods = await Promise.all(
    ["outline", "review"].map((n) =>
      t.extensions.skills.install(
        "---\nname: " + n + "\ndescription: Method\ncocraft-tools: [read]\n---\nPrivateMethod-" + n,
        [],
      ),
    ),
  );
  await t.extensions.load();
  const lead = {
    name: "发布准备",
    face: "🦉",
    instructions: "组织分工并汇总",
    members: ["✦需求分析", "✦体验审核"],
  };
  const saved = await t.app.inject({
    method: "PUT",
    url: "/auth/agents",
    headers: t.owner,
    payload: { revision: 0, agents: [lead] },
  });
  expect(saved.statusCode, saved.body).toBe(200);
  const jobs = methods.map((s, i) => ({
    member: i ? "体验审核" : "需求分析",
    task: "检查提案",
    title: "审核",
    material: "公开样例",
    needs: i ? ["需求分析"] : [],
    skillIds: [s.id],
  }));
  const contexts: string[] = [];
  t.faux.setResponses([
    (ctx) => {
      contexts.push(JSON.stringify(ctx));
      return fauxAssistantMessage(fauxToolCall("delegate_task", { jobs }), {
        stopReason: "toolUse",
      });
    },
    (ctx) => {
      contexts.push(JSON.stringify(ctx));
      return fauxAssistantMessage("需求结论");
    },
    (ctx) => {
      contexts.push(JSON.stringify(ctx));
      return fauxAssistantMessage("体验结论");
    },
    (ctx) => {
      contexts.push(JSON.stringify(ctx));
      return fauxAssistantMessage("最终方案");
    },
  ]);
  const run = await t.start({
    input: "@【🦉 发布准备】 评估提案",
    approvalMode: "auto",
    skillIds: methods.map((s) => s.id),
    context: { excludeAccountMemory: true },
  });
  const done = await t.finishedRun(run);
  expect(done.status).toBe("succeeded");
  expect(contexts).toHaveLength(4);
  expect(contexts[0]).toContain("组织分工并汇总");
  expect(contexts[1]).toContain("PrivateMethod-outline");
  expect(contexts[1]).not.toContain("PrivateMethod-review");
  expect(contexts[2]).toContain("PrivateMethod-review");
  expect(contexts[2]).not.toContain("PrivateMethod-outline");
  expect(contexts[2]).toContain("需求结论");
  expect(contexts[3]).toContain("体验结论");
}, 30000);

it("routes reference design guidance to Pi without storing it as user content", async () => {
  const t = await accounts();
  let seen = "";
  t.faux.setResponses([
    ({ messages }) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("先确认方向");
    },
  ]);
  const run = await t.start({ input: "参考 https://example.org 做一份交互网页", skillId: "html" });
  await t.finishedRun(run);
  expect(seen).toContain("先用 web_read");
  expect(JSON.stringify(await t.store.listMessages(t.session))).not.toContain("设计流程提示");
}, 30000);

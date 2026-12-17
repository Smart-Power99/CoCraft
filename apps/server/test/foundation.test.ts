import { eq } from "drizzle-orm";
import { accounts as accountsTable, officeFiles } from "../src/db/schema.ts";
import { consolidate } from "../src/project-memory.ts";
import { approvalFor } from "../src/approval-policy.ts";
import { pageText, searchResults, webTools } from "../src/web-tools.ts";
import { parseSkill } from "../src/skill-library.ts";
import { accessForRun } from "../src/tool-access.ts";
import { it, expect, vi } from "vitest";
import { fauxToolCall, fauxAssistantMessage } from "@earendil-works/pi-ai";
import { provision } from "../src/auth.ts";
import { SessionFiles } from "../src/session-files.ts";
import { setup, expectContiguous } from "./helpers.ts";
import { runSandbox } from "../src/sandbox.ts";

async function accounts() {
  const t = await setup({ auth: true, office: true, mcp: true });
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
        JSON.stringify(messages.at(-1)).includes("读者A") ? "resumed" : "missing",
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
  const args = { task: "核对用词", material: "旅行计划" };
  t.faux.setResponses([
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
      return fauxAssistantMessage(fauxToolCall("delegate_task", args), { stopReason: "toolUse" });
    },
    ({ messages }) => {
      prompts.push(JSON.stringify(messages));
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
  expect(prompts[1]).not.toContain("偏好紫色插画");
  expect(prompts[1]).not.toContain("不应发给复核助手");
  expect(prompts[2]).toContain("独立意见");
  const other = (await t.post("/sessions", {})).json().id;
  for (const enabled of [true, false]) {
    if (!enabled) expect((await save(1, false)).statusCode).toBe(200);
    t.faux.setResponses([
      ({ messages }) => {
        prompts.push(JSON.stringify(messages));
        return fauxAssistantMessage("ok");
      },
    ]);
    const r = await t.post("/sessions/" + other + "/runs", { input: "hello", interactive: true });
    await t.finishedRun(r.json().id);
    expect(prompts.at(-1)?.includes("偏好紫色插画")).toBe(enabled);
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

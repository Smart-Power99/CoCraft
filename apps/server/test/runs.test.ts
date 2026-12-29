import { textOf } from "@cocraft/harness";
import type { Run, Session, SessionMessage } from "@cocraft/protocol";
import {
  fauxAssistantMessage,
  fauxText,
  fauxThinking,
  fauxToolCall,
  type TranscriptContext,
} from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { buildApp } from "../src/app.ts";
import { expectContiguous, parseSse, setup } from "./helpers.ts";

const LONG_TEXT = Array.from({ length: 200 }, (_, i) => `word${i}`).join(" ");

describe("run lifecycle", () => {
  it("runs an MCP tool call end to end and persists the transcript", async () => {
    const t = await setup({ mcp: true });
    const toolName = t.mcp.tools[0]!.name;
    expect(toolName).toBe("mcp__echo__echo");
    t.faux.setResponses([
      fauxAssistantMessage(fauxToolCall(toolName, { text: "hi" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("The tool said: echo: hi"),
    ]);

    const sessionId = await t.createSession();
    const response = await t.startRun(sessionId, { input: "Please echo hi" });
    expect(response.statusCode).toBe(202);
    const created = response.json() as Run;
    expect(created).toMatchObject({ status: "running", model: "faux/alpha", sessionId });

    const run = await t.finishedRun(created.id);
    expect(run).toMatchObject({ status: "succeeded", error: null });
    expect(run.finishedAt).not.toBeNull();

    const events = await t.store.listEvents(run.id, 0);
    expect(expectContiguous(events)).toBe(true);
    expect(events[0]).toMatchObject({ type: "run.started", data: { model: "faux/alpha" } });
    expect(
      events.filter((event) => event.type.startsWith("step.")).map((event) => event.type),
    ).toEqual(["step.started", "step.completed", "step.started", "step.completed"]);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "succeeded" } });
    expect(events.find((e) => e.type === "tool.started")).toMatchObject({
      data: { toolName, arguments: { text: "hi" } },
    });
    expect(events.find((e) => e.type === "tool.completed")).toMatchObject({
      data: { toolName, text: "echo: hi", isError: false },
    });
    const deltas = events.filter((e) => e.type === "message.delta");
    expect(deltas.map((e) => (e.data as { text: string }).text).join("")).toBe(
      "The tool said: echo: hi",
    );

    const messages = await t.app.inject({ method: "GET", url: `/sessions/${sessionId}/messages` });
    const list = (messages.json() as { messages: SessionMessage[] }).messages;
    expect(list.map((m) => m.role)).toEqual(["user", "assistant", "toolResult", "assistant"]);
    expect(list[2]).toMatchObject({ role: "toolResult", toolName, text: "echo: hi" });
    expect(list[3]).toMatchObject({ role: "assistant", text: "The tool said: echo: hi" });
    expect(t.errors).toEqual([]);
  }, 20000);

  it("lists built-in skills and applies the selected skill to one run", async () => {
    const t = await setup();
    const catalog = await t.app.inject({ method: "GET", url: "/skills" });
    expect(catalog.json().skills).toHaveLength(7);
    expect(catalog.body).not.toContain("instructions");
    const id = await t.createSession();
    expect(
      (
        await t.app.inject({
          method: "POST",
          url: "/sessions/" + id + "/runs",
          payload: { input: "draft", skillId: "unknown" },
        })
      ).statusCode,
    ).toBe(400);
    const prompts: string[] = [];
    const collect = ({ messages }: TranscriptContext) => {
      const prompt = messages.find((message) => message.role === "system");
      prompts.push(textOf(prompt?.content));
      return fauxAssistantMessage("done");
    };
    t.faux.setResponses([collect, collect]);
    for (const input of [{ input: "first", skillId: "word" as const }, { input: "second" }]) {
      const response = await t.startRun(id, input);
      expect(response.statusCode).toBe(202);
      expect((await t.finishedRun((response.json() as Run).id)).status).toBe("succeeded");
    }
    expect(prompts).toEqual([
      expect.stringContaining("本轮已选择的技能：Word 文档"),
      "You are a test assistant.",
    ]);
    const transcript = await t.app.inject({ url: "/sessions/" + id + "/messages" });
    const users = (transcript.json().messages as SessionMessage[]).filter(
      (message) => message.role === "user",
    );
    expect(users[0]).toMatchObject({ text: "first", skillId: "word" });
    expect(users[1]).toMatchObject({ text: "second" });
    expect(users[1]).not.toHaveProperty("skillId");
  });

  it("keeps ordered skill references, permits automatic built-ins and rejects unknown references", async () => {
    const t = await setup({ office: true });
    const id = await t.createSession();
    const skillIds = ["excel", "word"];
    expect(
      (await t.startRun(id, { input: "draft", skillIds: ["excel", "excel"] })).statusCode,
    ).toBe(400);
    expect(
      (await t.startRun(id, { input: "draft", skillIds: [...skillIds, "unknown"] })).statusCode,
    ).toBe(400);
    let prompt = "";
    t.faux.setResponses([
      ({ messages }: TranscriptContext) => {
        prompt = textOf(messages.find((message) => message.role === "system")?.content);
        return fauxAssistantMessage(
          fauxToolCall("text_create", { filename: "notes.md", content: "摘要" }),
          { stopReason: "toolUse" },
        );
      },
      fauxAssistantMessage("done"),
    ]);
    const response = await t.startRun(id, {
      input: "整理工作簿与文档，另存 Markdown 摘要",
      skillIds,
    });
    expect(response.statusCode).toBe(202);
    expect((await t.finishedRun(response.json().id)).status).toBe("succeeded");
    const log = await t.store.listEvents(response.json().id, 0);
    const preparing = log.findIndex((e) => e.type === "tool.preparing");
    expect(preparing).toBeGreaterThan(-1);
    expect(preparing).toBeLessThan(log.findIndex((e) => e.type === "tool.started"));
    expect(log[preparing]!.data).toEqual({ toolName: "text_create", characters: 0 });
    expect(prompt).toContain("本轮已选择的技能：Excel 表格、Word 文档");
    expect(prompt).toContain("文本与 Markdown");
    const transcript = (await t.app.inject({ url: "/sessions/" + id + "/messages" })).json()
      .messages;
    expect(transcript[0]).toMatchObject({ skillIds });
    expect(transcript[2]).toMatchObject({
      role: "toolResult",
      toolName: "text_create",
      isError: false,
    });
  });

  it("persists both parallel tool completions with unique sequence numbers", async () => {
    const t = await setup({ mcp: true });
    const toolName = t.mcp.tools[0]!.name;
    t.faux.setResponses([
      fauxAssistantMessage(
        [fauxToolCall(toolName, { text: "first" }), fauxToolCall(toolName, { text: "second" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage("both done"),
    ]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "run both" })).json() as Run;
    expect((await t.finishedRun(run.id)).status).toBe("succeeded");
    const events = await t.store.listEvents(run.id, 0);
    expect(expectContiguous(events)).toBe(true);
    expect(
      events
        .filter((event) => event.type === "tool.completed")
        .map((event) => event.data.text)
        .sort(),
    ).toEqual(["echo: first", "echo: second"]);
    expect(events.at(-1)).toMatchObject({ type: "run.completed" });
  });

  it("keeps MCP errors local when the model finishes its reply", async () => {
    const t = await setup({ mcp: true });
    t.faux.setResponses([
      fauxAssistantMessage(fauxToolCall(t.mcp.tools[0]!.name, { text: "fail" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage("the tool failed"),
    ]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "try a tool" })).json() as Run;
    expect(await t.finishedRun(run.id)).toMatchObject({
      status: "succeeded",
      error: null,
    });
    const events = await t.store.listEvents(run.id, 0);
    expect(events.find((event) => event.type === "tool.completed")?.data).toMatchObject({
      isError: true,
    });
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "succeeded" } });
  });

  it("does not mistake a progress note for a final reply when a tool fails", async () => {
    const t = await setup({ mcp: true });
    t.faux.setResponses([
      fauxAssistantMessage(
        [fauxText("先尝试读取。"), fauxToolCall(t.mcp.tools[0]!.name, { text: "fail" })],
        { stopReason: "toolUse" },
      ),
      fauxAssistantMessage([fauxThinking("暂无结果")]),
    ]);
    const id = await t.createSession();
    const run = (await t.startRun(id, { input: "检查" })).json() as Run;
    expect((await t.finishedRun(run.id)).status).toBe("failed");
  });

  it("does not report a database write rejection as a provider failure", async () => {
    const t = await setup();
    const appendEvent = t.store.appendEvent.bind(t.store);
    vi.spyOn(t.store, "appendEvent").mockImplementation(async (event) => {
      if (event.type === "message.completed") throw new Error("private database detail");
      await appendEvent(event);
    });
    t.faux.setResponses([fauxAssistantMessage("hello")]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "hi" })).json() as Run;
    expect(await t.finishedRun(run.id)).toMatchObject({
      status: "failed",
      error: { code: "internal_error", message: "Run failed unexpectedly" },
    });
    const events = await t.store.listEvents(run.id, 0);
    expect(expectContiguous(events)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "failed" } });
    expect(JSON.stringify(events)).not.toContain("private database detail");
    expect(t.errors).toHaveLength(1);
  });

  it("completes once when PostgreSQL commits but acknowledgement is lost", async () => {
    const t = await setup();
    const complete = t.store.completeRun.bind(t.store);
    const finish = vi.spyOn(t.store, "completeRun").mockImplementationOnce(async (input) => {
      await complete(input);
      throw new Error("connection lost after COMMIT");
    });
    t.faux.setResponses([fauxAssistantMessage("done")]);
    const session = await t.createSession();
    const run = (await t.startRun(session, { input: "hello" })).json() as Run;
    const replay = await t.app.inject({ url: `/runs/${run.id}/events` });
    expect(await t.finishedRun(run.id)).toMatchObject({ status: "succeeded" });
    expect(finish).toHaveBeenCalledTimes(2);
    const events = parseSse(replay.body);
    expect(expectContiguous(events)).toBe(true);
    expect(events.filter((event) => event.type === "run.completed")).toHaveLength(1);
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("allocates the terminal sequence after an event that committed without acknowledgement", async () => {
    const t = await setup();
    const append = t.store.appendEvent.bind(t.store);
    vi.spyOn(t.store, "appendEvent").mockImplementation(async (event) => {
      await append(event);
      if (event.seq === 2) throw new Error("connection lost after event insert");
    });
    t.faux.setResponses([fauxAssistantMessage("done")]);
    const run = (await t.startRun(await t.createSession(), { input: "hello" })).json() as Run;
    expect(await t.finishedRun(run.id)).toMatchObject({
      status: "failed",
      error: { code: "internal_error" },
    });
    const replay = await t.app.inject({ url: `/runs/${run.id}/events?after=1` });
    const events = parseSse(replay.body);
    expect(events.map((event) => event.seq)).toEqual([2, 3]);
    expect(events.at(-1)?.type).toBe("run.completed");
  });

  it("closes the stream and reconciles an unsaved terminal state on the next admission", async () => {
    const t = await setup();
    const complete = t.store.completeRun.bind(t.store);
    const finish = vi
      .spyOn(t.store, "completeRun")
      .mockRejectedValue(new Error("storage unavailable"));
    t.faux.setResponses([
      fauxAssistantMessage("first answer"),
      fauxAssistantMessage("next answer"),
    ]);
    const session = await t.createSession();
    const run = (await t.startRun(session, { input: "first" })).json() as Run;
    const stalled = await t.app.inject({ url: `/runs/${run.id}/events` });
    expect(parseSse(stalled.body).some((event) => event.type === "run.completed")).toBe(false);
    expect(await t.finishedRun(run.id)).toMatchObject({ status: "running" });
    expect(finish).toHaveBeenCalledTimes(3);
    expect((await t.startRun(session, { input: "while offline" })).statusCode).toBe(503);

    finish.mockImplementation(complete);
    const next = await t.startRun(session, { input: "back online" });
    expect(next.statusCode).toBe(202);
    expect(await t.finishedRun(next.json().id)).toMatchObject({ status: "succeeded" });
    expect(await t.store.getRun(run.id)).toMatchObject({ status: "succeeded" });
    expect(
      (await t.store.listEvents(run.id, 0)).filter((event) => event.type === "run.completed"),
    ).toHaveLength(1);
  });

  it("waits for admissions already writing to PostgreSQL when shutdown begins", async () => {
    const t = await setup();
    const create = t.store.createRun.bind(t.store);
    const started = Promise.withResolvers<void>();
    const resume = Promise.withResolvers<void>();
    vi.spyOn(t.store, "createRun").mockImplementationOnce(async (input) => {
      started.resolve();
      await resume.promise;
      return create(input);
    });
    const session = await t.createSession();
    const pending = t.startRun(session, { input: "admitted" });
    await started.promise;

    const shutdown = t.runs.shutdown();
    expect((await t.startRun(session, { input: "too late" })).statusCode).toBe(503);
    resume.resolve();
    const run = (await pending).json() as Run;
    await shutdown;
    expect(await t.store.getRun(run.id)).toMatchObject({
      status: "failed",
      error: { code: "interrupted" },
    });
    expect(await t.store.listMessages(session)).toEqual([]);
  });

  it("continues a session with its history and switches models by name only", async () => {
    const t = await setup();
    let seenRoles: string[] = [];
    t.faux.setResponses([
      fauxAssistantMessage("first answer"),
      (context) => {
        seenRoles = context.messages.map((m) => m.role);
        return fauxAssistantMessage("second answer");
      },
    ]);
    const sessionId = await t.createSession();
    const first = (await t.startRun(sessionId, { input: "one" })).json() as Run;
    await t.finishedRun(first.id);

    const second = (
      await t.startRun(sessionId, { input: "two", model: "faux/beta" })
    ).json() as Run;
    expect(second.model).toBe("faux/beta");
    expect((await t.finishedRun(second.id)).status).toBe("succeeded");
    expect(seenRoles.filter((role) => role !== "system")).toEqual(["user", "assistant", "user"]);

    const stored = await t.store.listMessages(sessionId);
    const last = stored.at(-1)!.message;
    expect(last).toMatchObject({ role: "assistant", provider: "faux", model: "beta" });
  });

  it("cancels a running run", async () => {
    const t = await setup({ tokensPerSecond: 20 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT)]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "talk a lot" })).json() as Run;

    const cancel = await t.app.inject({ method: "POST", url: `/runs/${run.id}/cancel` });
    expect(cancel.statusCode).toBe(202);
    expect(await t.finishedRun(run.id)).toMatchObject({ status: "cancelled", error: null });
    const events = await t.store.listEvents(run.id, 0);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "cancelled" } });

    const again = await t.app.inject({ method: "POST", url: `/runs/${run.id}/cancel` });
    expect(again.statusCode).toBe(409);
    expect(again.json()).toMatchObject({ error: { code: "run_not_active" } });
  });

  it("cancels mid-stream and keeps the partial answer", async () => {
    const t = await setup({ tokensPerSecond: 50 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT)]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "talk a lot" })).json() as Run;
    const firstDelta = new Promise<void>((resolve) => {
      const off = t.runs.subscribe(run.id, (event) => {
        if (event.type === "message.delta") {
          off();
          resolve();
        }
      });
    });
    await firstDelta;
    t.runs.cancel(run.id);
    expect((await t.finishedRun(run.id)).status).toBe("cancelled");
    const stored = await t.store.listMessages(sessionId);
    expect(stored.map((m) => m.message.role)).toEqual(["user", "assistant"]);
    expect(stored[1]!.message).toMatchObject({ stopReason: "aborted" });
  });

  it("fails visibly when the model errors", async () => {
    const t = await setup();
    // No scripted response: the faux provider answers with an error message.
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "hello" })).json() as Run;
    const finished = await t.finishedRun(run.id);
    expect(finished.status).toBe("failed");
    expect(finished.error).toMatchObject({ code: "model_error" });
    expect(finished.error!.message).toContain("No more faux responses");
  });

  it("allows one running run per session", async () => {
    const t = await setup({ tokensPerSecond: 20 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT)]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "first" })).json() as Run;
    const second = await t.startRun(sessionId, { input: "second" });
    expect(second.statusCode).toBe(409);
    expect(second.json()).toMatchObject({ error: { code: "session_busy" } });
    t.runs.cancel(run.id);
    await t.finishedRun(run.id);
  });

  it("rejects unknown models, unknown sessions and malformed ids", async () => {
    const t = await setup();
    const sessionId = await t.createSession();
    const unknownModel = await t.startRun(sessionId, { input: "x", model: "faux/gamma" });
    expect(unknownModel.statusCode).toBe(400);
    expect(unknownModel.json()).toMatchObject({ error: { code: "unknown_model" } });

    const missing = await t.startRun("00000000-0000-4000-8000-000000000000", { input: "x" });
    expect(missing.statusCode).toBe(404);
    expect(missing.json()).toMatchObject({ error: { code: "session_not_found" } });

    const malformed = await t.app.inject({ method: "GET", url: "/runs/not-a-uuid" });
    expect(malformed.statusCode).toBe(400);
    expect(malformed.json()).toMatchObject({ error: { code: "invalid_request" } });

    const empty = await t.startRun(sessionId, { input: "" });
    expect(empty.statusCode).toBe(400);
  });

  it("marks runs left running by a previous process as interrupted", async () => {
    const t = await setup();
    const sessionId = await t.createSession();
    const orphan = await t.store.createRun({ sessionId, model: "faux/alpha" });
    await t.store.appendEvent({
      runId: orphan.id,
      seq: 1,
      type: "run.started",
      data: { model: "faux/alpha" },
      createdAt: new Date().toISOString(),
    });

    expect(await t.runs.recoverInterruptedRuns()).toEqual([orphan.id]);
    expect(await t.store.getRun(orphan.id)).toMatchObject({
      status: "failed",
      error: { code: "interrupted" },
    });
    const events = await t.store.listEvents(orphan.id, 0);
    expect(events.map((e) => e.seq)).toEqual([1, 2]);
    expect(events[1]).toMatchObject({ type: "run.completed", data: { status: "failed" } });
  });

  it("fails active runs as interrupted on shutdown", async () => {
    const t = await setup({ tokensPerSecond: 20 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT)]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "talk" })).json() as Run;
    await t.runs.shutdown();
    expect(await t.store.getRun(run.id)).toMatchObject({
      status: "failed",
      error: { code: "interrupted" },
    });
  });
});

describe("run event stream", () => {
  it("replays committed events after a sequence number", async () => {
    const t = await setup();
    t.faux.setResponses([fauxAssistantMessage("hello there")]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "hi" })).json() as Run;
    await t.finishedRun(run.id);
    const all = await t.store.listEvents(run.id, 0);

    const replay = await t.app.inject({ method: "GET", url: `/runs/${run.id}/events?after=2` });
    expect(replay.headers["content-type"]).toContain("text/event-stream");
    const events = parseSse(replay.payload);
    expect(events).toEqual(all.slice(2));

    const resumed = await t.app.inject({
      method: "GET",
      url: `/runs/${run.id}/events`,
      headers: { "last-event-id": String(all.length - 1) },
    });
    expect(parseSse(resumed.payload)).toEqual(all.slice(-1));
  });

  it("streams live events in order until the run completes", async () => {
    const t = await setup({ tokensPerSecond: 200 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT.slice(0, 300))]);
    const sessionId = await t.createSession();
    const address = await t.app.listen({ host: "127.0.0.1", port: 0 });
    const run = (await t.startRun(sessionId, { input: "hi" })).json() as Run;

    const response = await fetch(`${address}/runs/${run.id}/events`);
    const events = parseSse(await response.text());
    expect(expectContiguous(events)).toBe(true);
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "succeeded" } });
    expect(events.filter((e) => e.type === "message.delta").length).toBeGreaterThan(1);
    expect(events).toEqual(await t.store.listEvents(run.id, 0));
  });

  it("returns 404 for unknown runs", async () => {
    const t = await setup();
    const response = await t.app.inject({
      method: "GET",
      url: "/runs/00000000-0000-4000-8000-000000000000/events",
    });
    expect(response.statusCode).toBe(404);
  });
});

describe("conversations", () => {
  it("streams reasoning before the answer and keeps it in the transcript", async () => {
    const t = await setup();
    t.faux.setResponses([fauxAssistantMessage([fauxThinking("先拆解问题"), fauxText("这是回答")])]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "问一个问题" })).json() as Run;
    expect((await t.finishedRun(run.id)).status).toBe("succeeded");

    const events = await t.store.listEvents(run.id, 0);
    const types = events.map((event) => event.type);
    expect(types.indexOf("thinking.delta")).toBeGreaterThan(0);
    expect(types.indexOf("thinking.delta")).toBeLessThan(types.indexOf("message.delta"));
    const thinking = events.filter((event) => event.type === "thinking.delta");
    expect(thinking.map((event) => (event.data as { text: string }).text).join("")).toBe(
      "先拆解问题",
    );

    const messages = await t.app.inject({ url: `/sessions/${sessionId}/messages` });
    expect((messages.json() as { messages: SessionMessage[] }).messages[1]).toMatchObject({
      role: "assistant",
      text: "这是回答",
      thinking: "先拆解问题",
    });
  });

  it("names a session after the first answer but keeps a rename during generation", async () => {
    const t = await setup();
    const summary = fauxAssistantMessage("## 南京三日游路线与预约攻略\n\n正文");
    const first = await t.createSession();
    const other = await t.createSession();
    t.faux.setResponses([
      summary,
      async () => {
        await t.app.inject({
          method: "PATCH",
          url: "/sessions/" + other,
          payload: { title: "我自己的名称" },
        });
        return summary;
      },
    ]);
    for (const id of [first, other]) {
      const run = (await t.startRun(id, { input: "请帮我规划一下南京三天怎么玩" })).json() as Run;
      await t.finishedRun(run.id);
      expect(((await t.app.inject({ url: "/sessions/" + id })).json() as Session).title).toBe(
        id === first ? "南京三日游路线与预约攻略" : "我自己的名称",
      );
    }
  });
  it("titles, lists, renames and deletes sessions", async () => {
    const t = await setup();
    t.faux.setResponses([fauxAssistantMessage("一"), fauxAssistantMessage("二")]);
    const older = await t.createSession();
    const newer = await t.createSession();
    const run = (await t.startRun(older, { input: "  帮我写一首\n关于秋天的诗" })).json() as Run;
    await t.finishedRun(run.id);

    const listed = (await t.app.inject({ url: "/sessions" })).json() as { sessions: Session[] };
    expect(listed.sessions.map((session) => session.id)).toEqual([older, newer]);
    expect(listed.sessions[0]).toMatchObject({ title: "秋天的诗" });
    expect(listed.sessions[1]).toMatchObject({ title: null });
    expect(Date.parse(listed.sessions[0]!.updatedAt)).toBeGreaterThanOrEqual(
      Date.parse(listed.sessions[0]!.createdAt),
    );

    const renamed = await t.app.inject({
      method: "PATCH",
      url: `/sessions/${older}`,
      payload: { title: "秋天的诗" },
    });
    expect(renamed.json()).toMatchObject({ id: older, title: "秋天的诗" });
    const second = (await t.startRun(older, { input: "再来一首" })).json() as Run;
    await t.finishedRun(second.id);
    expect(((await t.app.inject({ url: `/sessions/${older}` })).json() as Session).title).toBe(
      "秋天的诗",
    );

    expect((await t.app.inject({ method: "DELETE", url: `/sessions/${older}` })).statusCode).toBe(
      204,
    );
    expect((await t.app.inject({ url: `/sessions/${older}` })).statusCode).toBe(404);
    expect((await t.app.inject({ url: `/runs/${run.id}` })).statusCode).toBe(404);
    expect((await t.app.inject({ method: "DELETE", url: `/sessions/${older}` })).statusCode).toBe(
      404,
    );
  });

  it("refuses to delete a session while it is running", async () => {
    const t = await setup({ tokensPerSecond: 5 });
    t.faux.setResponses([fauxAssistantMessage(LONG_TEXT)]);
    const sessionId = await t.createSession();
    const run = (await t.startRun(sessionId, { input: "long" })).json() as Run;
    const response = await t.app.inject({ method: "DELETE", url: `/sessions/${sessionId}` });
    expect(response.statusCode).toBe(409);
    t.runs.cancel(run.id);
    await t.finishedRun(run.id);
  });
});

describe("api surface", () => {
  it("publishes an OpenAPI document generated from the route schemas", async () => {
    const t = await setup();
    const doc = (await t.app.inject({ method: "GET", url: "/openapi.json" })).json() as {
      paths: Record<string, unknown>;
    };
    expect(Object.keys(doc.paths)).toEqual(
      expect.arrayContaining(["/sessions", "/sessions/{sessionId}/runs", "/runs/{runId}/events"]),
    );
  });

  it("lists the tools discovered from MCP servers", async () => {
    const t = await setup({ mcp: true });
    const app = await buildApp({
      auth: "test-only",
      store: t.store,
      runs: t.runs,
      gateway: () => {
        throw new Error("unused");
      },
      tools: t.mcp.tools,
    });
    const response = await app.inject({ url: "/tools" });
    expect(response.json()).toMatchObject({
      tools: [{ name: "mcp__echo__echo", server: "echo" }],
    });
    await app.close();
  });

  it("lists enabled models", async () => {
    const t = await setup();
    const response = await t.app.inject({ method: "GET", url: "/models" });
    expect(response.json()).toMatchObject({
      default: "faux/alpha",
      models: ["faux/alpha", "faux/beta"],
      profiles: [{ key: "faux/alpha", thinkingLevels: ["off"] }, { key: "faux/beta" }],
    });
  });
});

it("offers enabled builtins without a skill ID and keeps browser memory out of storage", async () => {
  const t = await setup({ office: true });
  const id = await t.createSession();
  const seen: string[] = [];
  const answer = ({ messages }: TranscriptContext) => {
    seen.push(JSON.stringify(messages));
    return fauxAssistantMessage("ok");
  };
  t.faux.setResponses([answer, answer]);
  const first = await t.startRun(id, {
    input: "first-message",
    context: { memory: "private-preference" },
  });
  expect((await t.finishedRun(first.json().id)).status).toBe("succeeded");
  expect(seen[0]).toContain("private-preference");
  expect(seen[0]).toContain("独立 HTML");
  await t.extensions.toggle("skill-html", false);
  const next = await t.startRun(id, { input: "second-message", context: { historyTurns: 0 } });
  expect((await t.finishedRun(next.json().id)).status).toBe("succeeded");
  expect(seen[1]).not.toContain("独立 HTML");
  expect(seen[1]).not.toContain("first-message");
  expect(seen[1]).not.toContain("private-preference");
  expect(JSON.stringify(await t.store.listMessages(id))).not.toContain("private-preference");
  expect(JSON.stringify(await t.store.listEvents(first.json().id, 0))).not.toContain(
    "private-preference",
  );
  const events = await t.store.listEvents(next.json().id, 0);
  expect(events).toContainEqual(
    expect.objectContaining({
      type: "context.updated",
      data: expect.objectContaining({ omittedTurns: 1 }),
    }),
  );
  expect(expectContiguous(events)).toBe(true);
  expect(
    (await t.startRun(id, { input: "test", context: { thresholdPercent: 1 } })).statusCode,
  ).toBe(400);
});

it("limits planning to read-only tools and scopes a goal to the supplied requests", async () => {
  const t = await setup({ office: true, mcp: true });
  const id = await t.createSession();
  const prompts: string[] = [];
  const answer = ({ messages }: TranscriptContext) => {
    prompts.push(JSON.stringify(messages.find((m) => m.role === "system")));
    return fauxAssistantMessage("ok");
  };
  t.faux.setResponses([answer, answer, answer]);
  for (const options of [{ goal: "整理资料", planMode: true }, { goal: "整理资料" }, {}]) {
    const run = await t.startRun(id, { input: "continue", ...options });
    expect((await t.finishedRun(run.json().id)).status).toBe("succeeded");
  }
  expect(prompts[0]).toContain("本轮只读");
  expect(prompts[0]).toContain("整理资料");
  expect(prompts[0]).toContain("read_attachment");
  expect(prompts[0]).not.toMatch(/text_create|word_create|mcp__echo|excel_update_cells/);
  expect(prompts[1]).toContain("整理资料");
  expect(prompts[1]).toContain("text_create");
  expect(prompts[2]).not.toContain("整理资料");
  expect((await t.startRun(id, { input: "test", goal: "x".repeat(601) })).statusCode).toBe(400);
});

it("binds approval to a completed plan in this session even without history", async () => {
  const t = await setup({ office: true });
  const id = await t.createSession();
  let seen = "";
  t.faux.setResponses([
    ({ messages }: TranscriptContext) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("intro<proposed_plan># unique-plan</proposed_plan>");
    },
    ({ messages }: TranscriptContext) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("ok");
    },
  ]);
  const plan = await t.startRun(id, { input: "prepare", planMode: true, skillId: "html" });
  const executePlanId = plan.json().id;
  expect((await t.finishedRun(executePlanId)).status).toBe("succeeded");
  expect(seen).toContain("本轮已选择的技能");
  expect(seen).toContain("本轮只读");
  expect((await t.store.listMessages(id))[0]?.message.planMode).toBe(true);
  expect(
    (await t.startRun(await t.createSession(), { input: "execute", executePlanId })).statusCode,
  ).toBe(503);
  const next = await t.startRun(id, {
    input: "execute",
    executePlanId,
    context: { historyTurns: 0 },
  });
  expect((await t.finishedRun(next.json().id)).status).toBe("succeeded");
  expect(seen).toContain("unique-plan");
  expect(seen).not.toContain("本轮只读");
});

it("waits for answers in a read-only run and rejects stale or incomplete submissions", async () => {
  const t = await setup();
  let seen = "";
  const ask = () =>
    fauxAssistantMessage(
      fauxToolCall("request_user_input", {
        questions: [
          { question: "受众是谁？", options: ["新手", "专家"] },
          { question: "什么风格？" },
        ],
      }),
      { stopReason: "toolUse" },
    );
  t.faux.setResponses([
    ask(),
    ({ messages }: TranscriptContext) => {
      seen = JSON.stringify(messages);
      return fauxAssistantMessage("已确认");
    },
    ask(),
  ]);
  const session = await t.createSession();
  const start = async () => {
    const run = (
      await t.startRun(session, {
        input: "plan",
        interactive: true,
        planMode: true,
        context: { historyTurns: 0 },
      })
    ).json() as Run;
    const toolCallId = await vi.waitFor(
      async () => {
        const event = (await t.store.listEvents(run.id, 0)).find(
          (event) => event.type === "tool.started",
        );
        if (!event) throw new Error("not waiting");
        return event.data.toolCallId;
      },
      { timeout: 3000 },
    );
    const submit = (answers: string[], id = toolCallId) =>
      t.app.inject({
        method: "POST",
        url: "/runs/" + run.id + "/answers",
        payload: { toolCallId: id, answers },
      });
    return { run, submit };
  };
  const { run, submit } = await start();
  const answers = ["新手", "轻快自然"];
  expect((await submit(["新手"])).statusCode).toBe(409);
  expect((await submit(answers, "wrong")).statusCode).toBe(409);
  expect((await submit(["   ", "test"])).statusCode).toBe(400);
  expect((await submit(answers)).statusCode).toBe(200);
  expect((await submit(answers)).statusCode).toBe(409);
  expect((await t.finishedRun(run.id)).status).toBe("succeeded");
  expect(seen).toContain("轻快自然");
  const next = await start();
  t.runs.cancel(next.run.id);
  expect((await t.finishedRun(next.run.id)).status).toBe("cancelled");
  expect((await next.submit(answers)).statusCode).toBe(409);
});
it("does not silently succeed with reasoning alone or truncated output", async () => {
  const t = await setup();
  const id = await t.createSession();
  t.faux.setResponses([
    fauxAssistantMessage([fauxThinking("分析")], { stopReason: "length" }),
    fauxAssistantMessage([fauxThinking("分析")]),
    fauxAssistantMessage("部分正文", { stopReason: "length" }),
  ]);
  for (const reason of ["输出额度", "未返回正文", "已截断"]) {
    const run = await t.startRun(id, { input: "test" });
    expect(await t.finishedRun(run.json().id)).toMatchObject({
      status: "failed",
      error: { code: "model_error", message: expect.stringContaining(reason) },
    });
  }
});

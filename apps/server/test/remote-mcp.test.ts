import { provision } from "../src/auth.ts";
import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";
import { connectMcpServers } from "@cocraft/harness";
import type { Run } from "@cocraft/protocol";
import { fauxAssistantMessage, fauxToolCall } from "@earendil-works/pi-ai";
import { describe, expect, it, vi } from "vitest";
import { expectContiguous, parseSse, setup } from "./helpers.ts";

const TOOL = "mcp__remote__echo";
const KEY = "fixture-only";
const PROTOCOL = "2025-11-25";
const HEADERS = { Authorization: `Bearer ${KEY}` };

describe("remote MCP over Streamable HTTP", () => {
  it("retires an expired session, rejects its outstanding calls, and shares the next connection", async () => {
    const remote = await openRemote();
    const reconnects: string[] = [];
    const mcp = await connectMcpServers(remote.config, {
      env: { FIXTURE_MCP_KEY: KEY },
      onDisconnect: (_server, reason) => reconnects.push(reason),
    });
    try {
      const tool = mcp.tools[0]!;
      const held = expect(tool.execute("held", { text: "hold" })).rejects.toThrow(
        /outcome is unknown/,
      );
      await remote.holding;
      remote.expire();
      await expect(tool.execute("expired", { text: "expired" })).rejects.toThrow(
        /outcome is unknown/,
      );
      await held;

      const results = await Promise.all([
        tool.execute("one", { text: "one" }),
        tool.execute("two", { text: "two" }),
      ]);
      expect(results.map((result) => result.content[0])).toEqual([
        { type: "text", text: "echo: one" },
        { type: "text", text: "echo: two" },
      ]);
      expect(remote.initializations).toBe(2);
      expect(remote.attempts.slice(0, 2)).toEqual(["hold", "expired"]);
      expect(remote.attempts.slice(2).sort()).toEqual(["one", "two"]);
      expect(reconnects).toEqual(["session_expired"]);

      remote.expire();
      await expect(tool.execute("expired-again", { text: "expired-again" })).rejects.toThrow();
      remote.changeToolSchema();
      await expect(tool.execute("unsafe-schema", { text: "never sent" })).rejects.toThrow(
        /changed or was removed/,
      );
      expect(remote.attempts).not.toContain("never sent");
    } finally {
      await mcp.close();
      await remote.close();
    }
  });

  it("resumes an SSE result by event ID, without repeating a tool POST", async () => {
    const remote = await openRemote();
    const mcp = await connectMcpServers(remote.config, { env: { FIXTURE_MCP_KEY: KEY } });
    try {
      const result = await mcp.tools[0]!.execute("resume", { text: "resume" });
      expect(result.content).toEqual([{ type: "text", text: "echo: resume" }]);
      expect(remote.resumed).toEqual(["resume-cursor"]);
      expect(remote.attempts).toEqual(["resume"]);
      expect(remote.initializations).toBe(1);
    } finally {
      await mcp.close();
      await remote.close();
    }
  });

  it("records an interrupted response as a tool error and keeps the healthy session", async () => {
    const remote = await openRemote();
    try {
      const t = await setup({ mcp: remote.literalConfig });
      t.faux.setResponses([
        fauxAssistantMessage(fauxToolCall(TOOL, { text: "drop" }), { stopReason: "toolUse" }),
        fauxAssistantMessage("the tool did not return"),
        fauxAssistantMessage(fauxToolCall(TOOL, { text: "next" }), { stopReason: "toolUse" }),
        fauxAssistantMessage("done"),
      ]);
      const session = await t.createSession();
      const run = (await t.startRun(session, { input: "use a tool" })).json() as Run;
      expect(await t.finishedRun(run.id)).toMatchObject({
        status: "succeeded",
        error: null,
      });
      const events = await t.store.listEvents(run.id, 0);
      expect(expectContiguous(events)).toBe(true);
      expect(events.find((event) => event.type === "tool.completed")?.data).toMatchObject({
        isError: true,
        text: expect.stringContaining("stream ended without a response"),
      });

      const next = (await t.startRun(session, { input: "try a new call" })).json() as Run;
      expect(await t.finishedRun(next.id)).toMatchObject({ status: "succeeded" });
      expect(remote.initializations).toBe(1);
      expect(remote.attempts).toEqual(["drop", "next"]);
    } finally {
      await remote.close();
    }
  });

  it("cancels a remote in-flight tool through the real Run and SSE endpoints", async () => {
    const remote = await openRemote();
    try {
      const t = await setup({ mcp: remote.literalConfig });
      const address = await t.app.listen({ host: "127.0.0.1", port: 0 });
      t.faux.setResponses([
        fauxAssistantMessage(fauxToolCall(TOOL, { text: "hold" }), { stopReason: "toolUse" }),
      ]);
      const run = (await t.startRun(await t.createSession(), { input: "hold" })).json() as Run;
      await remote.holding;
      const stream = await fetch(`${address}/runs/${run.id}/events`);
      const cancel = await fetch(`${address}/runs/${run.id}/cancel`, { method: "POST" });
      expect(cancel.status).toBe(202);
      const events = parseSse(await stream.text());
      expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "cancelled" } });
      expect(expectContiguous(events)).toBe(true);
      await remote.cancelled;
      expect(remote.attempts).toEqual(["hold"]);
    } finally {
      await remote.close();
    }
  });
});

interface RpcRequest {
  id?: number;
  method: string;
  params?: { arguments?: { text: string }; requestId?: number };
}

async function openRemote(toolName = "echo") {
  let generation = 0;
  let activeSession = "";
  let changedSchema = false;
  let resumeId: number | undefined;
  const attempts: string[] = [];
  const resumed: string[] = [];
  const held = new Map<number, ServerResponse>();
  const holding = Promise.withResolvers<void>();
  const cancelled = Promise.withResolvers<void>();

  const server = createServer(async (request, response) => {
    if (request.headers.authorization !== HEADERS.Authorization || request.url !== "/mcp") {
      response.writeHead(401).end();
      return;
    }
    if (request.method === "DELETE") {
      response.writeHead(204).end();
      return;
    }
    if (request.method === "GET") {
      const cursor = request.headers["last-event-id"];
      if (cursor === "resume-cursor" && resumeId !== undefined) {
        resumed.push(cursor);
        response.writeHead(200, { "content-type": "text/event-stream" });
        response.end(`data: ${JSON.stringify(rpcResult(resumeId, echo("resume")))}\n\n`);
      } else {
        response.writeHead(405).end();
      }
      return;
    }

    let text = "";
    for await (const chunk of request) text += String(chunk);
    const rpc = JSON.parse(text) as RpcRequest;
    if (rpc.method === "initialize") {
      activeSession = `fixture-${++generation}`;
      response.setHeader("mcp-session-id", activeSession);
      writeResult(response, rpc.id, {
        protocolVersion: PROTOCOL,
        capabilities: { tools: {} },
        serverInfo: { name: "remote-echo", version: "1" },
      });
      return;
    }
    const input = rpc.params?.arguments?.text;
    if (rpc.method === "tools/call" && input !== undefined) attempts.push(input);
    if (
      request.headers["mcp-session-id"] !== activeSession ||
      request.headers["mcp-protocol-version"] !== PROTOCOL
    ) {
      response.writeHead(404).end();
      return;
    }
    switch (rpc.method) {
      case "notifications/initialized":
        response.writeHead(202).end();
        return;
      case "tools/list":
        writeResult(response, rpc.id, {
          tools: [
            {
              name: toolName,
              inputSchema: {
                type: "object",
                properties: { text: { type: changedSchema ? "number" : "string" } },
              },
            },
          ],
        });
        return;
      case "notifications/cancelled": {
        const id = rpc.params?.requestId;
        if (id !== undefined && held.has(id)) {
          cancelled.resolve();
          held.get(id)?.end();
          held.delete(id);
        }
        response.writeHead(202).end();
        return;
      }
      case "tools/call":
        if (input === "hold" && rpc.id !== undefined) {
          held.set(rpc.id, response);
          response.writeHead(200, { "content-type": "text/event-stream" });
          response.flushHeaders();
          holding.resolve();
        } else if (input === "drop") {
          response
            .writeHead(200, { "content-type": "text/event-stream" })
            .end(": disconnected\n\n");
        } else if (input === "resume") {
          resumeId = rpc.id;
          response
            .writeHead(200, { "content-type": "text/event-stream" })
            .end("id: resume-cursor\nretry: 0\n\n");
        } else {
          writeResult(response, rpc.id, echo(input ?? ""));
        }
        return;
      default:
        response.writeHead(400).end();
    }
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("MCP fixture failed to listen");
  const url = `http://127.0.0.1:${address.port}/mcp`;
  return {
    config: { remote: { url, headers: { Authorization: "Bearer ${FIXTURE_MCP_KEY}" } } },
    literalConfig: { remote: { url, headers: HEADERS } },
    get initializations() {
      return generation;
    },
    attempts,
    resumed,
    holding: holding.promise,
    cancelled: cancelled.promise,
    expire: () => {
      activeSession = "expired";
    },
    changeToolSchema: () => {
      changedSchema = true;
    },
    close: async () => {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function echo(text: string) {
  return { content: [{ type: "text", text: `echo: ${text}` }] };
}

function rpcResult(id: number | undefined, result: object) {
  return { jsonrpc: "2.0", id, result };
}

function writeResult(response: ServerResponse, id: number | undefined, result: object): void {
  response.writeHead(200, { "content-type": "application/json" });
  response.end(JSON.stringify(rpcResult(id, result)));
}

it("connects from settings and calls the selected MCP through Pi without exposing tokens", async () => {
  const remote = await openRemote();
  try {
    const url = remote.config.remote.url;
    const t = await setup({ office: true, trusted: [url] });
    const payload = { id: "remote", url, token: KEY };
    const test = await t.app.inject({ method: "POST", url: "/mcp/test", payload });
    expect(test.statusCode, test.body).toBe(200);
    expect(t.extensions.tools()).toHaveLength(0);
    const saved = await t.app.inject({ method: "POST", url: "/mcp", payload });
    expect(saved.statusCode, saved.body).toBe(200);
    expect(saved.json().tools).toContain(TOOL);
    expect((await t.app.inject({ method: "GET", url: "/skills" })).json().skills).toContainEqual(
      expect.objectContaining({ id: "mcp-remote", toolNames: expect.arrayContaining([TOOL]) }),
    );
    const info = await t.app.inject({ url: "/tools" });
    expect(info.json().tools).toContainEqual(
      expect.objectContaining({ name: TOOL, autoCandidate: true }),
    );
    expect(info.body).not.toContain(KEY);
    expect(info.body).not.toContain(url);
    expect((await t.app.inject({ url: "/skills" })).json().skills).toContainEqual(
      expect.objectContaining({ id: "word", toolNames: expect.arrayContaining(["word_read"]) }),
    );
    await t.extensions.close();
    await t.extensions.load();
    const list = await t.app.inject({ url: "/mcp" });
    expect(list.body).not.toContain(KEY);
    expect(list.json().servers[0].connected).toBe(true);
    const id = await t.createSession();
    t.faux.setResponses([
      fauxAssistantMessage([fauxToolCall(TOOL, { text: "check" })], { stopReason: "toolUse" }),
      fauxAssistantMessage("done"),
    ]);
    const run = await t.startRun(id, { skillId: "mcp-remote", input: "check" });
    expect((await t.finishedRun(run.json().id)).status).toBe("succeeded");
    expect(remote.attempts).toContain("check");
    await t.extensions.toggle("mcp-remote", false);
    expect(t.extensions.tools()).toHaveLength(0);
    expect((await t.startRun(id, { skillId: "mcp-remote", input: "check" })).statusCode).toBe(400);
    await t.extensions.toggle("mcp-remote", true);
    expect(t.extensions.tools()).toHaveLength(1);
    await t.app.inject({ method: "DELETE", url: "/mcp/remote" });
    expect(t.extensions.tools()).toHaveLength(0);
  } finally {
    await remote.close();
  }
});

it("carries a selected rail lookup through a transfer request and restart without file writes", async () => {
  const remote = await openRemote("get_interline_tickets");
  try {
    const url = remote.config.remote.url;
    const t = await setup({ auth: true, office: true, trusted: [url] });
    await provision(t.db, "railtest", "fixture-only", true);
    const login = await t.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { username: "railtest", password: "fixture-only" },
    });
    const headers = { cookie: "cocraft=" + login.cookies[0]!.value };
    const post = (url: string, payload: object) =>
      t.app.inject({ method: "POST", url, payload, headers });
    const saved = await post("/mcp", { id: "remote", url, token: KEY });
    expect(saved.statusCode, saved.body).toBe(200);
    const id = (await post("/sessions", {})).json().id;
    const tool = "mcp__remote__get_interline_tickets";
    async function ask(input: string, extra: object = {}, session = id, lookup = false) {
      t.faux.setResponses([
        ...(lookup
          ? [fauxAssistantMessage(fauxToolCall(tool, { text: "check" }), { stopReason: "toolUse" })]
          : []),
        fauxAssistantMessage("done"),
      ]);
      const result = await post("/sessions/" + session + "/runs", {
        input,
        interactive: true,
        approvalMode: "full",
        ...extra,
      });
      expect(result.statusCode, result.body).toBe(202);
      const run = await t.finishedRun(result.json().id);
      expect(run.status).toBe("succeeded");
      const start = (await t.store.listEvents(run.id, 0)).find((e) => e.type === "run.started");
      return start?.data.scope?.tools ?? [];
    }
    await ask(
      "能帮助我查询上海到信阳的高铁有哪些嘛，过年回家提前参考",
      { skillId: "mcp-remote" },
      id,
      true,
    );
    for (const question of ["还有对比的中转方案嘛，我怕抢不到", "重新开始", "明天呢？"]) {
      const tools = await ask(question, {}, id, true);
      expect(tools).toContain(tool);
      for (const name of [
        "pdf_write",
        "write",
        "word_create",
        "excel_create",
        "image_gen",
        "bash",
        "delegate_task",
      ])
        expect(tools).not.toContain(name);
    }
    expect(remote.attempts).toHaveLength(4);
    expect(await ask("重新开始", { context: { historyTurns: 0 } })).not.toContain(tool);
    expect(
      (await t.app.inject({ url: "/sessions/" + id + "/files/", headers })).json().files,
    ).toHaveLength(0);
    const other = (await post("/sessions", {})).json().id;
    expect(await ask("还有中转方案嘛", {}, other)).not.toContain(tool);
    await t.extensions.toggle("mcp-remote", false);
    expect(await ask("重新开始")).not.toContain(tool);
    expect(await ask("把中转方案导出为 PDF")).toContain("pdf_write");
    expect(await ask("重新开始")).not.toContain(tool);
  } finally {
    await remote.close();
  }
}, 20000);

it("keeps modifying tools out of automatic discovery while exposing their names for explicit selection", async () => {
  const remote = await openRemote("delete_document");
  try {
    const url = remote.config.remote.url;
    const t = await setup({ office: true, trusted: [url] });
    expect(
      (
        await t.app.inject({
          method: "POST",
          url: "/mcp",
          payload: { id: "remote", url, token: KEY },
        })
      ).statusCode,
    ).toBe(200);
    const name = "mcp__remote__delete_document";
    expect((await t.app.inject({ url: "/tools" })).json().tools).toContainEqual(
      expect.objectContaining({ name, autoCandidate: false }),
    );
    expect((await t.app.inject({ url: "/skills" })).json().skills).toContainEqual(
      expect.objectContaining({ id: "mcp-remote", toolNames: [name] }),
    );
    expect(remote.attempts).toEqual([]);
  } finally {
    await remote.close();
  }
}, 20000);
it("discovers a read service, invokes on demand and forgets it on topic change", async () => {
  const remote = await openRemote("get_forecast");
  try {
    const url = remote.config.remote.url;
    const t = await setup({ auth: true, office: true, trusted: [url] });
    await provision(t.db, "forecast", "fixture-only", true);
    const login = await t.app.inject({
      method: "POST",
      url: "/auth/login",
      payload: { username: "forecast", password: "fixture-only" },
    });
    const headers = { cookie: "cocraft=" + login.cookies[0]!.value };
    const post = (url: string, payload: object) =>
      t.app.inject({ method: "POST", url, payload, headers });
    expect((await post("/mcp", { id: "weather", url, token: KEY })).statusCode).toBe(200);
    const session = (await post("/sessions", {})).json().id;
    const tool = "mcp__weather__get_forecast";
    const send = async (input: string, extra: object = {}) => {
      const res = await post("/sessions/" + session + "/runs", {
        input,
        interactive: true,
        approvalMode: "auto",
        ...extra,
      });
      expect(res.statusCode, res.body).toBe(202);
      if ("advanceGoal" in extra && extra.advanceGoal) {
        const id = res.json().id;
        const approval = await vi.waitFor(
          async () => {
            const event = (await t.store.listEvents(id, 0)).find(
              (e) => e.type === "approval.requested",
            );
            if (!event) throw new Error("等待查询审批");
            return event.data;
          },
          { timeout: 4000 },
        );
        expect(approval.toolName).toBe(tool);
        expect(remote.attempts).not.toContain("planned");
        expect(
          (
            await post("/runs/" + id + "/approvals", {
              approvalId: approval.approvalId,
              decision: "allow",
            })
          ).statusCode,
        ).toBe(200);
      }
      const run = await t.finishedRun(res.json().id);
      expect(run.status).toBe("succeeded");
      const events = await t.store.listEvents(run.id, 0);
      return events.find((e) => e.type === "run.started")?.data.scope?.tools ?? [];
    };
    const seen: string[] = [];
    t.faux.setResponses([
      ({ messages }) => {
        seen.push(JSON.stringify(messages));
        return fauxAssistantMessage(fauxToolCall("load_skill", { id: "mcp-weather" }), {
          stopReason: "toolUse",
        });
      },
      ({ messages }) => {
        seen.push(JSON.stringify(messages));
        return fauxAssistantMessage(fauxToolCall(tool, { text: "today" }), {
          stopReason: "toolUse",
        });
      },
      fauxAssistantMessage("done"),
    ]);
    const initial = await send("查一下杭州天气");
    expect(initial).toContain("load_skill");
    expect(initial).not.toContain(tool);
    expect(initial).not.toContain("pdf_write");
    expect(seen[0]).toContain("mcp-weather");
    expect(seen[0]).not.toContain(KEY);
    expect(seen[1]).toContain(tool);
    expect(remote.attempts).toEqual(["today"]);
    t.faux.setResponses([
      fauxAssistantMessage(fauxToolCall(tool, { text: "tomorrow" }), { stopReason: "toolUse" }),
      fauxAssistantMessage("ok"),
    ]);
    expect(await send("那明天呢？")).toContain(tool);
    expect(remote.attempts).toEqual(["today", "tomorrow"]);
    t.faux.setResponses([
      fauxAssistantMessage("ok"),
      fauxAssistantMessage("ok"),
      fauxAssistantMessage("ok"),
    ]);
    expect(await send("另外，帮我写一篇短文")).not.toContain(tool);
    expect(await send("帮我查天气，不要联网")).not.toContain("web_search");
    expect(await send("查天气", { skillId: "mcp-weather" })).not.toContain("load_skill");
    const goal = "核实活动当天天气";
    const plan = (status: string) =>
      fauxAssistantMessage(
        fauxToolCall("update_tasks", { goal, tasks: [{ title: "查天气", status }] }),
        { stopReason: "toolUse" },
      );
    t.faux.setResponses([
      plan("active"),
      fauxAssistantMessage(fauxToolCall("load_skill", { id: "mcp-weather" }), {
        stopReason: "toolUse",
      }),
      fauxAssistantMessage(fauxToolCall(tool, { text: "planned" }), { stopReason: "toolUse" }),
      plan("done"),
      fauxAssistantMessage("已经核对"),
    ]);
    expect(await send("继续推进", { goal, advanceGoal: true })).toContain("load_skill");
    expect(remote.attempts).toEqual(["today", "tomorrow", "planned"]);
    t.faux.setResponses([
      ({ messages }) => {
        seen.push(JSON.stringify(messages));
        return fauxAssistantMessage(fauxToolCall("load_skill", { id: "mcp-weather" }), {
          stopReason: "toolUse",
        });
      },
      async () => {
        await t.extensions.toggle("mcp-weather", false);
        return fauxAssistantMessage(fauxToolCall(tool, { text: "revoked" }), {
          stopReason: "toolUse",
        });
      },
      fauxAssistantMessage("服务已停用"),
    ]);
    const fresh = await send("换个话题，查一下上海天气，不用生成 PDF");
    expect(fresh).not.toContain("pdf_write");
    expect(seen.at(-1)).not.toContain("杭州天气");
    t.faux.setResponses([
      ({ messages }) => {
        seen.push(JSON.stringify(messages));
        return fauxAssistantMessage("好的");
      },
    ]);
    await send("把刚才的内容整理一下");
    expect(seen.at(-1)).toContain("上海天气");
    expect(seen.at(-1)).not.toContain("杭州天气");
    expect(remote.attempts).toEqual(["today", "tomorrow", "planned"]);
  } finally {
    await remote.close();
  }
}, 25000);

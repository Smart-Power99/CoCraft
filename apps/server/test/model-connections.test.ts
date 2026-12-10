import { once } from "node:events";
import { createServer, type IncomingHttpHeaders } from "node:http";
import type { ModelApi, Run } from "@cocraft/protocol";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parseConfig } from "../src/config.ts";
import { parseSse, setup } from "./helpers.ts";

const KEY_ENV = "COCRAFT_FIXTURE_API_KEY";
const KEY = "fixture-key";
const MODEL = "fixture-model";
const TOOL = "mcp__echo__echo";
const TOOL_INPUT = JSON.stringify({ text: "hi" });
const CASES: { api: ModelApi; path: string; expected: object }[] = [
  {
    api: "openai-completions",
    path: "/v1/chat/completions",
    expected: { reasoning_effort: "medium", max_completion_tokens: 384 },
  },
  {
    api: "openai-responses",
    path: "/v1/responses",
    expected: { reasoning: { effort: "medium" }, max_output_tokens: 384 },
  },
  {
    api: "anthropic-messages",
    path: "/v1/messages",
    expected: {
      thinking: { type: "adaptive" },
      output_config: { effort: "medium" },
      max_tokens: 384,
    },
  },
];

afterEach(() => vi.unstubAllEnvs());

describe("custom model connections", () => {
  it.each(CASES)(
    "discovers and runs $api with Pi's HTTP adapter",
    async ({ api, path, expected }) => {
      vi.stubEnv(KEY_ENV, KEY);
      const upstream = await startUpstream(api);
      try {
        const t = await setup({ mcp: true, models: modelConfig(api, upstream.url, KEY_ENV) });
        const discovery = await t.app.inject({ url: "/providers/custom/models" });
        expect(discovery.statusCode).toBe(200);
        expect(discovery.json().models.map((model: { id: string }) => model.id)).toEqual(
          api === "anthropic-messages" ? [MODEL, "second-model"] : [MODEL],
        );
        expect(discovery.body).not.toContain(KEY);

        const invalid = await t.startRun(await t.createSession(), {
          input: "hi",
          options: { thinkingLevel: "xhigh" },
        });
        expect(invalid.statusCode).toBe(400);
        const created = await t.startRun(await t.createSession(), {
          input: "hi",
          options: { thinkingLevel: "medium" },
        });
        expect(created.statusCode).toBe(202);
        const run = await t.finishedRun((created.json() as Run).id);
        expect(run).toMatchObject({ status: "succeeded", error: null });

        const sse = await t.app.inject({ url: `/runs/${run.id}/events` });
        const events = parseSse(sse.body);
        expect(events[0]).toMatchObject({
          data: { options: { thinkingLevel: "medium", maxTokens: 384 } },
        });
        expect(
          events
            .filter((event) => event.type === "message.delta")
            .map((event) => event.data.text)
            .join(""),
        ).toBe("OK");
        expect(events.find((event) => event.type === "tool.completed")?.data).toMatchObject({
          toolName: TOOL,
          text: "echo: hi",
          isError: false,
        });
        const request = upstream.requests.find((entry) => entry.path === path);
        expect(request?.body).toMatchObject(expected);
        const auth =
          api === "anthropic-messages" ? { "x-api-key": KEY } : { authorization: `Bearer ${KEY}` };
        expect(request?.headers).toMatchObject(auth);
        expect(upstream.requests[0]?.headers).toMatchObject(auth);
        expect(sse.body).not.toContain(KEY);
      } finally {
        await upstream.close();
      }
    },
  );

  it.each(CASES)(
    "tests a keyless $api connection without sending a credential",
    async ({ api, path }) => {
      const upstream = await startUpstream(api);
      try {
        const t = await setup({ models: modelConfig(api, upstream.url) });
        const address = await t.app.listen({ host: "127.0.0.1", port: 0 });
        const tested = await fetch(`${address}/models/test`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: `custom/${MODEL}` }),
        });
        expect(tested.status).toBe(200);
        expect(await tested.json()).toEqual({ status: "ok" });
        const request = upstream.requests.find((entry) => entry.path === path);
        expect(request).toBeDefined();
        expect(request!.headers.authorization).toBeUndefined();
        expect(request!.headers["x-api-key"]).toBeUndefined();
      } finally {
        await upstream.close();
      }
    },
  );

  it("reports missing credentials and allows discovery-only provider definitions", async () => {
    vi.stubEnv(KEY_ENV, undefined);
    const t = await setup({
      models: parseConfig(
        {
          systemPrompt: "test",
          defaultModel: "openai/gpt-4o-mini",
          models: ["openai/gpt-4o-mini"],
          providers: [
            {
              id: "custom",
              api: "openai-completions",
              baseUrl: "http://127.0.0.1:1/v1",
              apiKeyEnv: KEY_ENV,
              models: [],
            },
          ],
        },
        "fixture",
      ),
    });
    const missingKey = await t.app.inject({ url: "/providers/custom/models" });
    expect(missingKey.statusCode).toBe(502);
    expect(missingKey.json()).toMatchObject({
      error: { message: "Provider API key is not configured" },
    });
    expect((await t.app.inject({ url: "/providers/unknown/models" })).statusCode).toBe(404);
  });
});

function modelConfig(api: ModelApi, origin: string, apiKeyEnv?: string) {
  const key = `custom/${MODEL}`;
  return parseConfig(
    {
      systemPrompt: "test",
      defaultModel: key,
      models: [key],
      providers: [
        {
          id: "custom",
          api,
          baseUrl: `${origin}/v1/`,
          ...(apiKeyEnv ? { apiKeyEnv } : {}),
          models: [
            {
              id: MODEL,
              contextWindow: 8192,
              maxTokens: 2048,
              ...(api === "anthropic-messages" ? { adaptiveThinking: true } : {}),
              thinkingLevelMap: { low: "low", medium: "medium" },
              defaults: { thinkingLevel: "low", maxTokens: 384 },
            },
          ],
        },
      ],
    },
    "fixture",
  );
}

async function startUpstream(api: ModelApi) {
  const requests: { path: string; headers: IncomingHttpHeaders; body: unknown }[] = [];
  const server = createServer(async (request, response) => {
    const url = new URL(request.url ?? "/", "http://localhost");
    let body = "";
    for await (const chunk of request) body += String(chunk);
    requests.push({
      path: url.pathname,
      headers: request.headers,
      body: body ? JSON.parse(body) : undefined,
    });
    if (request.method === "GET" && url.pathname === "/v1/models") {
      const second = url.searchParams.get("after_id") === MODEL;
      response.setHeader("content-type", "application/json");
      response.end(
        JSON.stringify({
          data: [{ id: second ? "second-model" : MODEL }],
          has_more: api === "anthropic-messages" && !second,
          last_id: MODEL,
        }),
      );
      return;
    }
    if (!CASES.some((entry) => entry.api === api && entry.path === url.pathname)) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, { "content-type": "text/event-stream" });
    const toolCall = body.includes(TOOL) && !body.includes("echo: hi");
    response.end(providerStream(api, toolCall));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Unexpected fixture address");
  return {
    url: `http://127.0.0.1:${address.port}`,
    requests,
    close: async () => {
      server.close();
      server.closeAllConnections();
      await once(server, "close");
    },
  };
}

function providerStream(api: ModelApi, toolCall: boolean): string {
  if (api === "openai-completions") {
    const base = { id: "completion", object: "chat.completion.chunk", model: MODEL };
    return (
      [
        {
          ...base,
          choices: [
            {
              index: 0,
              delta: toolCall
                ? {
                    role: "assistant",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_echo",
                        type: "function",
                        function: { name: TOOL, arguments: TOOL_INPUT },
                      },
                    ],
                  }
                : { role: "assistant", content: "OK" },
              finish_reason: null,
            },
          ],
        },
        {
          ...base,
          choices: [{ index: 0, delta: {}, finish_reason: toolCall ? "tool_calls" : "stop" }],
        },
      ]
        .map((event) => `data: ${JSON.stringify(event)}\n\n`)
        .join("") + "data: [DONE]\n\n"
    );
  }
  if (api === "openai-responses") {
    const textItem = {
      id: "msg_fixture",
      role: "assistant",
      type: "message",
      content: [{ type: "output_text", text: "OK", annotations: [] }],
    };
    if (toolCall) {
      const item = {
        id: "fc_fixture",
        type: "function_call",
        call_id: "call_echo",
        name: TOOL,
        arguments: TOOL_INPUT,
      };
      return namedEvents([
        { type: "response.output_item.added", output_index: 0, item: { ...item, arguments: "" } },
        { type: "response.output_item.done", output_index: 0, item },
        {
          type: "response.completed",
          response: { id: "response_fixture", status: "completed", output: [item] },
        },
      ]);
    }
    const item = textItem;
    return namedEvents([
      { type: "response.created", response: { id: "response_fixture", status: "in_progress" } },
      { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
      {
        type: "response.output_text.delta",
        output_index: 0,
        item_id: item.id,
        content_index: 0,
        delta: "OK",
      },
      { type: "response.output_item.done", output_index: 0, item },
      {
        type: "response.completed",
        response: { id: "response_fixture", status: "completed", output: [item] },
      },
    ]);
  }
  return namedEvents([
    {
      type: "message_start",
      message: {
        id: "msg_fixture",
        role: "assistant",
        model: MODEL,
        content: [],
        usage: { input_tokens: 1, output_tokens: 0 },
      },
    },
    {
      type: "content_block_start",
      index: 0,
      content_block: toolCall
        ? { type: "tool_use", id: "toolu_fixture", name: TOOL, input: {} }
        : { type: "text", text: "" },
    },
    {
      type: "content_block_delta",
      index: 0,
      delta: toolCall
        ? { type: "input_json_delta", partial_json: TOOL_INPUT }
        : { type: "text_delta", text: "OK" },
    },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: toolCall ? "tool_use" : "end_turn" },
      usage: { output_tokens: 1 },
    },
    { type: "message_stop" },
  ]);
}

function namedEvents(events: { type: string; [property: string]: unknown }[]): string {
  return events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join("");
}

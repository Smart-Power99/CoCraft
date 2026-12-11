import { once } from "node:events";
import { createServer, type ServerResponse } from "node:http";

export const fixtureKey = "fixture-provider-key";
export const fixtureAnswer = "已收到工具结果，可以继续。";

export async function openWorkbenchUpstream() {
  const requests: string[] = [];
  const server = createServer(async (request, response) => {
    let raw = "";
    for await (const chunk of request) raw += String(chunk);
    if (request.url === "/mcp") {
      if (request.method === "DELETE" || request.method === "GET") {
        response.writeHead(405).end();
        return;
      }
      const { id, method, params } = JSON.parse(raw);
      const content = { type: "text", text: `工具回声：${params?.arguments?.text ?? ""}` };
      switch (method) {
        case "initialize":
          json(response, {
            jsonrpc: "2.0",
            id,
            result: {
              protocolVersion: params.protocolVersion,
              serverInfo: { name: "Workbench MCP", version: "1" },
              capabilities: { tools: {} },
            },
          });
          return;
        case "notifications/initialized":
          response.writeHead(202).end();
          return;
        case "tools/list":
          json(response, {
            jsonrpc: "2.0",
            id,
            result: {
              tools: [
                {
                  name: "echo",
                  description: "Echo text for end-to-end testing",
                  inputSchema: {
                    type: "object",
                    properties: { text: { type: "string" } },
                    required: ["text"],
                  },
                },
              ],
            },
          });
          return;
        case "tools/call":
          json(response, { jsonrpc: "2.0", id, result: { content: [content] } });
          return;
        default:
          response.writeHead(400).end();
          return;
      }
    }

    requests.push(request.url ?? "");
    if (request.headers.authorization !== `Bearer ${fixtureKey}`) {
      response.writeHead(401).end();
      return;
    }
    if (request.url === "/v1/models") {
      json(response, {
        data: [
          {
            id: "fixture-chat",
            display_name: "仿真聊天模型",
            max_input_tokens: 16384,
            max_output_tokens: 8192,
          },
          { id: "fixture-image", architecture: { output_modalities: ["image"] } },
        ],
      });
      return;
    }
    if (request.url === "/v1/images/generations") {
      const input = JSON.parse(raw) as { model: string; prompt: string };
      if (input.model !== "fixture-image" || !input.prompt) {
        response.writeHead(400).end();
        return;
      }
      json(response, {
        data: [
          {
            b64_json:
              "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/t7sAAAAASUVORK5CYII=",
          },
        ],
      });
      return;
    }
    if (request.url !== "/v1/chat/completions") {
      response.writeHead(404).end();
      return;
    }
    const payload = JSON.parse(raw) as {
      messages: { role: string; content: string }[];
      tools?: unknown[];
      max_completion_tokens?: number;
      max_tokens?: number;
    };
    const maxTokens = payload.max_completion_tokens ?? payload.max_tokens;
    if (maxTokens === undefined || maxTokens > 8192) {
      json(response, { error: { message: "Output token limit is 8192" } }, 400);
      return;
    }
    const messages = payload.messages.slice(
      payload.messages.findLastIndex((message) => message.role === "user"),
    );
    const useTool =
      (payload.tools?.length ?? 0) > 0 && !messages.some((message) => message.role === "tool");
    const chunk = (delta: object, finish: string | null) =>
      `data: ${JSON.stringify({
        id: "fixture-completion",
        model: "fixture-chat",
        object: "chat.completion.chunk",
        choices: [{ index: 0, delta, finish_reason: finish }],
      })}\n\n`;
    response.writeHead(200, { "content-type": "text/event-stream" });
    response.flushHeaders();
    const timer = setTimeout(
      () => {
        response.write(
          useTool
            ? chunk(
                {
                  role: "assistant",
                  tool_calls: [
                    {
                      index: 0,
                      id: "call-echo",
                      type: "function",
                      function: {
                        name: "mcp__fixture__echo",
                        arguments: JSON.stringify({ text: "浏览器验收" }),
                      },
                    },
                  ],
                },
                null,
              )
            : chunk({ role: "assistant", content: fixtureAnswer }, null),
        );
        response.end(chunk({}, useTool ? "tool_calls" : "stop") + "data: [DONE]\n\n");
      },
      payload.tools?.length ? 700 : 0,
    );
    response.on("close", () => clearTimeout(timer));
  }).listen(0, "127.0.0.1");
  await once(server, "listening");
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("Fixture address unavailable");
  const origin = `http://127.0.0.1:${address.port}`;
  return {
    baseUrl: `${origin}/v1`,
    mcpUrl: `${origin}/mcp`,
    requests,
    async close() {
      const closed = once(server, "close");
      server.close();
      server.closeAllConnections();
      await closed;
    },
  };
}

function json(response: ServerResponse, body: object, statusCode = 200) {
  response.writeHead(statusCode, { "content-type": "application/json" });
  response.end(JSON.stringify(body));
}

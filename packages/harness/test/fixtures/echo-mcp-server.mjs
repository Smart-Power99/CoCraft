// Minimal stdio MCP server for tests: one `echo` tool, newline-delimited JSON-RPC.
import { createInterface } from "node:readline";

const send = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);

const handlers = {
  initialize: (params) => ({
    protocolVersion: params.protocolVersion,
    capabilities: { tools: {} },
    serverInfo: { name: "echo", version: "1.0.0" },
  }),
  ping: () => ({}),
  "tools/list": () => ({
    tools: [
      {
        name: "echo",
        description: "Echo the given text",
        inputSchema: {
          type: "object",
          properties: { text: { type: "string" } },
          required: ["text"],
        },
      },
    ],
  }),
  "tools/call": (params) => ({
    content: [{ type: "text", text: `echo: ${params.arguments.text}` }],
    isError: params.arguments.text === "fail",
  }),
};

createInterface({ input: process.stdin }).on("line", (line) => {
  if (!line.trim()) return;
  const message = JSON.parse(line);
  if (message.id === undefined) return; // notification
  const handler = handlers[message.method];
  if (!handler) {
    send({ jsonrpc: "2.0", id: message.id, error: { code: -32601, message: "Method not found" } });
    return;
  }
  send({ jsonrpc: "2.0", id: message.id, result: handler(message.params ?? {}) });
});

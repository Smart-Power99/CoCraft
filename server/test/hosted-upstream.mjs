import { once } from "node:events";
import { createServer } from "node:http";
import { bounded } from "./hosted-helpers.mjs";

const upstreamKey = "fixture-default-gateway-key";

export async function fakeUpstream(t, { cost } = {}) {
  const received = [];
  let requestCount = 0;
  let resolveNext;
  const server = createServer(async (req, res) => {
    if (req.url !== "/v1/chat/completions" || req.headers.authorization !== "Bearer " + upstreamKey) {
      return res.writeHead(401, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "unexpected request" } }));
    }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString());
    const requestNumber = ++requestCount;
    const system = body.messages.find(message => message.role === "system")?.content;
    const content = body.messages.find(message => message.role === "user")?.content;
    const prompt = typeof content === "string" ? content : content.find(part => part.type === "text")?.text;
    const input = system?.startsWith("你是 CoCraft AI。") ? JSON.parse(prompt.split("\n\n附图来自")[0]) : null;
    const closed = once(res, "close");
    const begin = () => {
      if (!res.headersSent) res.writeHead(200, { "Content-Type": "text/event-stream",
        ...(cost !== undefined && { "x-litellm-response-cost": cost }) });
    };
    const chunk = (delta, finishReason = null) => {
      begin();
      res.write("data: " + JSON.stringify({
        id: "hosted-fake", created: 1, model: body.model,
        choices: [{ index: 0, delta, finish_reason: finishReason }],
      }) + "\n\n");
    };
    const request = {
      body, system, input, chunk, closed, receivedAt: Date.now(),
      write(text) { chunk({ role: "assistant", content: text }); },
      toolInput(delta, name) {
        const start = name ? { id: `call-${requestNumber}-0`, type: "function" } : {};
        chunk({ tool_calls: [{ index: 0, ...start, function: { name, arguments: delta } }] });
      },
      tools(...calls) {
        chunk({ role: "assistant", tool_calls: calls.map(([name, args], index) => ({
          index, id: `call-${requestNumber}-${index}`, type: "function",
          function: { name, arguments: JSON.stringify(args) },
        })) });
        this.done("tool_calls");
      },
      done(reason = "stop", usage) {
        chunk({}, reason);
        if (usage) res.write("data: " + JSON.stringify({ id: "hosted-fake", created: 1, model: body.model, choices: [], usage }) + "\n\n");
        res.end("data: [DONE]\n\n");
      },
      closeWithoutFinish() {
        begin();
        res.end("data: [DONE]\n\n");
      },
      reject(status = 401, code) {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify({ error: { message: "private-upstream-error-fixture", ...(code && { code }) } }));
      },
      failMidStream() {
        begin();
        res.end('data: {"error":{"message":"private-upstream-error-fixture"}}\n\n');
      },
    };
    if (resolveNext) {
      resolveNext(request);
      resolveNext = null;
    } else received.push(request);
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  }));
  return {
    get requestCount() { return requestCount; },
    next() {
      if (received.length) return Promise.resolve(received.shift());
      return bounded(new Promise(resolve => { resolveNext = resolve; }), "等待上游 AI 请求超时");
    },
    env: {
      COCRAFT_DEFAULT_GATEWAY_URL: `http://127.0.0.1:${server.address().port}`,
      COCRAFT_DEFAULT_GATEWAY_KEY: upstreamKey,
      COCRAFT_DEFAULT_CHAT_MODEL: "studio-chat",
    },
  };
}

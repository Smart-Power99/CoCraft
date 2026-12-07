import { createServer } from "node:http";
import { once } from "node:events";
import { readFile } from "node:fs/promises";

export async function imageGateway(t, { async = false, fail = false, lost = false, ignoreCancel = false, chat: chatConfig } = {}) {
  const bytes = await readFile(new URL("./fixtures/hosted-images/picture.png", import.meta.url));
  let requests = [], status = "running", polls = 0, cancelled = false, requestedCount = 1;
  const server = createServer(async (req, res) => {
    const chunks = []; for await (const chunk of req) chunks.push(chunk);
    if (req.url === "/v1/chat/completions" && chatConfig) {
      const response = await fetch(chatConfig.COCRAFT_DEFAULT_GATEWAY_URL + req.url, { method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${chatConfig.COCRAFT_DEFAULT_GATEWAY_KEY}` }, body: Buffer.concat(chunks) });
      res.writeHead(response.status, { "Content-Type": response.headers.get("content-type") });
      for await (const chunk of response.body) res.write(chunk);
      return res.end();
    }
    if (req.method === "POST" && /\/images\/(generations|edits)$/.test(req.url)) {
      requests.push({ path: req.url, headers: req.headers, body: Buffer.concat(chunks).toString() });
      if (req.url.endsWith("generations")) requestedCount = JSON.parse(Buffer.concat(chunks).toString()).n ?? 1;
      if (lost) { req.socket.destroy(); return; }
      if (fail) return res.writeHead(400, { "Content-Type": "application/json" }).end(JSON.stringify({ error: { message: "invalid", type: "invalid_request_error" } }));
      return res.writeHead(async ? 202 : 200, { "Content-Type": "application/json" }).end(JSON.stringify(async
        ? { id: "job-1" } : { created: 1234, data: Array.from({ length: requestedCount }, () => ({ b64_json: bytes.toString("base64") })) }));
    }
    if (req.url.startsWith("/v1/images/jobs/")) {
      polls++;
      if (req.url.endsWith("/cancel")) { cancelled = true; if (!ignoreCancel) status = "cancelled"; }
      return res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ id: "job-1", status, request_key: requests.at(-1)?.headers["idempotency-key"],
        ...(status === "completed" && { data: Array.from({ length: requestedCount }, () => ({ b64_json: bytes.toString("base64") })) }) }));
    }
    res.writeHead(404).end();
  });
  server.listen(0, "127.0.0.1"); await once(server, "listening");
  t.after(() => { server.closeAllConnections(); server.close(); });
  return { bytes, requests, get polls() { return polls; }, get cancelled() { return cancelled; },
    complete() { status = "completed"; }, expire() { status = "expired"; }, setFailure(value) { fail = value; },
    env: { HARNESS_ENABLED: "1", COCRAFT_HARNESS_ROOM_OPERATIONS: "1", COCRAFT_AUTO_DAILY_LIMIT: "0",
      COCRAFT_DEFAULT_GATEWAY_URL: `http://127.0.0.1:${server.address().port}/v1`, COCRAFT_DEFAULT_GATEWAY_KEY: "mock-image-key",
      COCRAFT_DEFAULT_CHAT_MODEL: "mock-chat", COCRAFT_IMAGE_MODEL: "mock-image", COCRAFT_IMAGE_EDIT: "1",
      COCRAFT_IMAGE_ASYNC_JOBS: async ? "1" : "0" } };
}

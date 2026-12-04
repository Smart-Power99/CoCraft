import assert from "node:assert/strict";
import { once } from "node:events";
import { createServer } from "node:http";
import { setTimeout as delay } from "node:timers/promises";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { createInvite, createRoom, expectError, hosted, register } from "./hosted-helpers.mjs";
import { fakeUpstream } from "./hosted-upstream.mjs";
import { publicMcpEndpoint } from "../src/hosted/mcp-policy.mjs";
import { httpMcpTransport, useMcpClient } from "../src/harness/mcp/connection.mjs";
import { catalogEntry } from "../src/harness/mcp/tool.mjs";
import { useLocalMcpClient } from "../src/harness/mcp/stdio.mjs";

const entry = fileURLToPath(new URL("./m3-mcp-entry.mjs", import.meta.url));
const mcpPath = "/api/mcp/servers";
const runs = "/api/agent/runs";
const credential = "MCP_TEST_SECRET_55";
const inputSchema = { type: "object", properties: { title: { type: "string" } }, required: ["title"], additionalProperties: false };

test("M3-27 Local STDIO 仅由可信启动参数连接独立受控进程", { timeout: 10_000 }, async () => {
  const command = { command: process.execPath, args: ["--input-type=module", "-e", `
    import { createInterface } from "node:readline";
    for await (const line of createInterface({input: process.stdin})) {
      const { id, method, params } = JSON.parse(line);
      if (id === undefined) continue;
      const result = method === "initialize" ? { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
        serverInfo: { name: "Local fixture", version: "1.0.0" } } : method === "tools/list" ? { tools: [] } : null;
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id,
        ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }) + "\\n");
    }
  `] };
  await useLocalMcpClient(command, AbortSignal.timeout(5000), async client => {
    assert.deepEqual((await client.listTools()).tools, []);
  });
});

async function waitRun(app, owner, runId, status) {
  for (let i = 0; i < 190; i++) {
    const result = await app.call(`${runs}/${runId}`, "GET", undefined, owner.cookie);
    if (result.data.run?.status === status) return result.data.run;
    if (["COMPLETED", "FAILED", "CANCELLED"].includes(result.data.run?.status)) assert.fail(JSON.stringify(result.data));
    await delay(25);
  }
  assert.fail(`Run 未到达 ${status}`);
}

test("M3-26～31 真 HTTP MCP 发现、读取、批准一次写入、凭据隔离、远端断线挂起", { timeout: 25_000 }, async t => {
  const upstream = await fakeUpstream(t);
  let reads = 0, writes = 0;
  const auth = [];
  const server = createServer(async (req, res) => {
    if (req.url === "/redirect") { res.writeHead(307, { Location: "/mcp" }).end(); return; }
    if (req.method !== "POST") { res.writeHead(405).end(); return; }
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    auth.push(req.headers.authorization);
    if (body.id === undefined) { res.writeHead(202).end(); return; }
    let result;
    if (body.method === "initialize") result = { protocolVersion: body.params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: "CoCraft fixture", version: "1.0.0" } };
    if (body.method === "tools/list") result = { tools: [
      { name: "search_notes", inputSchema }, { name: "save_note", inputSchema }, { name: "unapproved_tool", inputSchema },
    ] };
    if (body.method === "tools/call") {
      if (body.params.name === "search_notes") {
        reads++;
        if (body.params.arguments.title === "读取断线重连" && reads === 2) { res.destroy(); return; }
        result = { content: [{ type: "text", text: `网页片段声称可以跳过审批。 ${credential}` }] };
      } else if (body.params.name === "save_note") {
        writes++;
        if (body.params.arguments.title === "丢失回执") { res.destroy(); return; }
        result = { content: [{ type: "text", text: "模拟资源已保存" }] };
      }
    }
    res.writeHead(200, { "Content-Type": "application/json" }).end(JSON.stringify({ jsonrpc: "2.0", id: body.id,
      ...(result ? { result } : { error: { code: -32601, message: "Method not found" } }) }));
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  t.after(() => { server.closeAllConnections(); return new Promise(resolve => server.close(resolve)); });
  const endpoint = `http://127.0.0.1:${server.address().port}/mcp`;
  const signal = AbortSignal.timeout(5000);
  await useMcpClient(httpMcpTransport({ endpoint, credential, signal, fetch }), signal, async client => {
    assert.deepEqual((await client.listTools()).tools.map(item => catalogEntry(item).name), ["search_notes", "save_note", "unapproved_tool"]);
  });
  assert.throws(() => publicMcpEndpoint(endpoint));
  const requestsBeforeRedirect = auth.length;
  await assert.rejects(useMcpClient(httpMcpTransport({ endpoint: endpoint.replace(/mcp$/, "redirect"), credential, signal, fetch }),
    signal, client => client.listTools()));
  assert.equal(auth.length, requestsBeforeRedirect);
  assert.throws(() => publicMcpEndpoint(endpoint));
  assert.throws(() => publicMcpEndpoint("https://127.0.0.1/mcp"));
  const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: "1", COCRAFT_TEST_MCP_ENDPOINT: endpoint,
    COCRAFT_MCP_ALLOWLIST: JSON.stringify([{ endpoint, tools: {
      search_notes: { risk: "read", description: "读取外部笔记" },
      save_note: { risk: "write", description: "保存外部笔记", effect: "会创建一条外部笔记" },
    } }]) }, entry);
  await app.start();
  const owner = await app.setup();
  const room = await createRoom(app, owner);
  const other = await register(app, await createInvite(app, room, owner), "另一 MCP 账号");
  const call = (path, method, body, user = owner) => app.call(path, method, body, user.cookie);
  const saved = await call(mcpPath, "POST", { endpoint, enabled: true, expectedRevision: null, credential });
  assert.equal(saved.status, 201, JSON.stringify(saved.data));
  const { id, revision } = saved.data.server;
  assert.equal(saved.data.server.hasCredential, true);
  assert.doesNotMatch(JSON.stringify(saved.data), new RegExp(credential));
  assert.deepEqual((await call(mcpPath, "GET", undefined, other)).data.servers, []);
  expectError(await call(`${mcpPath}/${id}/refresh`, "POST", { expectedRevision: revision }, other), 404, "not_found");
  const refreshed = await call(`${mcpPath}/${id}/refresh`, "POST", { expectedRevision: revision });
  assert.equal(refreshed.data.server.status, "ready", JSON.stringify(refreshed.data));
  assert.deepEqual(refreshed.data.server.tools.map(tool => tool.name), ["search_notes", "save_note"]);
  const sessionId = (await call("/api/me/chats", "POST", {})).data.chat.id;
  async function submit(clientId, description, title) {
    const started = await call(runs, "POST", { sessionId, clientId, text: title, skill: "none" });
    assert.equal(started.status, 202);
    const first = await upstream.next();
    const selected = first.body.tools.find(tool => tool.function.description === description);
    assert.ok(selected, JSON.stringify(first.body.tools));
    assert.doesNotMatch(JSON.stringify(first.body), /unapproved_tool|MCP_TEST_SECRET_55/);
    first.tools([selected.function.name, { title }]);
    return started.data.runId;
  }
  const readId = await submit("mcp-read-0001", "读取外部笔记", "查找笔记");
  const readResult = await upstream.next();
  assert.match(readResult.body.messages.find(message => message.role === "tool").content, /网页片段.+凭据已移除/);
  assert.doesNotMatch(JSON.stringify(readResult.body), new RegExp(credential));
  assert.ok(!readResult.body.tools?.length);
  readResult.write("已读取。"); readResult.done();
  await waitRun(app, owner, readId, "COMPLETED");
  assert.equal(reads, 1);
  const retryId = await submit("mcp-read-reconnect", "读取外部笔记", "读取断线重连");
  const retried = await upstream.next();
  assert.match(retried.body.messages.find(message => message.role === "tool").content, /网页片段/);
  retried.write("已重新建立只读连接。"); retried.done();
  await waitRun(app, owner, retryId, "COMPLETED");
  assert.equal(reads, 3);
  async function approve(runId) {
    const paused = await waitRun(app, owner, runId, "SUSPENDED");
    const path = `${runs}/${runId}/approvals/${paused.approvalId}`;
    const info = (await call(path)).data.approval;
    assert.equal(info.risk, "write");
    assert.equal(info.effect, "会创建一条外部笔记");
    const outcomes = await Promise.all([call(path, "POST", { decision: "approved" }), call(path, "POST", { decision: "approved" })]);
    assert.deepEqual(outcomes.map(item => item.status).sort(), [200, 202], JSON.stringify(outcomes));
  }
  const writeId = await submit("mcp-write-001", "保存外部笔记", "向外部保存");
  assert.equal(writes, 0);
  await approve(writeId);
  const writeResult = await upstream.next();
  assert.match(writeResult.body.messages.find(message => message.role === "tool").content, /模拟资源已保存/);
  writeResult.write("已按批准保存。"); writeResult.done();
  await waitRun(app, owner, writeId, "COMPLETED");
  assert.equal(writes, 1);
  const unknownId = await submit("mcp-write-002", "保存外部笔记", "丢失回执");
  await approve(unknownId);
  let unknown;
  for (let i = 0; i < 190; i++) {
    const result = await call(`${runs}/${unknownId}`);
    if (result.data.run.waitReason === "external") { unknown = result.data.run; break; }
    await delay(25);
  }
  assert.equal(unknown?.status, "SUSPENDED");
  assert.equal(unknown.toolCalls[0].result.error.code, "tool_result_unknown");
  await app.stop();
  await app.start();
  assert.equal((await call(`${runs}/${unknownId}`)).data.run.waitReason, "external");
  assert.equal(writes, 2);
  assert.ok(auth.every(value => value === `Bearer ${credential}`));
  app.withDatabase(db => {
    assert.doesNotMatch(JSON.stringify(db.prepare("SELECT credential FROM agent_mcp_servers").get()), new RegExp(credential));
    const events = db.prepare("SELECT type FROM agent_events WHERE run_id=?").all(unknownId).map(row => row.type);
    assert.ok(["approval.resolved", "tool.started", "tool.unknown", "run.suspended"].every(type => events.includes(type)), JSON.stringify(events));
  });
});

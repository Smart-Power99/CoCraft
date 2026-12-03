// Credentials arrive once on stdin, stay in memory, and are never written to reports/env/files.
// Run from the repository root. This makes at most three real model calls.
import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { once } from "node:events";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { readConfig } from "../server/src/hosted/config.mjs";
import { startHosted } from "../server/src/hosted/main.mjs";

let app, directory, credential;
const streams = [];
let phase = "credential_input";
const report = { model: "", requests: [], cases: [], cost: "unknown; no price assumed" };
try {
  const reader = createInterface({ input: process.stdin, terminal: false });
  console.log("READY: credentials JSON via stdin (terminal echo must be disabled)");
  const [line] = await once(reader, "line"); reader.close();
  credential = JSON.parse(line);
  const endpoint = new URL(credential.baseURL);
  assert.equal(endpoint.protocol, "https:");
  assert.ok(credential.apiKey && credential.model);
  report.model = credential.model;
  directory = await mkdtemp(join(tmpdir(), "cocraft-real-model-"));
  await mkdir(join(directory, "skills")); await mkdir(join(directory, "web"));
  await writeFile(join(directory, "web/index.html"), "<!doctype html><title>Temporary model validation</title>");
  const config = readConfig({ HARNESS_ENABLED: "1", HOST: "127.0.0.1", PORT: "0",
    COCRAFT_DATA_DIR: directory, COCRAFT_WEB_DIR: join(directory, "web"), COCRAFT_SKILLS_DIR: join(directory, "skills"),
    COCRAFT_SECRET: randomBytes(48).toString("base64url"), COCRAFT_SETUP_CODE: "REAL-TEST-SETUP", COCRAFT_AUTO_DAILY_LIMIT: "0",
    COCRAFT_DEFAULT_GATEWAY_URL: credential.baseURL, COCRAFT_DEFAULT_GATEWAY_KEY: credential.apiKey,
    COCRAFT_DEFAULT_CHAT_MODEL: credential.model });
  config.defaultGateway.maxOutputTokens = 512;
  config.defaultGateway.fetch = async (url, options) => {
    assert.equal(new URL(url).origin, endpoint.origin);
    const body = JSON.parse(options.body);
    report.requests.push({ phase, model: body.model, streaming: body.stream, maxOutputTokens: body.max_tokens,
      includeUsage: body.stream_options?.include_usage === true,
      containsPrivateMarker: JSON.stringify(body.messages).includes("PRIVATE_REAL_CHECK") });
    if (phase === "public_mention") assert.equal(report.requests.at(-1).containsPrivateMarker, false);
    return fetch(url, options);
  };
  app = await startHosted(config, () => {});
  let cookie;
  const call = async (path, body) => {
    const response = await fetch(app.address + path, { method: body === undefined ? "GET" : "POST",
      headers: { "Content-Type": "application/json", Origin: app.address, ...(cookie && { Cookie: cookie }) },
      body: body === undefined ? undefined : JSON.stringify(body), signal: AbortSignal.timeout(30_000) });
    if (path === "/api/setup") cookie = response.headers.get("set-cookie").split(";")[0];
    return { status: response.status, data: await response.json() };
  };
  await call("/api/setup", { code: "REAL-TEST-SETUP", nickname: "真实模型验收", password: randomBytes(24).toString("base64url") });
  const chatId = (await call("/api/me/chats", {})).data.chat.id;
  const privatePath = `/api/rooms/${chatId}`;
  async function subscribe(path) {
    const controller = new AbortController(); streams.push(controller);
    const response = await fetch(app.address + path + "/events?after=0", { headers: { Cookie: cookie }, signal: controller.signal });
    assert.equal(response.status, 200);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let buffer = "";
    return { async next() {
      for (;;) {
        const index = buffer.indexOf("\n\n");
        if (index >= 0) {
          const raw = buffer.slice(0, index); buffer = buffer.slice(index + 2);
          const type = /^event: (.*)$/m.exec(raw)?.[1]; const data = /^data: (.*)$/m.exec(raw)?.[1];
          if (type && data) return { type, data: JSON.parse(data) };
        } else {
          const chunk = await reader.read(); if (chunk.done) throw new Error("stream ended"); buffer += chunk.value;
        }
      }
    } };
  }
  async function until(stream, select) {
    for (let n = 0; n < 1000; n++) { const frame = await stream.next(); if (select(frame)) return frame; }
    throw new Error("event limit");
  }
  function stored(id) {
    const db = new DatabaseSync(join(directory, "hosted.sqlite"), { readOnly: true });
    try {
      const run = JSON.parse(db.prepare("SELECT data FROM agent_runs WHERE client_request_id=?").get(id).data);
      const events = db.prepare("SELECT type,data FROM agent_events WHERE run_id=? ORDER BY seq").all(run.id);
      const checkpoint = JSON.parse(db.prepare("SELECT data FROM agent_checkpoints WHERE run_id=? ORDER BY version DESC LIMIT 1").get(run.id).data);
      for (const table of ["agent_runs", "agent_events", "agent_checkpoints"]) {
        assert.equal(JSON.stringify(db.prepare(`SELECT data FROM ${table}`).all()).includes(credential.apiKey), false);
      }
      return { run, events, checkpoint };
    } finally { db.close(); }
  }
  const stream = await subscribe(privatePath);
  for (const scenario of [
    { phase: "private_complete", text: "PRIVATE_REAL_CHECK 是测试标记，不要复述。请仅用一句中文确认：多人可以共同建造作品。" },
    { phase: "private_cancel", text: "请连续列出50条展厅布置建议，每条包含一句简短说明。直接从第一条开始，不要前言。" },
  ]) {
    phase = scenario.phase; console.log(`RUNNING: ${phase}`);
    const startedAt = performance.now();
    const sent = await call(privatePath + "/messages", { clientId: "real-" + phase, text: scenario.text, skill: "none" });
    assert.equal(sent.status, 201);
    const id = sent.data.aiMessage.id;
    let firstDeltaMs;
    const first = await until(stream, frame => (frame.type === "delta" && frame.data.id === id)
      || (frame.type === "message" && frame.data.id === id && frame.data.status !== "streaming"));
    if (first.type === "delta") firstDeltaMs = Math.round(performance.now() - startedAt);
    if (phase === "private_cancel") {
      assert.equal(first.type, "delta", "cancellation needs actual streamed content");
      assert.equal((await call(`${privatePath}/ai/${id}/stop`, {})).status, 202);
    }
    const final = first.type === "message" ? first.data
      : (await until(stream, frame => frame.type === "message" && frame.data.id === id && frame.data.status !== "streaming")).data;
    const persisted = stored(id);
    assert.equal(final.status, phase === "private_cancel" ? "stopped" : "done");
    assert.ok(final.text.trim()); assert.equal(persisted.checkpoint.messages[0].text, final.text);
    assert.equal(persisted.events.filter(event => ["run.completed", "run.failed", "run.cancelled"].includes(event.type)).length, 1);
    assert.equal(persisted.run.input.scope.visibility, "private");
    assert.equal((await call(privatePath + "/messages", { clientId: "real-" + phase, text: scenario.text, skill: "none" })).status, 200);
    report.cases.push({ phase, status: final.status, runStatus: persisted.run.status, firstCommittedDeltaMs: firstDeltaMs,
      durationMs: Math.round(performance.now() - startedAt), textLength: final.text.length,
      preview: final.text.slice(0, 100), usage: persisted.run.usage, privateReasoningStored: final.reasoning.length > 0 });
    console.log(`PASSED: ${phase}; ${final.status}; ${final.text.length} chars`);
  }
  phase = "public_mention"; console.log("RUNNING: public_mention");
  const room = (await call("/api/rooms", { name: "真实模型共创验收" })).data.room;
  const publicPath = `/api/rooms/${room.id}`; const publicStream = await subscribe(publicPath);
  const startedAt = performance.now();
  const sent = await call(publicPath + "/messages", { clientId: "real-public-mention", text: "@CoCraft AI 请用两句话建议如何由两名成员共同布置一个小展厅，不要操作建议。", skill: "none" });
  assert.equal(sent.status, 201);
  const final = (await until(publicStream, f => f.type === "message" && f.data.id === sent.data.aiMessage.id && f.data.status !== "streaming")).data;
  const persisted = stored(final.id);
  assert.equal(final.status, "done"); assert.equal(persisted.run.input.scope.roomId, room.id);
  assert.equal(final.reasoning, "");
  report.cases.push({ phase, status: final.status, runStatus: persisted.run.status,
    durationMs: Math.round(performance.now() - startedAt), textLength: final.text.length, preview: final.text.slice(0, 100), usage: persisted.run.usage });
  assert.equal(report.requests.length, 3, "no hidden retry or duplicate execution");
  await writeFile(resolve(process.argv[2] ?? "docs/validation/m1-real-model-result.json"), JSON.stringify(report, null, 2) + "\n");
  console.log("PASS: 3 real model requests; private complete/cancel + public mention; no credential persisted");
} catch (error) {
  console.error(`FAILED: phase=${phase}; validation did not pass; safeCode=${error?.name === "AssertionError" ? "assertion_failed" : "validation_error"}`);
  process.exitCode = 1;
} finally {
  for (const stream of streams) stream.abort();
  await app?.stop();
  credential = null;
  if (directory) await rm(directory, { recursive: true, force: true });
}

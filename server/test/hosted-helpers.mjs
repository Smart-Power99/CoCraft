import { randomUUID } from "node:crypto";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";

export const password = "hosted-test-password";
export const setupCode = "TEST-5678";
export const testSecret = "fixture-secret-with-at-least-32-characters";
export const sourceEntry = fileURLToPath(new URL("../src/index.mjs", import.meta.url));

export async function bounded(promise, message, milliseconds = 5000) {
  let timer;
  try {
    return await Promise.race([
      promise,
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error(message)), milliseconds); }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

export function expectError(result, status, code) {
  assert.equal(result.status, status, JSON.stringify(result.data));
  assert.equal(result.data.error.code, code);
  assert.ok(result.data.error.message);
}

export async function hosted(t, extraEnv = {}, entry = sourceEntry) {
  const dir = await mkdtemp(join(tmpdir(), "cocraft-hosted-"));
  const dataDir = join(dir, "data");
  const webDir = join(dir, "web");
  const skillsDir = join(dir, "skills");
  const database = join(dataDir, "hosted.sqlite");
  let child, exited, base, output, stderr;
  t.after(async () => {
    try { await stop(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  await Promise.all([mkdir(webDir), mkdir(skillsDir)]);
  await writeFile(join(webDir, "index.html"), "<!doctype html><title>CoCraft hosted</title>");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(COCRAFT_|WE_FAMILY_|PORT$|HOST$)/.test(name))),
    HARNESS_ENABLED: "0", COCRAFT_MODE: "hosted",
    HOST: "127.0.0.1", PORT: "0",
    COCRAFT_DATA_DIR: dataDir, COCRAFT_WEB_DIR: webDir, COCRAFT_SKILLS_DIR: skillsDir,
    COCRAFT_SECRET: testSecret, COCRAFT_SETUP_CODE: setupCode, ...extraEnv,
  };

  async function start() {
    output = [];
    stderr = "";
    child = spawn(process.execPath, [entry], { env, stdio: ["ignore", "pipe", "pipe"] });
    exited = once(child, "exit");
    child.stderr.setEncoding("utf8").on("data", part => { stderr += part; });
    const reader = createInterface({ input: child.stdout });
    base = await bounded(new Promise((resolve, reject) => {
      reader.on("line", line => {
        output.push(line);
        const address = line.match(/^CoCraft hosted 已启动 (http:\/\/\S+)$/)?.[1];
        if (address) resolve(address);
      });
      exited.then(([code]) => reject(new Error(`Hosted 服务退出 ${code}\n${stderr}`)), reject);
    }), "Hosted 启动超时");
    return base;
  }

  async function stop(signal = "SIGTERM") {
    if (!child) return;
    child.kill(signal);
    try { await bounded(exited, "Hosted 停止超时"); }
    finally {
      if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
      child = null;
    }
  }

  async function call(path, method = "GET", input, cookie, headers = {}) {
    const requestHeaders = new Headers();
    if (cookie) requestHeaders.set("Cookie", cookie);
    if (method !== "GET" && method !== "HEAD") {
      requestHeaders.set("Origin", base);
      requestHeaders.set("Content-Type", "application/json");
    }
    for (const [name, value] of Object.entries(headers)) {
      if (value === null) requestHeaders.delete(name);
      else requestHeaders.set(name, value);
    }
    const response = await fetch(base + path, {
      method, headers: requestHeaders, body: input === undefined ? undefined : JSON.stringify(input),
      signal: AbortSignal.timeout(5000),
    });
    const raw = await response.text();
    const data = raw && response.headers.get("Content-Type")?.startsWith("application/json") ? JSON.parse(raw) : raw;
    const setCookie = response.headers.get("Set-Cookie");
    return { status: response.status, headers: response.headers, data, cookie: setCookie?.split(";")[0] };
  }

  async function setup(nickname = "房主") {
    const result = await call("/api/setup", "POST", { code: setupCode, nickname, password });
    assert.equal(result.status, 201, JSON.stringify(result.data));
    return result;
  }

  async function events(path, cookie, headers = {}) {
    const controller = new AbortController();
    t.after(() => controller.abort());
    const response = await bounded(fetch(base + path, {
      headers: { Cookie: cookie, Accept: "text/event-stream", ...headers }, signal: controller.signal,
    }), "SSE 连接超时");
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("content-type"), "text/event-stream; charset=utf-8");
    assert.equal(response.headers.get("x-accel-buffering"), "no");
    assert.equal(response.headers.get("content-encoding"), null);
    const reader = response.body.pipeThrough(new TextDecoderStream()).getReader();
    let pending = "";
    return {
      async next() {
        let boundary;
        while ((boundary = pending.indexOf("\n\n")) < 0) {
          const chunk = await bounded(reader.read(), "等待 SSE 事件超时");
          if (chunk.done) return null;
          pending += chunk.value;
        }
        const frame = pending.slice(0, boundary);
        pending = pending.slice(boundary + 2);
        const fields = {};
        for (const line of frame.split("\n")) {
          const colon = line.indexOf(":");
          const key = line.slice(0, colon);
          const value = line.slice(colon + 1).trimStart();
          if (key === "data") fields.data = JSON.parse(value);
          else if (key === "id" || key === "retry") fields[key] = Number(value);
          else if (key === "event") fields.event = value;
          else if (!key) fields.comment = value;
        }
        return fields;
      },
      close: () => reader.cancel(),
    };
  }

  return {
    call, setup, start, stop, events, webDir, skillsDir, database, env,
    get address() { return base; },
    get output() { return output; },
    get stderr() { return stderr; },
    withDatabase(run) {
      const db = new DatabaseSync(database);
      try { return run(db); }
      finally { db.close(); }
    },
  };
}

export async function createRoom(app, owner, name = "测试房间") {
  const result = await app.call("/api/rooms", "POST", { name }, owner.cookie);
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return `/api/rooms/${result.data.room.id}`;
}

// Harness 模式的采用是 CAS：像页面一样先读当前共同版本，再携带它采用。
export async function adopt(app, room, user, versionId, extra = {}) {
  const work = await app.call(`${room}/works/${versionId}`, "GET", undefined, user.cookie);
  const expectedHeadVersionId = work.status === 200 ? work.data.headId : null;
  return app.call(room + "/confirmations", "POST", { messageId: versionId, expectedHeadVersionId, clientId: randomUUID(), ...extra }, user.cookie);
}

export async function createInvite(app, room, creator, role = "editor", expiresIn = "7d") {
  const result = await app.call(room + "/invites", "POST", { role, expiresIn }, creator.cookie);
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result.data.invite;
}

export const inviteApi = invite => "/api" + invite.path.replace("/invite/", "/invites/");

export async function register(app, invite, nickname) {
  const result = await app.call(inviteApi(invite) + "/register", "POST", { nickname, password });
  assert.equal(result.status, 201, JSON.stringify(result.data));
  return result;
}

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
  let child, exited, base, output;
  t.after(async () => {
    try { await stop(); }
    finally { await rm(dir, { recursive: true, force: true }); }
  });
  await Promise.all([mkdir(webDir), mkdir(skillsDir)]);
  await writeFile(join(webDir, "index.html"), "<!doctype html><title>CoCraft hosted</title>");
  const env = {
    ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(WE_FAMILY_|PORT$|HOST$)/.test(name))),
    WE_FAMILY_MODE: "hosted",
    HOST: "127.0.0.1", PORT: "0",
    WE_FAMILY_DATA_DIR: dataDir, WE_FAMILY_WEB_DIR: webDir, WE_FAMILY_SKILLS_DIR: skillsDir,
    WE_FAMILY_SECRET: testSecret, WE_FAMILY_SETUP_CODE: setupCode, ...extraEnv,
  };

  async function start() {
    output = [];
    let stderr = "";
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

  return {
    call, setup, start, stop, webDir, skillsDir, database, env,
    get address() { return base; },
    get output() { return output; },
    withDatabase(run) {
      const db = new DatabaseSync(database);
      try { return run(db); }
      finally { db.close(); }
    },
  };
}

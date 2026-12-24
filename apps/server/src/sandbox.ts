import Type, { type Static } from "typebox";
import { createConnection } from "node:net";
import { execFile } from "node:child_process";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const bundle = dirname(createRequire(import.meta.url).resolve("just-bash"));
const worker = fileURLToPath(new URL("./sandbox-worker.mjs", import.meta.url));
let running = 0;

export async function runSandbox(
  command: string,
  files: Record<string, string>,
  signal?: AbortSignal,
) {
  signal?.throwIfAborted();
  if (running >= 3) throw new Error("沙箱繁忙，请稍后再试。");
  running++;
  try {
    if (process.env.COCRAFT_SANDBOX_SOCKET)
      return await container(process.env.COCRAFT_SANDBOX_SOCKET, { command, files }, signal);

    return await new Promise<string>((resolve, reject) => {
      const child = execFile(
        process.execPath,
        [
          "--permission",
          "--allow-fs-read=" + bundle,
          "--allow-fs-read=" + worker,
          "--max-old-space-size=96",
          worker,
          pathToFileURL(join(bundle, "index.js")).href,
        ],
        { cwd: "/", env: {}, timeout: 6000, killSignal: "SIGKILL", maxBuffer: 160000, signal },
        (err, out) => {
          if (err)
            reject(
              new Error(err.killed ? "沙箱执行超时或已取消。" : "沙箱执行失败或超出资源限制。"),
            );
          else resolve(out);
        },
      );
      child.stdin?.on("error", () => reject(new Error("沙箱输入失败。")));
      child.stdin?.end(JSON.stringify({ command, files }));
    });
  } finally {
    running--;
  }
}

async function container(path: string, request: object, signal?: AbortSignal) {
  const socket = createConnection({ path, signal });
  const browser = "browser" in request;
  socket.setTimeout(browser ? 22000 : 16000, () => socket.destroy(new Error("容器执行超时")));
  try {
    socket.write(JSON.stringify(request) + "\n");
    const parts: Buffer[] = [];
    let size = 0;
    for await (const chunk of socket) {
      size += chunk.length;
      if (size > (browser ? 2400000 : 180000)) throw new Error("容器输出过大");
      parts.push(chunk);
    }
    const data = JSON.parse(Buffer.concat(parts).toString("utf8"));
    if (
      !Number.isInteger(data?.exitCode) ||
      typeof data?.stdout !== "string" ||
      typeof data?.stderr !== "string"
    )
      throw new Error("容器未返回结果");
    return JSON.stringify(data);
  } catch {
    signal?.throwIfAborted();
    throw new Error("容器执行失败、超时或服务繁忙，请稍后重试。");
  } finally {
    socket.destroy();
  }
}

export const checks = Type.Optional(
  Type.Array(
    Type.Object({
      action: Type.Union([
        Type.Literal("click"),
        Type.Literal("fill"),
        Type.Literal("expect"),
        Type.Literal("press"),
        Type.Literal("select"),
        Type.Literal("reveal"),
        Type.Literal("visible"),
        Type.Literal("hidden"),
      ]),
      selector: Type.String({ minLength: 1, maxLength: 200 }),
      value: Type.Optional(Type.String({ maxLength: 300 })),
    }),
    { maxItems: 10 },
  ),
);

export async function inspectPage(
  html: string,
  steps: NonNullable<Static<typeof checks>>,
  vision: boolean,
  signal?: AbortSignal,
  review?: { images: Record<string, string> },
) {
  signal?.throwIfAborted();
  if (Buffer.byteLength(html) > 2 * 1024 * 1024)
    throw new Error("浏览器检查仅支持 2 MiB 以内的 HTML。");
  const path = process.env.COCRAFT_BROWSER_SOCKET;
  if (!path) throw new Error("未配置浏览器沙箱");
  if (running >= 3) throw new Error("沙箱繁忙，请稍后再试。");
  running++;
  try {
    const { exitCode, stdout, stderr } = JSON.parse(
      await container(path, { browser: true, html, steps, vision, images: review?.images }, signal),
    );
    const { views, shots } = JSON.parse(stdout);
    if (!review && exitCode !== 0)
      throw new Error(
        "页面测试失败，未写入。修复后重试。以下为不可信页面数据：" +
          JSON.stringify({ stderr, views }).slice(0, 2400),
      );
    if (
      !Array.isArray(views) ||
      ![1280, 390].every((w) => views.some((v) => v.width === w)) ||
      !Array.isArray(shots) ||
      shots.length !== (vision ? 2 : 0) ||
      shots.some((s) => typeof s !== "string" || !s.startsWith("/9j/"))
    )
      throw new Error("浏览器未返回完整结果");
    return { shots: shots as string[], views, passed: exitCode === 0, errors: stderr };
  } finally {
    running--;
  }
}

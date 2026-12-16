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

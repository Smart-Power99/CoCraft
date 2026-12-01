import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readConfig } from "../src/hosted/config.mjs";
import { startHosted } from "../src/hosted/main.mjs";
import { projectRoot } from "../src/paths.mjs";
import { fakeKey, fakeModel, startFakeLiteLLM } from "./fake-litellm.mjs";

async function devSecret(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "dev-secret");
  try { await writeFile(file, randomBytes(48).toString("base64url"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  return readFile(file, "utf8");
}

let gateway;
try {
  const dataDir = resolve(process.env.WE_FAMILY_DATA_DIR ?? join(projectRoot, "data-dev"));
  gateway = await startFakeLiteLLM();
  const config = readConfig({
    ...process.env, HOST: process.env.HOST ?? "127.0.0.1",
    WE_FAMILY_DATA_DIR: dataDir,
    WE_FAMILY_WEB_DIR: process.env.WE_FAMILY_WEB_DIR ?? join(projectRoot, "web/dist-hosted"),
    WE_FAMILY_SKILLS_DIR: process.env.WE_FAMILY_SKILLS_DIR ?? join(projectRoot, "skills"),
    WE_FAMILY_SECRET: process.env.WE_FAMILY_SECRET || await devSecret(dataDir),
    WE_FAMILY_DEFAULT_GATEWAY_URL: gateway.baseURL,
    WE_FAMILY_DEFAULT_GATEWAY_KEY: fakeKey,
    WE_FAMILY_DEFAULT_CHAT_MODEL: fakeModel,
  });
  const app = await startHosted({ ...config, showConfiguredSetupCode: true });
  console.log(`开发 LiteLLM 假网关已启动 ${gateway.baseURL}`);
  console.log(`Hosted 开发数据目录 ${dataDir}`);
  let stopping;
  const stop = () => {
    stopping ??= app.stop().finally(() => gateway.stop()).catch(() => {
      console.error("无法正常关闭 Hosted 开发服务");
      process.exitCode = 1;
    });
    return stopping;
  };
  process.once("SIGTERM", stop);
  process.once("SIGINT", stop);
} catch {
  await gateway?.stop();
  console.error("无法启动 Hosted 开发服务，请检查端口、开发数据目录和环境变量");
  process.exitCode = 1;
}

import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join, resolve } from "node:path";
import { readConfig } from "../src/hosted/config.mjs";
import { startHosted } from "../src/hosted/main.mjs";
import { assertLegacyExecution, coCraftEnv } from "../src/shared/env.mjs";
import { projectRoot } from "../src/paths.mjs";
import { fakeKey, fakeModel, startFakeLiteLLM } from "./fake-litellm.mjs";

async function devSecret(dataDir) {
  await mkdir(dataDir, { recursive: true, mode: 0o700 });
  const file = join(dataDir, "dev-secret");
  try { await writeFile(file, randomBytes(48).toString("base64url"), { flag: "wx", mode: 0o600 }); }
  catch (error) { if (error.code !== "EEXIST") throw error; }
  return readFile(file, "utf8");
}

const env = coCraftEnv();
let gateway;
try {
  assertLegacyExecution(env);
  const dataDir = resolve(env.COCRAFT_DATA_DIR ?? join(projectRoot, "data-dev"));
  if (!env.COCRAFT_DEFAULT_GATEWAY_URL?.trim()) gateway = await startFakeLiteLLM();
  const config = readConfig({
    ...env, HOST: env.HOST ?? "127.0.0.1",
    COCRAFT_DATA_DIR: dataDir,
    COCRAFT_WEB_DIR: env.COCRAFT_WEB_DIR ?? join(projectRoot, "web/dist-hosted"),
    COCRAFT_SKILLS_DIR: env.COCRAFT_SKILLS_DIR ?? join(projectRoot, "skills"),
    COCRAFT_SECRET: env.COCRAFT_SECRET || await devSecret(dataDir),
    ...(gateway && {
      COCRAFT_DEFAULT_GATEWAY_URL: gateway.baseURL,
      COCRAFT_DEFAULT_GATEWAY_KEY: fakeKey,
      COCRAFT_DEFAULT_CHAT_MODEL: fakeModel,
    }),
  });
  const app = await startHosted({ ...config, showConfiguredSetupCode: true });
  if (gateway) console.log(`开发 LiteLLM 假网关已启动 ${gateway.baseURL}`);
  console.log(`Hosted 开发数据目录 ${dataDir}`);
  let stopping;
  const stop = () => {
    stopping ??= app.stop().finally(() => gateway?.stop()).catch(() => {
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

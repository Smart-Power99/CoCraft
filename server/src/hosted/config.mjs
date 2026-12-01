import { resolve } from "node:path";
import { z } from "zod";
import { parseGatewayURL } from "../shared/litellm.mjs";

const integer = (fallback, min = 0, max = Number.MAX_SAFE_INTEGER) => z
  .string().regex(/^\d+$/).transform(Number).pipe(z.int().min(min).max(max)).default(fallback);
const flag = fallback => z.enum(["0", "1"]).transform(value => value === "1").default(fallback);
const directory = fallback => z.string().trim().min(1).default(fallback);

const common = z.object({
  WE_FAMILY_DATA_DIR: directory("./data"),
});
const environment = common.extend({
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: integer(4318, 0, 65535),
  WE_FAMILY_WEB_DIR: directory("web/dist-hosted"),
  WE_FAMILY_SKILLS_DIR: directory("skills"),
  WE_FAMILY_SECRET: z.string().refine(value => Array.from(value).length >= 32),
  WE_FAMILY_ORIGINS: z.string().default(""),
  WE_FAMILY_TRUST_PROXY: flag(false),
  WE_FAMILY_SETUP_CODE: z.string().trim().default(""),
  WE_FAMILY_DEFAULT_GATEWAY_URL: z.string().trim().default(""),
  WE_FAMILY_DEFAULT_GATEWAY_KEY: z.string().trim().default(""),
  WE_FAMILY_DEFAULT_CHAT_MODEL: z.string().trim().default(""),
  WE_FAMILY_DEFAULT_VISION: flag(false),
  WE_FAMILY_DAILY_LIMIT: integer(30),
  WE_FAMILY_DAILY_TOTAL_LIMIT: integer(0),
  WE_FAMILY_ALLOW_USER_GATEWAY: flag(true),
  WE_FAMILY_ROOM_MAX_MEMBERS: integer(10, 1),
  WE_FAMILY_PRESENCE_TTL_MS: integer(45_000, 1, 2_147_483_647),
  WE_FAMILY_AI_CONCURRENCY: integer(4, 1),
  WE_FAMILY_AUTO_MODEL: z.string().trim().default(""),
  WE_FAMILY_AUTO_REASONING_EFFORT: z.string().trim().pipe(z.enum(["", "low", "medium", "high"])).default(""),
  WE_FAMILY_AUTO_DAILY_LIMIT: integer(150),
  WE_FAMILY_AUTO_IDLE_MS: integer(1_500, 1, 2_147_483_647),
  WE_FAMILY_AUTO_MAX_WAIT_MS: integer(10_000, 1, 2_147_483_647),
  WE_FAMILY_AUTO_BATCH_SIZE: integer(6, 1),
  WE_FAMILY_TIMEZONE: z.string().trim().min(1).default("Asia/Shanghai"),
  WE_FAMILY_STORAGE: z.enum(["local", "s3"]).default("local"),
  WE_FAMILY_UPLOAD_MAX_BYTES: integer(10 * 1024 * 1024, 1),
});
const s3Environment = z.object({
  WE_FAMILY_S3_ENDPOINT: z.string().trim().refine(value => {
    const url = URL.parse(value);
    return url && ["http:", "https:"].includes(url.protocol) && url.pathname === "/"
      && !url.username && !url.password && !/[?#]/.test(value);
  }),
  WE_FAMILY_S3_BUCKET: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  WE_FAMILY_S3_ACCESS_KEY: z.string().trim().regex(/^[A-Za-z0-9_.-]+$/),
  WE_FAMILY_S3_SECRET_KEY: z.string().min(1),
  WE_FAMILY_S3_REGION: z.string().trim().regex(/^[A-Za-z0-9-]+$/).default("us-east-1"),
});

function parseEnv(schema, env) {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const fields = result.error.issues.map(issue => issue.path.join(".")).join("、");
  const detail = result.error.issues.some(issue => issue.path[0] === "WE_FAMILY_SECRET")
    ? "，WE_FAMILY_SECRET 至少需要 32 个字符" : "";
  throw new Error(`环境变量无效或缺失：${fields}${detail}`);
}

export function readDataDir(env = process.env) {
  return resolve(parseEnv(common, env).WE_FAMILY_DATA_DIR);
}

function parseOrigins(value) {
  const origins = new Set();
  const hosts = new Set();
  for (const part of value.split(",")) {
    const origin = part.trim();
    if (!origin) continue;
    try {
      const url = new URL(origin);
      if (!["http:", "https:"].includes(url.protocol) || origin !== url.origin) throw new Error();
      origins.add(origin);
      hosts.add(url.host);
    } catch {
      throw new Error("WE_FAMILY_ORIGINS 必须是用逗号分隔的 HTTP(S) 来源，不能包含路径");
    }
  }
  return { origins, hosts };
}

function defaultGateway(env) {
  let baseURL = env.WE_FAMILY_DEFAULT_GATEWAY_URL;
  if (baseURL) {
    try {
      if (/[?#]/.test(baseURL)) throw new Error();
      baseURL = parseGatewayURL(baseURL, { allowHTTP: () => true });
    } catch {
      throw new Error("WE_FAMILY_DEFAULT_GATEWAY_URL 必须是 HTTP(S) 地址，不能包含凭据、查询参数或片段");
    }
  }
  const apiKey = env.WE_FAMILY_DEFAULT_GATEWAY_KEY;
  const chatModel = env.WE_FAMILY_DEFAULT_CHAT_MODEL;
  return baseURL && apiKey && chatModel ? { baseURL, apiKey, chatModel, vision: env.WE_FAMILY_DEFAULT_VISION } : null;
}

function autoGateway(gateway, model) {
  return gateway && model ? { ...gateway, chatModel: model } : gateway;
}

function storageConfig(driver, env) {
  if (driver === "local") return { driver };
  const vars = parseEnv(s3Environment, env);
  return {
    driver,
    endpoint: new URL(vars.WE_FAMILY_S3_ENDPOINT).origin,
    bucket: vars.WE_FAMILY_S3_BUCKET,
    accessKey: vars.WE_FAMILY_S3_ACCESS_KEY,
    secretKey: vars.WE_FAMILY_S3_SECRET_KEY,
    region: vars.WE_FAMILY_S3_REGION,
  };
}

export function readConfig(env = process.env) {
  const vars = parseEnv(environment, env);
  const timeZone = vars.WE_FAMILY_TIMEZONE;
  try { new Intl.DateTimeFormat("en", { timeZone }); }
  catch { throw new Error("WE_FAMILY_TIMEZONE 需要有效的时区，例如 Asia/Shanghai"); }
  return {
    host: vars.HOST,
    port: vars.PORT,
    dataDir: resolve(vars.WE_FAMILY_DATA_DIR),
    webDir: resolve(vars.WE_FAMILY_WEB_DIR),
    skillsDir: resolve(vars.WE_FAMILY_SKILLS_DIR),
    secret: vars.WE_FAMILY_SECRET,
    ...parseOrigins(vars.WE_FAMILY_ORIGINS),
    trustProxy: vars.WE_FAMILY_TRUST_PROXY,
    setupCode: vars.WE_FAMILY_SETUP_CODE,
    defaultGateway: defaultGateway(vars),
    // 自动整理在后台跑，可以单独换一个更快的模型；不设就用默认对话模型
    autoGateway: autoGateway(defaultGateway(vars), vars.WE_FAMILY_AUTO_MODEL),
    dailyLimit: vars.WE_FAMILY_DAILY_LIMIT,
    dailyTotalLimit: vars.WE_FAMILY_DAILY_TOTAL_LIMIT,
    userGatewayAllowed: vars.WE_FAMILY_ALLOW_USER_GATEWAY,
    roomMaxMembers: vars.WE_FAMILY_ROOM_MAX_MEMBERS,
    presenceTtlMs: vars.WE_FAMILY_PRESENCE_TTL_MS,
    aiConcurrency: vars.WE_FAMILY_AI_CONCURRENCY,
    autoReasoningEffort: vars.WE_FAMILY_AUTO_REASONING_EFFORT,
    autoDailyLimit: vars.WE_FAMILY_AUTO_DAILY_LIMIT,
    autoIdleMs: vars.WE_FAMILY_AUTO_IDLE_MS,
    autoMaxWaitMs: vars.WE_FAMILY_AUTO_MAX_WAIT_MS,
    autoBatchSize: vars.WE_FAMILY_AUTO_BATCH_SIZE,
    timeZone,
    storage: storageConfig(vars.WE_FAMILY_STORAGE, env),
    uploadMaxBytes: vars.WE_FAMILY_UPLOAD_MAX_BYTES,
  };
}

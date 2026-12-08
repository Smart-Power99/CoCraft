import { resolve } from "node:path";
import { z } from "zod";
import { coCraftEnv, harnessEnabled } from "../shared/env.mjs";
import { parseGatewayURL, reasoningEfforts } from "../shared/litellm.mjs";

const integer = (fallback, min = 0, max = Number.MAX_SAFE_INTEGER) => z
  .string().regex(/^\d+$/).transform(Number).pipe(z.int().min(min).max(max)).default(fallback);
const flag = fallback => z.enum(["0", "1"]).transform(value => value === "1").default(fallback);
const directory = fallback => z.string().trim().min(1).default(fallback);
const alternateModels = z.string().max(8192).default("[]").transform((value, ctx) => {
  try { return JSON.parse(value); }
  catch { ctx.addIssue({ code: "custom", message: "必须是 JSON 数组" }); return z.NEVER; }
}).pipe(z.array(z.strictObject({
  chatModel: z.string().trim().min(1).max(180),
  tools: z.boolean().default(false), vision: z.boolean().default(false), structured: z.boolean().default(false),
  contextWindow: z.int().min(1024).max(2_000_000).optional(), reasoningEfforts: reasoningEfforts.default([]),
})).max(8).refine(values => new Set(values.map(model => model.chatModel)).size === values.length));

const common = z.object({
  COCRAFT_DATA_DIR: directory("./data"),
});
const environment = common.extend({
  HOST: z.string().trim().min(1).default("0.0.0.0"),
  PORT: integer(4318, 0, 65535),
  COCRAFT_WEB_DIR: directory("web/dist-hosted"),
  COCRAFT_SKILLS_DIR: directory("skills"),
  COCRAFT_HARNESS_ROOM_OPERATIONS: flag(false),
  COCRAFT_SECRET: z.string().refine(value => Array.from(value).length >= 32),
  COCRAFT_ORIGINS: z.string().default(""),
  COCRAFT_TRUST_PROXY: flag(false),
  COCRAFT_SETUP_CODE: z.string().trim().default(""),
  COCRAFT_DEFAULT_GATEWAY_URL: z.string().trim().default(""),
  COCRAFT_DEFAULT_GATEWAY_KEY: z.string().trim().default(""),
  COCRAFT_IMAGE_MODEL: z.string().trim().max(180).default(""),
  COCRAFT_IMAGE_MAX_COUNT: integer(1, 1, 4),
  COCRAFT_IMAGE_EDIT: flag(false),
  COCRAFT_IMAGE_ASYNC_JOBS: flag(false),
  COCRAFT_IMAGE_SIZES: z.string().default("1024x1024"),
  COCRAFT_DEFAULT_CHAT_MODEL: z.string().trim().default(""),
  COCRAFT_DEFAULT_REASONING_EFFORTS: z.string().transform(value => value.split(",").map(level => level.trim()).filter(Boolean))
    .pipe(reasoningEfforts).default([]),
  COCRAFT_DEFAULT_VISION: flag(false),
  COCRAFT_DEFAULT_TOOLS: flag(true),
  COCRAFT_DEFAULT_CONTEXT_WINDOW: integer(undefined, 1024, 2_000_000).optional(),
  COCRAFT_DEFAULT_ALTERNATE_MODELS: alternateModels,
  COCRAFT_DAILY_LIMIT: integer(30),
  COCRAFT_DAILY_TOTAL_LIMIT: integer(0),
  COCRAFT_ALLOW_USER_GATEWAY: flag(true),
  COCRAFT_MCP_ALLOWLIST: z.string().max(32_768).default(""),
  COCRAFT_ROOM_MAX_MEMBERS: integer(10, 1),
  COCRAFT_AI_CONCURRENCY: integer(16, 1),
  COCRAFT_ROOM_AI_CONCURRENCY_MAX: integer(8, 1),
  COCRAFT_TIMEZONE: z.string().trim().min(1).default("Asia/Shanghai"),
  COCRAFT_AUTO_IDLE_MS: integer(1500, 0, 2_147_483_647),
  COCRAFT_AUTO_MAX_WAIT_MS: integer(10_000, 0, 2_147_483_647),
  COCRAFT_AUTO_BATCH_SIZE: integer(6, 1),
  COCRAFT_AUTO_DAILY_LIMIT: integer(150),
  COCRAFT_AUTO_REASONING_EFFORT: z.string().trim().pipe(z.enum(["", "low", "medium", "high"])).default(""),
  COCRAFT_STORAGE: z.enum(["local", "s3"]).default("local"),
  COCRAFT_UPLOAD_MAX_BYTES: integer(10 * 1024 * 1024, 1),
});
const s3Environment = z.object({
  COCRAFT_S3_ENDPOINT: z.string().trim().refine(value => {
    const url = URL.parse(value);
    return url && ["http:", "https:"].includes(url.protocol) && url.pathname === "/"
      && !url.username && !url.password && !/[?#]/.test(value);
  }),
  COCRAFT_S3_BUCKET: z.string().trim().regex(/^[a-z0-9][a-z0-9.-]{1,61}[a-z0-9]$/),
  COCRAFT_S3_ACCESS_KEY: z.string().trim().regex(/^[A-Za-z0-9_.-]+$/),
  COCRAFT_S3_SECRET_KEY: z.string().min(1),
  COCRAFT_S3_REGION: z.string().trim().regex(/^[A-Za-z0-9-]+$/).default("us-east-1"),
});

function parseEnv(schema, env) {
  const result = schema.safeParse(env);
  if (result.success) return result.data;
  const fields = result.error.issues.map(issue => issue.path.join(".")).join("、");
  const detail = result.error.issues.some(issue => issue.path[0] === "COCRAFT_SECRET")
    ? "，COCRAFT_SECRET 至少需要 32 个字符" : "";
  throw new Error(`环境变量无效或缺失：${fields}${detail}`);
}

export function readDataDir(env = process.env) {
  return resolve(parseEnv(common, coCraftEnv(env)).COCRAFT_DATA_DIR);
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
      throw new Error("COCRAFT_ORIGINS 必须是用逗号分隔的 HTTP(S) 来源，不能包含路径");
    }
  }
  return { origins, hosts };
}

function defaultGateway(env) {
  let baseURL = env.COCRAFT_DEFAULT_GATEWAY_URL;
  if (baseURL) {
    try {
      if (/[?#]/.test(baseURL)) throw new Error();
      baseURL = parseGatewayURL(baseURL, { allowHTTP: () => true });
    } catch {
      throw new Error("COCRAFT_DEFAULT_GATEWAY_URL 必须是 HTTP(S) 地址，不能包含凭据、查询参数或片段");
    }
  }
  const apiKey = env.COCRAFT_DEFAULT_GATEWAY_KEY;
  const chatModel = env.COCRAFT_DEFAULT_CHAT_MODEL;
  if (env.COCRAFT_DEFAULT_ALTERNATE_MODELS.some(item => item.chatModel === chatModel)) {
    throw new Error("COCRAFT_DEFAULT_ALTERNATE_MODELS 不能重复配置默认模型");
  }
  return baseURL && apiKey && chatModel
    ? { baseURL, apiKey, chatModel, reasoningEfforts: [...new Set(env.COCRAFT_DEFAULT_REASONING_EFFORTS)], vision: env.COCRAFT_DEFAULT_VISION,
      tools: env.COCRAFT_DEFAULT_TOOLS, contextWindow: env.COCRAFT_DEFAULT_CONTEXT_WINDOW }
    : null;
}

function storageConfig(driver, env) {
  if (driver === "local") return { driver };
  const vars = parseEnv(s3Environment, coCraftEnv(env));
  return {
    driver,
    endpoint: new URL(vars.COCRAFT_S3_ENDPOINT).origin,
    bucket: vars.COCRAFT_S3_BUCKET,
    accessKey: vars.COCRAFT_S3_ACCESS_KEY,
    secretKey: vars.COCRAFT_S3_SECRET_KEY,
    region: vars.COCRAFT_S3_REGION,
  };
}

export function readConfig(env = process.env) {
  const harness = harnessEnabled(env);
  const vars = parseEnv(environment, coCraftEnv(env));
  if (vars.COCRAFT_HARNESS_ROOM_OPERATIONS && !harness) {
    throw new Error("COCRAFT_HARNESS_ROOM_OPERATIONS=1 需要 HARNESS_ENABLED=1");
  }
  const timeZone = vars.COCRAFT_TIMEZONE;
  try { new Intl.DateTimeFormat("en", { timeZone }); }
  catch { throw new Error("COCRAFT_TIMEZONE 需要有效的时区，例如 Asia/Shanghai"); }
  return {
    image: vars.COCRAFT_IMAGE_MODEL ? {
      modelId: vars.COCRAFT_IMAGE_MODEL, maxCount: vars.COCRAFT_IMAGE_MAX_COUNT,
      edit: vars.COCRAFT_IMAGE_EDIT, asyncJobs: vars.COCRAFT_IMAGE_ASYNC_JOBS,
      sizes: z.array(z.string().regex(/^\d{2,5}x\d{2,5}$/)).min(1).max(12).parse(vars.COCRAFT_IMAGE_SIZES.split(",").map(v => v.trim())),
    } : null,
    harnessEnabled: harness,
    harnessRoomOperations: vars.COCRAFT_HARNESS_ROOM_OPERATIONS,
    host: vars.HOST,
    port: vars.PORT,
    dataDir: resolve(vars.COCRAFT_DATA_DIR),
    webDir: resolve(vars.COCRAFT_WEB_DIR),
    skillsDir: resolve(vars.COCRAFT_SKILLS_DIR),
    secret: vars.COCRAFT_SECRET,
    ...parseOrigins(vars.COCRAFT_ORIGINS),
    trustProxy: vars.COCRAFT_TRUST_PROXY,
    setupCode: vars.COCRAFT_SETUP_CODE,
    defaultGateway: defaultGateway(vars),
    dailyLimit: vars.COCRAFT_DAILY_LIMIT,
    dailyTotalLimit: vars.COCRAFT_DAILY_TOTAL_LIMIT,
    userGatewayAllowed: vars.COCRAFT_ALLOW_USER_GATEWAY,
    alternateModels: vars.COCRAFT_DEFAULT_ALTERNATE_MODELS,
    mcpAllowlist: vars.COCRAFT_MCP_ALLOWLIST,
    roomMaxMembers: vars.COCRAFT_ROOM_MAX_MEMBERS,
    aiConcurrency: vars.COCRAFT_AI_CONCURRENCY,
    roomAiConcurrencyMax: vars.COCRAFT_ROOM_AI_CONCURRENCY_MAX,
    timeZone,
    autoIdleMs: vars.COCRAFT_AUTO_IDLE_MS,
    autoMaxWaitMs: vars.COCRAFT_AUTO_MAX_WAIT_MS,
    autoBatchSize: vars.COCRAFT_AUTO_BATCH_SIZE,
    autoDailyLimit: vars.COCRAFT_AUTO_DAILY_LIMIT,
    autoReasoningEffort: vars.COCRAFT_AUTO_REASONING_EFFORT || undefined,
    storage: storageConfig(vars.COCRAFT_STORAGE, env),
    uploadMaxBytes: vars.COCRAFT_UPLOAD_MAX_BYTES,
  };
}

import { readFile } from "node:fs/promises";
import { ConfigError } from "@cocraft/harness";
import { ModelApi, ModelRunOptions, ThinkingLevel } from "@cocraft/protocol";
import Type, { type Static } from "typebox";
import Value from "typebox/value";

const CustomProvider = Type.Object(
  {
    id: Type.String({ pattern: "^[a-z0-9][a-z0-9-]*$" }),
    api: ModelApi,
    baseUrl: Type.String({ minLength: 1 }),
    apiKeyEnv: Type.Optional(Type.String({ pattern: "^[A-Za-z_][A-Za-z0-9_]*$" })),
    models: Type.Array(
      Type.Object(
        {
          id: Type.String({ minLength: 1 }),
          name: Type.Optional(Type.String()),
          contextWindow: Type.Integer({ minimum: 1 }),
          maxTokens: Type.Integer({ minimum: 1 }),
          reasoning: Type.Optional(Type.Boolean()),
          adaptiveThinking: Type.Optional(Type.Boolean()),
          thinkingLevelMap: Type.Optional(
            Type.Partial(
              Type.Record(ThinkingLevel, Type.Union([Type.String({ minLength: 1 }), Type.Null()])),
            ),
          ),
          defaults: Type.Optional(ModelRunOptions),
          input: Type.Optional(
            Type.Array(Type.Union([Type.Literal("text"), Type.Literal("image")])),
          ),
        },
        { additionalProperties: false },
      ),
    ),
  },
  { additionalProperties: false },
);

export const AppConfig = Type.Object(
  {
    systemPrompt: Type.String({ minLength: 1 }),
    defaultModel: Type.String({ minLength: 1 }),
    models: Type.Array(Type.String({ minLength: 1 }), { minItems: 1 }),
    providers: Type.Optional(Type.Array(CustomProvider)),
    /** Same shape as other MCP clients; validated by pi-mcp when connecting. */
    mcpServers: Type.Optional(Type.Record(Type.String(), Type.Unknown())),
  },
  { additionalProperties: false },
);
export type AppConfig = Static<typeof AppConfig>;

export interface ServerEnv {
  databaseUrl: string;
  host: string;
  port: number;
  configPath: string;
  logLevel: string;
}

export function readEnv(env: Record<string, string | undefined>): ServerEnv {
  const databaseUrl = env.DATABASE_URL;
  if (!databaseUrl) throw new ConfigError("DATABASE_URL is required");
  const port = Number(env.PORT ?? "3000");
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new ConfigError(`PORT must be an integer between 0 and 65535, got "${env.PORT}"`);
  }
  return {
    databaseUrl,
    host: env.HOST ?? "127.0.0.1",
    port,
    configPath: env.COCRAFT_CONFIG ?? "cocraft.config.json",
    logLevel: env.LOG_LEVEL ?? "info",
  };
}

export function parseConfig(raw: unknown, source: string): AppConfig {
  if (!Value.Check(AppConfig, raw)) {
    const details = Value.Errors(AppConfig, raw)
      .map((error) => `${error.instancePath || "/"} ${error.message}`)
      .join("; ");
    throw new ConfigError(`Invalid config ${source}: ${details}`);
  }
  return raw;
}

export async function loadConfig(path: string): Promise<AppConfig> {
  let text: string;
  try {
    text = await readFile(path, "utf8");
  } catch (error) {
    throw new ConfigError(`Cannot read config file ${path}`, { cause: error });
  }
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch (error) {
    throw new ConfigError(`Config file ${path} is not valid JSON`, { cause: error });
  }
  return parseConfig(raw, path);
}

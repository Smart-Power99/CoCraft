import { accessForRun } from "./tool-access.ts";
import { workspaceTools } from "./workspace-tools.ts";
import { Extensions } from "./extensions.ts";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { connectMcpServers, RunManager } from "@cocraft/harness";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import pg from "pg";
import { pino } from "pino";
import { buildApp } from "./app.ts";
import { loadConfig, readEnv } from "./config.ts";
import * as schema from "./db/schema.ts";
import { ModelSettings, readSettingsCredentials } from "./model-settings.ts";
import { PostgresStore } from "./db/store.ts";
import { SessionFiles } from "./session-files.ts";

const env = readEnv(process.env);
const logger = pino({ level: env.logLevel });
const config = await loadConfig(env.configPath);

const pool = new pg.Pool({ connectionString: env.databaseUrl, connectionTimeoutMillis: 5_000 });
pool.on("error", (error) => logger.error({ err: error }, "idle PostgreSQL connection lost"));
const db = drizzle(pool, { schema });
await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });

const store = new PostgresStore(db);
const files = new SessionFiles(db);
const modelSettings = await ModelSettings.open(db, config, readSettingsCredentials(process.env));
const mcp = await connectMcpServers(config.mcpServers ?? {}, {
  env: process.env,
  onStderr: (server, chunk) => logger.debug({ server }, chunk.trimEnd()),
  onDisconnect: (server, reason) => logger.warn({ server, reason }, "remote MCP connection lost"),
});
const extensions = new Extensions(
  db,
  readSettingsCredentials(process.env),
  Object.keys(config.mcpServers ?? {}),
  process.env.COCRAFT_MCP_TRUSTED_URLS?.split(",").map((s) => s.trim()),
);
await extensions.load();
const runs = new RunManager({
  resolveSkill: (id) => extensions.resolve(id),
  skillAvailable: (id) => extensions.available(id),
  store,
  gateway: () => modelSettings.gateway,
  tools: mcp.tools,
  toolsForRun: (run, acceptsImages, skillIds) => [
    ...workspaceTools(files, run, acceptsImages, extensions, modelSettings),
    ...(skillIds.some((id) => id.startsWith("mcp-")) ? extensions.tools() : []),
  ],
  systemPrompt: config.systemPrompt,
  onError: (err, context) => logger.error({ err, ...context }, "run error"),
});

const interrupted = await runs.recoverInterruptedRuns(async (actor, run, input) =>
  (await store.ownsActiveRun(actor, run))
    ? accessForRun(
        { store, extensions, sessionFiles: files, tools: mcp.tools },
        actor,
        run.sessionId,
        input,
      )
    : undefined,
);
if (interrupted.length > 0)
  logger.warn({ runIds: interrupted }, "marked interrupted runs as failed");

const web = new URL("../../web/dist/", import.meta.url);
const app = await buildApp({
  auth: db,
  store,
  runs,
  gateway: () => modelSettings.gateway,
  modelSettings,
  extensions,
  sessionFiles: files,
  tools: mcp.tools,
  logger,
  webPath: existsSync(new URL("index.html", web)) ? fileURLToPath(web) : undefined,
});
await app.listen({ host: env.host, port: env.port });
logger.info(
  { models: modelSettings.gateway.list(), tools: mcp.tools.map((tool) => tool.name) },
  "cocraft server ready",
);

let stopping = false;
const stop = async (signal: string) => {
  if (stopping) return;
  stopping = true;
  logger.info({ signal }, "shutting down");
  await runs.shutdown();
  await app.close();
  await extensions.close();
  await mcp.close();
  await pool.end();
};
process.once("SIGINT", () => void stop("SIGINT"));
process.once("SIGTERM", () => void stop("SIGTERM"));

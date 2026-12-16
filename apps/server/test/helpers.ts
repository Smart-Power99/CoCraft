import { fileURLToPath } from "node:url";
import {
  connectMcpServers,
  createModelGateway,
  RunManager,
  type McpTools,
  type ModelGatewayConfig,
} from "@cocraft/harness";
import type { CreateRunBody, Run, RunEvent } from "@cocraft/protocol";
import { PGlite } from "@electric-sql/pglite";
import { fauxProvider } from "@earendil-works/pi-ai";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { afterEach } from "vitest";
import { buildApp } from "../src/app.ts";
import * as schema from "../src/db/schema.ts";
import { PostgresStore } from "../src/db/store.ts";
import { SessionFiles } from "../src/session-files.ts";
import { officeTools } from "../src/office-tools.ts";
import { Extensions } from "../src/extensions.ts";
import { creationTools } from "../src/creation-tools.ts";
import { attachmentTools } from "../src/attachment-tools.ts";

const migrationsFolder = fileURLToPath(new URL("../drizzle", import.meta.url));
export const echoServerPath = fileURLToPath(
  new URL("../../../packages/harness/test/fixtures/echo-mcp-server.mjs", import.meta.url),
);

const cleanups: (() => Promise<void>)[] = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

export async function setup(
  options: {
    auth?: boolean;
    tokensPerSecond?: number;
    mcp?: boolean | Record<string, unknown>;
    office?: boolean;
    trusted?: string[];
    vision?: boolean;
    models?: ModelGatewayConfig;
  } = {},
) {
  const client = new PGlite();
  const db = drizzle(client, { schema });
  await migrate(db, { migrationsFolder });
  const store = new PostgresStore(db);
  const faux = fauxProvider({
    provider: "faux",
    models: [
      { id: "alpha", ...(options.vision ? { input: ["text", "image"] } : {}) },
      { id: "beta" },
    ],
    ...(options.tokensPerSecond ? { tokensPerSecond: options.tokensPerSecond } : {}),
  });
  const gateway = createModelGateway(
    options.models ?? { models: ["faux/alpha", "faux/beta"], defaultModel: "faux/alpha" },
    { extraProviders: [faux.provider] },
  );
  const mcp: McpTools = options.mcp
    ? await connectMcpServers(
        options.mcp === true
          ? { echo: { command: process.execPath, args: [echoServerPath] } }
          : options.mcp,
        { env: process.env },
      )
    : { tools: [], close: async () => {} };
  const files = options.office ? new SessionFiles(db) : undefined;
  const errors: unknown[] = [];
  const extensions = new Extensions(db, { key: Buffer.alloc(32) }, [], options.trusted);
  const runs = new RunManager({
    resolveSkill: (id) => extensions.resolve(id),
    skillAvailable: (id) => extensions.available(id),
    store,
    gateway: () => gateway,
    tools: mcp.tools,
    ...(files
      ? {
          toolsForRun: (run, acceptsImages, skillIds) => [
            ...attachmentTools(files, run.sessionId, acceptsImages),
            ...officeTools(files, run).filter((tool) => extensions.allowTool(tool.name)),
            ...creationTools(files, run).filter((tool) => extensions.allowTool(tool.name)),
            ...(skillIds.some((id) => id.startsWith("mcp-")) ? extensions.tools() : []),
          ],
        }
      : {}),
    systemPrompt: "You are a test assistant.",
    onError: (error) => errors.push(error),
  });
  const app = await buildApp({
    auth: options.auth ? db : "test-only",
    store,
    runs,
    gateway: () => gateway,
    extensions,
    heartbeatMs: 20,
    ...(files ? { sessionFiles: files } : {}),
  });
  cleanups.push(async () => {
    await runs.shutdown();
    await app.close();
    await extensions.close();
    await mcp.close();
    await client.close();
  });

  const createSession = async () => {
    const response = await app.inject({ method: "POST", url: "/sessions", payload: {} });
    return (response.json() as { id: string }).id;
  };
  const startRun = async (sessionId: string, payload: CreateRunBody) =>
    app.inject({ method: "POST", url: `/sessions/${sessionId}/runs`, payload });
  const finishedRun = async (runId: string) => {
    await runs.waitForRun(runId);
    return (await store.getRun(runId)) as Run;
  };

  return {
    db,
    extensions,
    app,
    store,
    runs,
    faux,
    mcp,
    errors,
    createSession,
    startRun,
    finishedRun,
  };
}

export function parseSse(text: string): RunEvent[] {
  return text
    .split("\n\n")
    .map((block) => block.split("\n").find((line) => line.startsWith("data: ")))
    .filter((line): line is string => line !== undefined)
    .map((line) => JSON.parse(line.slice("data: ".length)) as RunEvent);
}

export function expectContiguous(events: RunEvent[], from = 1) {
  return events.every((event, index) => event.seq === from + index);
}

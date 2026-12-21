import { randomBytes } from "node:crypto";
import { fileURLToPath } from "node:url";
import { connectMcpServers, RunManager } from "@cocraft/harness";
import type { ModelConnection, ModelConnectionInput, Run } from "@cocraft/protocol";
import { PGlite } from "@electric-sql/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "drizzle-orm/pglite/migrator";
import { expect, it } from "vitest";
import { buildApp } from "../src/app.ts";
import * as schema from "../src/db/schema.ts";
import { PostgresStore } from "../src/db/store.ts";
import { ModelSettings } from "../src/model-settings.ts";
import { fixtureAnswer, fixtureKey, openWorkbenchUpstream } from "./fixtures/workbench-upstream.ts";
import { parseSse } from "./helpers.ts";

const base = { defaultModel: "openai/gpt-4o-mini", models: ["openai/gpt-4o-mini"] };
const root = "/admin/model-connections";

it("manages encrypted credentials and runs a configured model with remote MCP", async () => {
  const postgres = new PGlite();
  const upstream = await openWorkbenchUpstream();
  const db = drizzle(postgres, { schema });
  const mcp = await connectMcpServers({ fixture: { url: upstream.mcpUrl } }, { env: {} });
  let app: Awaited<ReturnType<typeof buildApp>> | undefined;
  let runs: RunManager | undefined;
  try {
    await migrate(db, { migrationsFolder: fileURLToPath(new URL("../drizzle", import.meta.url)) });
    const credentials = { key: randomBytes(32) };
    let settings = await ModelSettings.open(db, base, credentials);
    const store = new PostgresStore(db);
    const connect = async () => {
      const manager = new RunManager({
        store,
        gateway: () => settings.gateway,
        tools: mcp.tools,
        systemPrompt: "test",
      });
      runs = manager;
      app = await buildApp({
        auth: "test-only",
        store,
        runs: manager,
        gateway: () => settings.gateway,
        modelSettings: settings,
      });
      return app;
    };
    let server = await connect();
    expect((await server.inject({ url: root })).statusCode).toBe(200);
    const connection = {
      api: "openai-completions",
      baseUrl: upstream.baseUrl,
      apiKey: fixtureKey,
      model: {
        id: "fixture-chat",
        name: "工作台模型",
        contextWindow: 1_000_000,
        maxTokens: 1_000_000,
        reasoning: false,
        defaults: {},
      },
    } satisfies ModelConnectionInput;
    const discovery = await server.inject({
      method: "POST",
      url: `${root}/discover`,
      payload: { api: connection.api, baseUrl: connection.baseUrl, apiKey: fixtureKey },
    });
    expect(discovery.json()).toMatchObject({
      models: [
        { id: "fixture-chat", contextWindow: 16384, maxTokens: 8192 },
        { id: "fixture-image", outputModalities: ["image"] },
      ],
    });
    const testConnection = (payload: ModelConnectionInput) =>
      server.inject({ method: "POST", url: `${root}/demo/test`, payload });
    expect(
      (
        await testConnection({
          ...connection,
          model: { ...connection.model, defaults: { maxTokens: 1_000_000 } },
        })
      ).statusCode,
    ).toBe(502);
    expect((await testConnection(connection)).statusCode).toBe(200);

    const saved = await server.inject({
      method: "PUT",
      url: `${root}/demo`,
      payload: connection,
    });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ id: "demo", hasKey: true });
    expect(saved.body).not.toContain(fixtureKey);
    const [stored] = await db.select().from(schema.modelConnections);
    expect(stored?.sealedKey).toBeTruthy();
    expect(stored?.sealedKey).not.toContain(fixtureKey);

    expect(
      (
        await server.inject({
          method: "POST",
          url: `${root}/discover`,
          payload: { id: "demo", api: connection.api, baseUrl: "http://127.0.0.1:1/v1" },
        })
      ).statusCode,
    ).toBe(400);

    await runs?.shutdown();
    await server.close();
    settings = await ModelSettings.open(db, base, credentials);
    server = await connect();
    const available = (await server.inject({ url: "/models" })).json();
    expect(available.models).toEqual(["openai/gpt-4o-mini", "demo/fixture-chat"]);
    expect(available.profiles).toContainEqual(
      expect.objectContaining({
        key: "demo/fixture-chat",
        name: "工作台模型",
        maxTokens: 1_000_000,
        defaults: { maxTokens: 4096 },
      }),
    );

    const workbench = () => server.inject({ url: "/models?scope=workbench" });
    expect((await workbench()).json()).toMatchObject({
      default: "demo/fixture-chat",
      models: ["demo/fixture-chat"],
    });
    const setEnabled = (enabled: boolean) =>
      server.inject({
        method: "PATCH",
        url: root + "/demo",
        payload: { enabled },
      });
    expect((await setEnabled(false)).json()).toMatchObject({ models: [{ enabled: false }] });
    expect((await workbench()).json()).toEqual({
      default: "",
      models: [],
      profiles: [],
      images: [],
    });
    expect((await server.inject({ url: "/models" })).json().models).toEqual(base.models);
    expect((await db.select().from(schema.modelConnections))[0]?.sealedKey).toBe(stored?.sealedKey);
    expect((await setEnabled(true)).json()).toMatchObject({
      models: [{ enabled: true, name: "工作台模型" }],
    });

    const session = (await server.inject({ method: "POST", url: "/sessions", payload: {} })).json()
      .id;
    const run = (
      await server.inject({
        method: "POST",
        url: `/sessions/${session}/runs`,
        payload: { input: "call the tool", model: "demo/fixture-chat" },
      })
    ).json() as Run;
    const replay = await server.inject({ url: `/runs/${run.id}/events` });
    const events = parseSse(replay.body);
    expect(events[0]).toMatchObject({
      type: "run.started",
      data: { options: { maxTokens: 4096 } },
    });
    expect(events.at(-1)).toMatchObject({ type: "run.completed", data: { status: "succeeded" } });
    expect(events.find((event) => event.type === "tool.completed")?.data).toMatchObject({
      text: "工具回声：浏览器验收",
    });
    expect(replay.body).not.toContain(fixtureKey);
    expect(replay.body).toContain(fixtureAnswer);

    const image = await server.inject({
      method: "PUT",
      url: root + "/demo",
      payload: {
        api: connection.api,
        baseUrl: connection.baseUrl,
        model: { id: "fixture-image", name: "图片测试", kind: "image" },
      },
    });
    expect(image.statusCode).toBe(200);
    expect(image.json().models.map((model: { id: string }) => model.id)).toEqual([
      "fixture-chat",
      "fixture-image",
    ]);
    expect((await workbench()).json()).toMatchObject({
      models: ["demo/fixture-chat"],
      images: [{ key: "demo/fixture-image", name: "图片测试" }],
    });
    const displayName = "云端 AI · XyZ / 华东 #1 + 🚀";
    const rename = (name: string) =>
      server.inject({
        method: "PUT",
        url: root + "/demo",
        payload: {
          api: connection.api,
          baseUrl: connection.baseUrl,
          model: connection.model,
          displayName: name,
        },
      });
    expect((await rename("   ")).statusCode).toBe(400);
    expect((await rename(displayName)).json()).toMatchObject({
      id: "demo",
      displayName,
      hasKey: true,
    });
    expect((await workbench()).json()).toMatchObject({
      profiles: [{ key: "demo/fixture-chat", name: "工作台模型", provider: displayName }],
      images: [{ key: "demo/fixture-image", name: "图片测试", provider: displayName }],
    });
    expect((await ModelSettings.open(db, base, credentials)).list()[0]?.displayName).toBe(
      displayName,
    );
    expect((await server.inject({ url: "/guest/catalog" })).json()).toMatchObject({
      models: ["工作台模型"],
      providers: [displayName],
    });
    const setAll = async (enabled: boolean) => {
      const reply = await server.inject({
        method: "PATCH",
        url: root + "/demo",
        payload: { enabled },
      });
      expect(reply.statusCode).toBe(200);
      return (reply.json() as ModelConnection).models.map((model) => model.enabled);
    };
    expect(await setAll(false)).toEqual([false, false]);
    expect((await workbench()).json()).toMatchObject({ models: [], images: [] });
    expect(await setAll(true)).toEqual([true, true]);
    const generate = () =>
      server.inject({
        method: "POST",
        url: "/images/generations",
        payload: { model: "demo/fixture-image", prompt: "a white square" },
      });
    expect((await generate()).json()).toMatchObject({
      src: expect.stringMatching(/^data:image\/png;base64,/),
    });
    expect(
      (
        await server.inject({
          method: "PATCH",
          url: root + "/demo",
          payload: { modelId: "fixture-image", enabled: false },
        })
      ).statusCode,
    ).toBe(200);
    expect((await generate()).statusCode).toBe(400);
    expect((await workbench()).json().models).toEqual(["demo/fixture-chat"]);
    expect(
      (
        await server.inject({
          method: "DELETE",
          url: root + "/demo/models",
          payload: { modelId: "fixture-image" },
        })
      ).statusCode,
    ).toBe(200);
    expect((await server.inject({ url: root })).json().connections[0].models).toHaveLength(1);

    expect((await server.inject({ method: "DELETE", url: `${root}/demo` })).statusCode).toBe(200);
    expect((await server.inject({ url: "/models" })).json().models).toEqual(base.models);
  } finally {
    await runs?.shutdown();
    await app?.close();
    await mcp.close();
    await upstream.close();
    await postgres.close();
  }
}, 12_000);

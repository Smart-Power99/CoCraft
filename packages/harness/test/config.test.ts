import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  ConfigError,
  connectMcpServers,
  createModelGateway,
  UnknownModelError,
} from "../src/index.ts";

const echoServer = fileURLToPath(new URL("./fixtures/echo-mcp-server.mjs", import.meta.url));

describe("model gateway", () => {
  it("enables only listed models and resolves the default", () => {
    const gateway = createModelGateway({
      models: ["openai/gpt-4o-mini"],
      defaultModel: "openai/gpt-4o-mini",
    });
    expect(gateway.resolve().model).toMatchObject({ provider: "openai", id: "gpt-4o-mini" });
    expect(() => gateway.resolve("openai/gpt-4o")).toThrow(UnknownModelError);
  });

  it("registers OpenAI-compatible endpoints from config", () => {
    const gateway = createModelGateway({
      models: ["intranet/qwen3"],
      defaultModel: "intranet/qwen3",
      providers: [
        {
          id: "intranet",
          api: "openai-completions",
          baseUrl: "http://10.0.0.1:4000/v1",
          apiKeyEnv: "INTRANET_API_KEY",
          models: [{ id: "qwen3", contextWindow: 131072, maxTokens: 8192 }],
        },
      ],
    });
    expect(gateway.resolve().model).toMatchObject({
      provider: "intranet",
      id: "qwen3",
      api: "openai-completions",
      baseUrl: "http://10.0.0.1:4000/v1",
    });
  });

  it("rejects unknown, malformed and unlisted default models", () => {
    expect(() =>
      createModelGateway({
        models: ["openai/no-such-model"],
        defaultModel: "openai/no-such-model",
      }),
    ).toThrow(/not known/);
    expect(() => createModelGateway({ models: ["gpt-4o"], defaultModel: "gpt-4o" })).toThrow(
      /provider\/modelId/,
    );
    expect(() =>
      createModelGateway({ models: ["openai/gpt-4o-mini"], defaultModel: "openai/gpt-4o" }),
    ).toThrow(ConfigError);
  });
});

describe("mcp servers", () => {
  it("fails on invalid entries and missing environment variables", async () => {
    await expect(connectMcpServers({ bad: { args: [] } }, { env: {} })).rejects.toThrow(
      ConfigError,
    );
    await expect(
      connectMcpServers(
        {
          remote: { url: "http://127.0.0.1:1/mcp", headers: { Authorization: "Bearer ${TOKEN}" } },
        },
        { env: {} },
      ),
    ).rejects.toThrow(/TOKEN is not set/);
  });

  it("fails when a server cannot start instead of dropping its tools", async () => {
    await expect(
      connectMcpServers({ broken: { command: "/nonexistent/mcp-server" } }, { env: {} }),
    ).rejects.toThrow(/broken/);
  });

  it("skips servers that are explicitly disabled", async () => {
    const mcp = await connectMcpServers(
      {
        echo: { command: process.execPath, args: [echoServer] },
        off: { command: "/nonexistent/mcp-server", enabled: false },
      },
      { env: {} },
    );
    try {
      expect(mcp.tools.map((tool) => tool.name)).toEqual(["mcp__echo__echo"]);
    } finally {
      await mcp.close();
    }
  });
});

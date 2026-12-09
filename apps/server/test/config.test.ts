import { readFile } from "node:fs/promises";
import { ConfigError } from "@cocraft/harness";
import { describe, expect, it } from "vitest";
import { parseConfig, readEnv } from "../src/config.ts";

describe("server config", () => {
  it("accepts the example config", async () => {
    const example = JSON.parse(
      await readFile(new URL("../../../cocraft.config.example.json", import.meta.url), "utf8"),
    );
    expect(parseConfig(example, "example").defaultModel).toBe("deepseek/deepseek-flash");
  });

  it("rejects unknown fields and missing required ones", () => {
    expect(() =>
      parseConfig({ systemPrompt: "x", defaultModel: "a/b", models: ["a/b"], extra: 1 }, "t"),
    ).toThrow(ConfigError);
    expect(() => parseConfig({ defaultModel: "a/b", models: ["a/b"] }, "t")).toThrow(
      /systemPrompt/,
    );
  });

  it("requires DATABASE_URL and a valid port", () => {
    expect(() => readEnv({})).toThrow(/DATABASE_URL/);
    expect(() => readEnv({ DATABASE_URL: "postgres://x", PORT: "abc" })).toThrow(/PORT/);
    expect(readEnv({ DATABASE_URL: "postgres://x" })).toMatchObject({
      host: "127.0.0.1",
      port: 3000,
    });
  });
});

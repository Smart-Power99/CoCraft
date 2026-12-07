import { appendFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { readConfig } from "../src/hosted/config.mjs";
import { startHosted } from "../src/hosted/main.mjs";

const config = readConfig();
const log = (phase, view) => appendFileSync(join(config.dataDir, "m4-hooks.jsonl"), JSON.stringify({ phase, view }) + "\n");
const app = await startHosted(config, console.log, {
  agentHooks: {
    beforeRun(view) { log("beforeRun", view); return { maxOutputTokens: 800 }; },
    beforeModelCall(view) { log("beforeModelCall", view); return { maxOutputTokens: 600 }; },
    afterModelCall(view) { log("afterModelCall", view); },
    beforeToolCall(view) {
      log("beforeToolCall", view);
      return { job: view.args.job === "invalid" ? false : "actual" };
    },
    afterToolCall(view) { log("afterToolCall", view); },
    afterRun(view) { log("afterRun", view); },
  },
  toolsForScope: () => [{
    definition: {
      id: "cocraft.hook_fixture", name: "read_context_fixture", version: 1,
      description: "读取测试资料", risk: "read", source: { kind: "builtin", id: "cocraft.fixture" },
      permissions: ["fixture.read"], inputSchema: z.strictObject({ job: z.string() }),
      outputSchema: z.strictObject({ text: z.string() }), timeoutMs: 1000,
      retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: false,
    },
    available: () => true,
    bind: ({ job }, scope) => job === "actual" ? { kind: "room", id: scope.sessionId, revision: 0 } : null,
    execute: ({ job }) => {
      log("tool", { job });
      return { status: "completed", modelContent: { text: "HOOK_LONG_RESULT".repeat(3100) + "RESULT_END" },
        displayData: { title: "已读取测试资料" }, error: null, artifactRefs: [], usage: null };
    },
  }],
});
process.once("SIGTERM", () => { void app.stop(); });

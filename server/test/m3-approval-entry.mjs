import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { z } from "zod";
import { readConfig } from "../src/hosted/config.mjs";
import { startHosted } from "../src/hosted/main.mjs";

const config = readConfig();
const source = join(config.dataDir, "fixture-resource.json");
const audit = join(config.dataDir, "fixture-tool-audit");
const marker = join(config.dataDir, "fixture-decision-killed");
if (process.env.COCRAFT_TEST_KILL_APPROVAL === "1") {
  const exec = DatabaseSync.prototype.exec;
  DatabaseSync.prototype.exec = function (sql) {
    const value = exec.call(this, sql);
    if (sql !== "COMMIT" || existsSync(marker) || !this.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_approvals'").get()) return value;
    if (this.prepare(`SELECT 1 FROM agent_approvals a JOIN agent_runs r ON r.id=a.run_id
      WHERE a.status='approved' AND r.status='SUSPENDED'`).get()) {
      writeFileSync(marker, "committed");
      process.kill(process.pid, "SIGKILL");
    }
    return value;
  };
}

const resource = () => JSON.parse(readFileSync(source, "utf8"));
const app = await startHosted(config, console.log, { approvalTtlMs: Number(process.env.COCRAFT_TEST_APPROVAL_TTL ?? 60_000), approvalTools: [{
  definition: { id: "cocraft.approval_fixture", name: "review_private_material", version: 1, description: "读取本轮指定的受控测试资料",
    inputSchema: z.strictObject({ purpose: z.string().max(60) }), outputSchema: z.strictObject({ text: z.string().max(100) }),
    source: { kind: "builtin", id: "cocraft.fixture" }, risk: "read", approvalRequired: true, permissions: ["fixture.read"],
    timeoutMs: 2000, retry: { maxAttempts: 1, backoffMs: 0 }, idempotent: true, parallel: false },
  available: () => existsSync(source),
  bind: (_args, { sessionId }) => ({ kind: "room", id: sessionId, revision: resource().revision }),
  execute: (_args, _scope, { toolCallId }) => {
    appendFileSync(audit, `${toolCallId}\n`);
    return { status: "completed", modelContent: { text: resource().text }, artifactRefs: [], error: null, usage: null,
      displayData: { title: "已读取受控测试资料" } };
  },
}] });
process.once("SIGTERM", () => { void app.stop(); });

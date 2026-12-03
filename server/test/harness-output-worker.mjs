import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { connect, newRun } from "./harness-storage-fixtures.mjs";

const db = connect(process.argv[2]);
const source = newRun(); const principal = { actorId: source.actorId };
const repos = createSQLiteRepositories(db, { authorize: access => access.actorId === principal.actorId });
const manager = createRunManager({ runs: repos.runs, authorize: async () => {}, readDefinition: async () => source.definition });
const run = await manager.submit({ input: source.input, definition: source.definition, trigger: source.trigger }, principal);
const service = createRunExecution({ ...repos, authorize: async () => {}, readBudget: async () => ({ modelCalls: 1, outputTokens: 4096 }),
  outputBuffer: { maxBytes: 4096, intervalMs: 5000 },
  execute: async function* (_, c) {
    await c.beforeModel(0);
    yield { type: "text-delta", text: "已".repeat(1400) };
    yield { type: "text-delta", text: "未提交" };
    process.send({ runId: run.id, actorId: principal.actorId });
    await new Promise(() => {});
  },
});
await service.executeRun({ runId: run.id }, principal);

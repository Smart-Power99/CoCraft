import { createRunManager } from "../src/harness/core/run-manager.mjs";
import { createRunExecution } from "../src/harness/core/run-execution.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { createCommittedReader } from "../src/harness/events/committed-reader.mjs";
import { HarnessError } from "../src/harness/core/errors.mjs";
import { connect, newRun } from "./harness-storage-fixtures.mjs";

export function deferred() { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; }
export async function outputFixture(t, execute, options = {}) {
  const db = connect(options.filename); t.after(() => db.close());
  const source = newRun(); const principal = { actorId: source.actorId };
  const repos = createSQLiteRepositories(db, { authorize: access => access.actorId === principal.actorId });
  const manager = createRunManager({ runs: repos.runs, authorize: async () => {}, readDefinition: async () => source.definition });
  const run = await manager.submit({ input: source.input, definition: source.definition, trigger: source.trigger }, principal);
  let allowed = true;
  const authorize = async actor => { if (!allowed || actor.actorId !== principal.actorId) throw new HarnessError("forbidden"); };
  const reader = createCommittedReader({ ...repos, authorize });
  const service = createRunExecution({ ...repos, authorize, readBudget: async () => ({ modelCalls: 2, outputTokens: 8192 }),
    execute, ...options, outputBuffer: options.outputBuffer ?? { intervalMs: 5000, maxBytes: 4096 },
  });
  const changed = deferred();
  db.function("output_changed", () => { changed.resolve(); return 1; });
  db.exec("CREATE TEMP TRIGGER observe_output AFTER INSERT ON agent_events WHEN new.type='message.delta' BEGIN SELECT output_changed(); END;");
  return { db, repos, run, reader, service, principal, changed,
    setAllowed: value => { allowed = value; },
    read: () => reader.read({ runId: run.id }, principal),
    start: () => { const task = service.executeRun({ runId: run.id }, principal); void task.catch(() => {}); return task; },
  };
}

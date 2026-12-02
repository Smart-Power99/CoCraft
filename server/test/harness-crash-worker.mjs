import { DatabaseSync } from "node:sqlite";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { changeTime, eventFor } from "./harness-storage-fixtures.mjs";

const [filename, runId] = process.argv.slice(2);
const db = new DatabaseSync(filename);
db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
const repository = createSQLiteRepositories(db, { authorize: () => true });
db.function("crash_before_commit", () => { process.kill(process.pid, "SIGKILL"); return 0; });
db.exec("CREATE TRIGGER crash_commit AFTER INSERT ON agent_events WHEN NEW.type='run.queued' BEGIN SELECT crash_before_commit(); END;");
const run = await repository.runs.get({ runId });
const next = transitionRun(run, { type: "queue", expectedVersion: run.version }, { now: changeTime });
await repository.runs.commit(next, run.version, eventFor(next, "run.queued", { status: "QUEUED" }));
throw new Error("测试进程未在事务内退出");

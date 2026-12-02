import { DatabaseSync } from "node:sqlite";
import { transitionRun } from "../src/harness/core/state-machine.mjs";
import { createSQLiteRepositories } from "../src/harness/persistence/sqlite.mjs";
import { changeTime, eventFor } from "./harness-storage-fixtures.mjs";

let db, work;
process.on("message", async message => {
  try {
    if (message.type === "init") {
      db = new DatabaseSync(message.filename);
      db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
      const repository = createSQLiteRepositories(db, { authorize: () => true });
      if (message.action === "create") work = () => repository.runs.create(message.run);
      else {
        const current = await repository.runs.get({ runId: message.runId });
        const next = transitionRun(current, { type: message.action, expectedVersion: current.version }, { now: changeTime });
        const type = message.action === "cancel" ? "run.cancelling" : "run.completed";
        const event = eventFor(next, type, { status: next.status });
        work = () => repository.runs.commit(next, current.version, event);
      }
      process.send({ type: "ready", pid: process.pid });
    } else if (message.type === "go") {
      try { process.send({ type: "result", ok: true, value: await work() }); }
      catch (error) { process.send({ type: "result", ok: false, code: error.code }); }
      finally { db.close(); process.disconnect(); }
    }
  } catch (error) {
    process.send({ type: "error", message: error.message });
    db?.close();
    process.disconnect();
  }
});

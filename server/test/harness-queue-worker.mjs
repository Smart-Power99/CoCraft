import { DatabaseSync } from "node:sqlite";
import { createSQLiteQueue } from "../src/harness/persistence/queue.mjs";

let db, queue, input;
process.on("message", message => {
  if (message.type === "init") {
    db = new DatabaseSync(message.filename);
    db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;");
    queue = createSQLiteQueue(db, { authorize: () => true });
    input = { owner: `worker:${process.pid}`, runId: message.runId };
    process.send({ type: "ready" });
  } else if (message.type === "go") {
    try { process.send({ type: "result", lease: queue.claim(input) }); }
    catch (error) { process.send({ type: "result", error: error.code }); }
    finally { db.close(); process.disconnect(); }
  }
});

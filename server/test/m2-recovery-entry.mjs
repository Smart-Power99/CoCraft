import { writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

// This entry is used only by a test child with an isolated data directory.
const point = process.env.COCRAFT_TEST_RECOVERY_POINT;
const marker = join(process.env.COCRAFT_DATA_DIR, "m2-test-commit-kill");
const original = DatabaseSync.prototype.exec;
DatabaseSync.prototype.exec = function (sql) {
  const result = original.call(this, sql);
  if (sql !== "COMMIT" || !point || existsSync(marker)) return result;
  if (!this.prepare("SELECT 1 FROM sqlite_master WHERE name='agent_checkpoints'").get()) return result;
  const row = this.prepare(`SELECT c.data, e.type FROM agent_checkpoints c
    JOIN agent_events e ON e.run_id=c.run_id AND e.seq=c.last_event_seq
    ORDER BY e.rowid DESC LIMIT 1`).get();
  if (!row) return result;
  const checkpoint = JSON.parse(row.data);
  const execution = checkpoint.execution;
  if (!execution) return result;
  const hit = point === "tool-before" ? checkpoint.phase === "executing-tools"
    && execution.loop.tools.some(tool => tool.status === "executing") && execution.loop.tools.every(tool => tool.status !== "completed")
    : point === "partial-tools"
    ? checkpoint.phase === "executing-tools" && execution.loop.tools.filter(tool => tool.status === "completed").length === 1
    : point === "second-after-model" ? checkpoint.phase === "after-model" && execution.loop.modelIndex === 1 && !execution.completion
    : point === "finalize" ? row.type === "step.completed" && Boolean(execution.completion)
      : point === "run-completed" ? row.type === "run.completed" : checkpoint.phase === point;
  if (hit) {
    writeFileSync(marker, checkpoint.runId, { flag: "wx" });
    process.kill(process.pid, "SIGKILL");
  }
  return result;
};

await import("../src/index.mjs");

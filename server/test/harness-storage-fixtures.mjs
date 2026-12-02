import { randomUUID } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { createRun } from "../src/harness/core/run.mjs";
import { migrateHarness } from "../src/harness/persistence/migrations.mjs";

export const initialTime = "2026-12-02T00:00:00.000Z";
export const changeTime = "2026-12-02T00:00:01.000Z";

export function connect(filename = ":memory:") {
  const db = new DatabaseSync(filename);
  db.exec("PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000; PRAGMA journal_mode=WAL;");
  migrateHarness(db);
  return db;
}

export function newRun({ actorId = randomUUID(), sessionId = randomUUID(), clientRequestId = "storage-request", text = "共同建造" } = {}) {
  const run = createRun({ clientRequestId, scope: { sessionId, visibility: "private" }, message: { text } }, {
    id: "storage-chat", version: 1, kind: "chat", systemPrompt: "共同建造", model: { connectionId: "platform-default", modelId: "studio-chat" },
    tools: [], skills: [],
  }, { actorId, trigger: { kind: "chat" } });
  return { ...run, createdAt: initialTime, updatedAt: initialTime };
}

export function eventFor(run, type, payload) {
  return { schemaVersion: 1, id: randomUUID(), runId: run.id, actorId: run.actorId, scope: run.input.scope,
    seq: run.lastEventSeq + 1, timestamp: run.updatedAt, traceId: run.traceId, type, payload };
}

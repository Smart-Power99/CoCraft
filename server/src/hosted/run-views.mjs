import { Run } from "../harness/schemas/contracts.mjs";
import { persistedOutput } from "./harness-runtime.mjs";

export function runView(db, run, message) {
  const saved = persistedOutput(db, message, run);
  return { runId: run.id, sessionId: run.input.scope.sessionId, actorId: run.actorId,
    visibility: run.input.scope.visibility, ...(run.retryOfRunId && { retryOfRunId: run.retryOfRunId }),
    messageId: message.replyTo, aiMessageId: message.id, status: run.status, version: run.version,
    lastEventSeq: run.lastEventSeq, createdAt: run.createdAt, updatedAt: run.updatedAt, text: saved?.text ?? "",
    ...(run.suspension && { waitReason: run.suspension.reason }),
    ...(run.error && { error: { code: run.error.code, message: run.error.userMessage } }),
  };
}

// The Room route has already enforced current membership and private ownership.
export function activeRunViews(db, messages, room) {
  const visibility = room.private_chat ? "private" : "room";
  return db.prepare(`SELECT data FROM agent_runs WHERE session_id=? AND visibility=? AND room_id IS ?
    AND status IN ('CREATED','QUEUED','RUNNING','CANCELLING','SUSPENDED') ORDER BY created_at,id`)
    .all(room.id, visibility, room.private_chat ? null : room.id).flatMap(row => {
      const run = Run.parse(JSON.parse(row.data));
      const message = messages.get(room.id, run.input.clientRequestId);
      return message?.data?.execution === "harness" && !message.purpose
        && message.author?.id === run.actorId && message.replyTo === run.trigger.messageId
        ? [runView(db, run, message)] : [];
    });
}

// A read transaction pins the event watermark, checkpoint and business message to one SQLite snapshot.
export function readSnapshot(db, read) {
  db.exec("BEGIN");
  try {
    const value = read();
    db.exec("COMMIT");
    return value;
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }
}

import { Run, ToolCall } from "../harness/schemas/contracts.mjs";
import { persistedOutput } from "./harness-runtime.mjs";

export function runView(db, run, message, includeTools = false) {
  const saved = persistedOutput(db, message, run);
  return { runId: run.id, sessionId: run.input.scope.sessionId, actorId: run.actorId,
    visibility: run.input.scope.visibility, ...(run.retryOfRunId && { retryOfRunId: run.retryOfRunId }),
    messageId: message.replyTo, aiMessageId: message.id, status: run.status, version: run.version,
    lastEventSeq: run.lastEventSeq, createdAt: run.createdAt, updatedAt: run.updatedAt, text: saved?.text ?? "",
    ...(run.input.scope.visibility === "private" && { toolProgress: db.prepare(
      "SELECT id,status FROM agent_tool_calls WHERE run_id=? ORDER BY created_at,id").all(run.id) }),
    ...(run.suspension && { waitReason: run.suspension.reason }),
    ...(includeTools && run.input.scope.visibility === "private" && run.suspension?.reason === "approval"
      && { approvalId: run.suspension.approvalId }),
    ...(includeTools && run.input.scope.visibility === "private" && run.suspension?.reason === "input"
      && { inputRequestId: run.suspension.requestId }),
    ...(run.error && { error: { code: run.error.code, message: run.error.userMessage } }),
    ...(includeTools && run.input.scope.visibility === "private" && { toolCalls: db.prepare(
      "SELECT data FROM agent_tool_calls WHERE run_id=? ORDER BY created_at,id").all(run.id).map(row => {
      const call = ToolCall.parse(JSON.parse(row.data));
      return { id: call.id, name: call.toolName, status: call.status, result: call.result?.view ?? null };
    }) }),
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
      if (!(message?.kind === "ai" && message.data?.execution === "harness"
        && message.author?.id === run.actorId && message.replyTo === run.trigger.messageId
      )) return [];
      const view = runView(db, run, message);
      // Public creation progress is visible; unfinished file contents stay in the version workflow.
      return [{ ...view, ...(!room.private_chat && message.purpose && { text: "", purpose: message.purpose,
        question: messages.get(room.id, message.replyTo)?.text.slice(0, 300) ?? "" }) }];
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

import { Principal } from "../core/runtime.mjs";
import { HarnessError } from "../core/errors.mjs";

const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
const statuses = { COMPLETED: "done", FAILED: "failed", CANCELLED: "stopped" };

function connection(reader, runId) {
  if (!reader || typeof reader.read !== "function" || typeof reader.check !== "function") throw new HarnessError("invalid_input");
  let actorId;
  return async principal => {
    const identity = Principal.safeParse(principal);
    if (!identity.success) throw new HarnessError("invalid_input");
    if (actorId && actorId !== identity.data.actorId) throw new HarnessError("forbidden");
    const snapshot = await reader.read({ runId }, identity.data);
    if (snapshot.projection.messages.length > 1) throw new HarnessError("invalid_input");
    actorId = identity.data.actorId;
    return snapshot;
  };
}
function serializeRead(work) {
  let tail = Promise.resolve();
  return principal => {
    const result = tail.then(() => work(principal));
    tail = result.catch(() => {});
    return result;
  };
}
function body(projection) {
  const message = projection.messages[0];
  return { text: message?.body.text ?? "", reasoning: message?.reasoningSummary ?? "", id: message?.id ?? projection.runId };
}
function suffix(current, previous) {
  if (!current.startsWith(previous)) throw new HarnessError("event_conflict");
  return current.slice(previous.length);
}

/** Map to the existing Hosted DTO/SSE, using a real domain projection for message id/rev/stopper.
 * projectMessage must persist terminal state idempotently and return its actual business rev.
 * The Run seq is returned separately and must never become a Room SSE id. */
export function createHostedRunAdapter({ reader, runId, messageId, projectMessage }) {
  if (typeof projectMessage !== "function" || typeof messageId !== "string") throw new HarnessError("invalid_input");
  const read = connection(reader, runId);
  let previous, cursor = -1, previousStatus, streamText = true;
  return {
    read: serializeRead(async principal => {
      const { run, projection } = await read(principal);
      const output = body(projection);
      if (projection.afterSeq === cursor) return { afterSeq: cursor, frames: [] };
      const frames = [];
      const final = terminal.has(projection.status);
      if (previous && final && previousStatus === projection.status && previous.text === output.text && previous.reasoning === output.reasoning) {
        cursor = projection.afterSeq;
        return { afterSeq: cursor, frames };
      }
      if (!previous || final) {
        const record = await projectMessage({ run, projection, messageId });
        if (!record || record.id !== messageId || record.roomId !== run.input.scope.sessionId || record.kind !== "ai"
          || !Number.isSafeInteger(record.rev) || record.rev < 0 || record.status !== (statuses[projection.status] ?? "streaming")
          || (final && (record.text !== output.text || record.reasoning !== output.reasoning))) throw new HarnessError("invalid_input");
        if (final && projection.error && (record.error?.code !== projection.error.code || record.error?.message !== projection.error.userMessage)) throw new HarnessError("invalid_input");
        if (projection.status === "CANCELLED" && projection.cancelledBy && record.stoppedBy?.id !== projection.cancelledBy) throw new HarnessError("invalid_input");
        streamText = !record.purpose;
        frames.push({ event: "message", data: record, id: record.rev });
        if (!final && streamText && (output.text || output.reasoning)) frames.push({ event: "snapshot", data: { id: messageId, text: output.text, reasoning: output.reasoning } });
      } else {
        const text = suffix(output.text, previous.text), reasoning = suffix(output.reasoning, previous.reasoning);
        if (text && streamText) frames.push({ event: "delta", data: { id: messageId, text } });
        if (reasoning && streamText) frames.push({ event: "reasoning", data: { id: messageId, text: reasoning } });
      }
      await reader.check({ runId }, principal);
      cursor = projection.afterSeq; previous = output; previousStatus = projection.status;
      return { afterSeq: cursor, frames };
    }),
  };
}

/** Local/assistant-ui uses AI SDK UIMessage chunks; private tool/protocol fields are never copied.
 * A fresh connection starts a fresh SDK message stream containing the committed prefix. */
export function createUIMessageRunAdapter({ reader, runId }) {
  const read = connection(reader, runId);
  let previous = "", started = false, ended = false, cursor = -1;
  return {
    read: serializeRead(async principal => {
      const { projection } = await read(principal);
      const output = body(projection);
      if (projection.afterSeq === cursor) return { afterSeq: cursor, chunks: [] };
      if (ended) { cursor = projection.afterSeq; return { afterSeq: cursor, chunks: [] }; }
      /** @type {import('ai').UIMessageChunk[]} */
      const chunks = [];
      if ((projection.messages.length || terminal.has(projection.status)) && !started) {
        chunks.push({ type: "start", messageId: output.id }, { type: "text-start", id: output.id });
      }
      const text = suffix(output.text, previous);
      if (text) chunks.push({ type: "text-delta", id: output.id, delta: text });
      if (terminal.has(projection.status)) {
        chunks.push({ type: "text-end", id: output.id });
        if (projection.status === "COMPLETED") chunks.push({ type: "finish", finishReason: "stop" });
        else if (projection.status === "CANCELLED") chunks.push({ type: "abort" });
        else chunks.push({ type: "error", errorText: projection.error.userMessage });
      }
      await reader.check({ runId }, principal);
      started ||= projection.messages.length > 0 || terminal.has(projection.status);
      ended = terminal.has(projection.status); previous = output.text; cursor = projection.afterSeq;
      /** @type {import('ai').UIMessageStreamOutcome | undefined} */
      const outcome = !ended ? undefined : projection.status === "COMPLETED" ? { status: "completed" }
        : projection.status === "CANCELLED" ? { status: "aborted" } : { status: "failed" };
      return { afterSeq: cursor, chunks, ...(outcome && { outcome }) };
    }),
  };
}

/** AI SDK 7 requires an explicit operation outcome in addition to wire chunks.
 * @param {import('ai').UIMessageStreamWriterWithOutcome<import('ai').UIMessage>} writer
 * @param {{chunks: import('ai').UIMessageChunk[], outcome?: import('ai').UIMessageStreamOutcome}} batch */
export function writeUIMessageBatch(writer, batch) {
  for (const chunk of batch.chunks) writer.write(chunk);
  if (batch.outcome) writer.setOutcome(batch.outcome);
}

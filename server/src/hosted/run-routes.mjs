import { z } from "zod";
import { json, HttpError } from "../shared/http.mjs";
import { postInput } from "./ai.mjs";
import { fail } from "./http.mjs";
import { publicRoomMessage } from "./room-view.mjs";
import { requireWriter } from "./rooms.mjs";
import { activeRunViews, readSnapshot, runView } from "./run-views.mjs";
import { Run } from "../harness/schemas/contracts.mjs";
import { HarnessError } from "../harness/core/errors.mjs";
import { transitionRun } from "../harness/core/state-machine.mjs";
import { createSQLiteRepositories } from "../harness/persistence/sqlite.mjs";

const submit = postInput.extend({ sessionId: z.uuid(), editMessageId: z.uuid().optional() }).strict();
const empty = z.strictObject({});
const terminal = new Set(["COMPLETED", "FAILED", "CANCELLED"]);
function integer(raw, min = 0, max = Number.MAX_SAFE_INTEGER) {
  if (!/^\d+$/.test(raw) || !Number.isSafeInteger(Number(raw)) || Number(raw) < min || Number(raw) > max) fail("invalid_input");
  return Number(raw);
}
function eventView(event) {
  let payload = {};
  const p = event.payload;
  // A cursor frame is retained even for private/internal events: seq never acquires gaps.
  if (event.type.startsWith("run.")) payload = { status: p.status,
    ...(p.cancelledBy && { cancelledBy: p.cancelledBy }),
    ...(p.suspension && { waitReason: p.suspension.reason }),
    ...(p.error && { error: { code: p.error.code, message: p.error.userMessage } }) };
  if (event.type === "message.started") payload = { messageId: p.messageId };
  if (event.type === "message.delta" && p.field === "text") payload = { messageId: p.messageId, field: "text", text: p.text };
  if (event.type === "message.completed") payload = { messageId: p.messageId, text: p.message.text };
  return { id: event.id, runId: event.runId, seq: event.seq, timestamp: event.timestamp,
    type: Object.keys(payload).length ? event.type : "cursor", payload };
}

export function createRunRoutes({ db, config, rooms, messages, ai, signal }) {
  const connections = new Map();
  return async function route({ path, url, req, res, body, authenticate }) {
    if (!config.harnessEnabled) fail("not_found");
    const identity = () => authenticate().user;
    function access(id, cancel = false, user = identity()) {
      const row = db.prepare("SELECT data FROM agent_runs WHERE id=?").get(id);
      if (!row) fail("not_found");
      const run = Run.parse(JSON.parse(row.data));
      const room = rooms.requireMember(run.input.scope.sessionId, user.id);
      if (run.input.scope.visibility !== (room.private_chat ? "private" : "room")
        || run.input.scope.roomId !== (room.private_chat ? undefined : room.id)) fail("not_found");
      const message = messages.get(room.id, run.input.clientRequestId);
      if (message?.data?.execution !== "harness" || message.author?.id !== run.actorId) fail("not_found");
      if (cancel) {
        requireWriter(room);
        if (user.id !== run.actorId && room.role !== "owner") fail("forbidden");
      }
      return { run, room, user, message };
    }
    const view = ({ run, message }) => runView(db, run, message);
    try {
      if (path === "/api/agent/runs") {
        if (req.method === "POST") {
          const { sessionId, ...input } = await body(submit);
          const user = identity();
          const result = await ai.submitRun(rooms.requireMember(sessionId, user.id), user, input);
          const { room } = access(result.runId);
          if (!room.private_chat) {
            result.message = publicRoomMessage(result.message);
            result.aiMessage = publicRoomMessage(result.aiMessage);
          }
          return json(res, result.duplicate ? 200 : 202, result);
        }
        if (req.method === "GET") {
          const sessionId = url.searchParams.get("sessionId");
          if (!z.uuid().safeParse(sessionId).success) fail("invalid_input");
          const room = rooms.requireMember(sessionId, identity().id);
          if (url.searchParams.get("active") === "1") return json(res, 200, { runs: readSnapshot(db, () => activeRunViews(db, messages, room)), nextBefore: null });
          const limit = integer(url.searchParams.get("limit") ?? "50", 1, 100);
          // Keyset pagination avoids dropping equal-timestamp submissions.
          const before = url.searchParams.get("before");
          if (before && !z.uuid().safeParse(before).success) fail("invalid_input");
          const cursor = before ? access(before).run : null;
          if (cursor && cursor.input.scope.sessionId !== sessionId) fail("invalid_input");
          const rows = db.prepare(`SELECT id FROM agent_runs WHERE session_id=?
            AND (? IS NULL OR (created_at,id)<(?,?)) ORDER BY created_at DESC,id DESC LIMIT ?`)
            .all(sessionId, before, cursor?.createdAt ?? null, before, limit);
          return json(res, 200, { runs: rows.map(row => view(access(row.id))), nextBefore: rows.length === limit ? rows.at(-1).id : null });
        }
      }
      const match = path.match(/^\/api\/agent\/runs\/([^/]+)(?:\/(cancel|events))?$/);
      if (!match) fail("not_found");
      const [, runId, action] = match;
      if (!z.uuid().safeParse(runId).success) fail("invalid_input");
      if (!action && req.method === "GET") {
        const user = identity();
        return json(res, 200, { run: readSnapshot(db, () => view(access(runId, false, user))) });
      }
      if (action === "cancel" && req.method === "POST") {
        await body(empty);
        // Re-evaluate auth and CAS on every retry. Cancellation never claims a worker lease.
        for (let n = 0; n < 16; n++) {
          const { run, user, message } = access(runId, true);
          if (terminal.has(run.status) || run.status === "CANCELLING") return json(res, 202, { run: view(access(runId)) });
          const repo = createSQLiteRepositories(db, { authorize: () => {
            try { access(runId, true); return true; }
            catch (error) {
              if (error.status === 404) throw new HarnessError("not_found");
              if ([401, 403].includes(error.status)) throw new HarnessError("forbidden");
              throw error;
            }
          } });
          const next = transitionRun(run, { type: "cancel", expectedVersion: run.version }, { now: new Date().toISOString() });
          try {
            await repo.runs.commit(next, run.version, { schemaVersion: 1, id: crypto.randomUUID(), runId,
              actorId: run.actorId, scope: run.input.scope, traceId: run.traceId, seq: run.lastEventSeq + 1,
              timestamp: next.updatedAt, type: next.status === "CANCELLED" ? "run.cancelled" : "run.cancelling",
              payload: { status: next.status, cancelledBy: user.id } });
            ai.wakeRun(message.id);
            return json(res, 202, { run: view(access(runId)) });
          } catch (error) { if (error.code !== "conflict" || n === 15) throw error; }
        }
      }
      if (action === "events" && req.method === "GET") {
        let after = integer(req.headers["last-event-id"] ?? url.searchParams.get("after") ?? "0");
        const initial = access(runId);
        const floor = db.prepare("SELECT min(seq) AS seq FROM agent_events WHERE run_id=?");
        const range = db.prepare("SELECT count(*) AS remaining FROM agent_events WHERE run_id=? AND seq>? AND seq<=?");
        const select = db.prepare("SELECT data FROM agent_events WHERE run_id=? AND seq>? AND seq<=? ORDER BY seq LIMIT 100");
        const needsSnapshot = (cursor, last) => {
          if (cursor >= last) return cursor > last;
          const oldest = floor.get(runId).seq;
          return (oldest > 1 && cursor < oldest) || range.get(runId, cursor, last).remaining !== last - cursor;
        };
        // The same durable cursor query serves history and live polling, without a hand-off gap.
        const actorId = initial.user.id;
        if ((connections.get(actorId) ?? 0) >= 6) fail("rate_limited");
        connections.set(actorId, (connections.get(actorId) ?? 0) + 1);
        let timer, stopped = false;
        const close = () => {
          if (stopped) return;
          stopped = true;
          const count = connections.get(actorId) - 1;
          if (count) connections.set(actorId, count); else connections.delete(actorId);
          clearTimeout(timer); signal.removeEventListener("abort", close);
          if (!res.writableEnded) res.end();
        };
        res.on("close", close);
        signal.addEventListener("abort", close, { once: true });
        res.writeHead(200, { "Content-Type": "text/event-stream; charset=utf-8", "X-Accel-Buffering": "no", Connection: "keep-alive" });
        res.write("retry: 1000\n\n");
        function reset() {
          res.write(`event: resync-required\ndata: ${JSON.stringify({ after, code: "event_history_unavailable" })}\n\n`);
          close();
        }
        let first = true;
        let heartbeat = Date.now();
        function poll() {
          if (stopped || signal.aborted) return close();
          try {
            const { run, batch, resetRequired } = readSnapshot(db, () => {
              const { run } = access(runId);
              if (first && needsSnapshot(after, run.lastEventSeq)) return { run, resetRequired: true };
              return { run, batch: select.all(runId, after, run.lastEventSeq).map(row => JSON.parse(row.data)) };
            });
            first = false;
            if (resetRequired || (!batch.length && after < run.lastEventSeq)
              || batch.some((event, index) => event.seq !== after + index + 1)) return reset();
            for (const event of batch) {
              const frame = `id: ${event.seq}\nevent: run-event\ndata: ${JSON.stringify(eventView(event))}\n\n`;
              if (res.writableNeedDrain && res.writableLength + Buffer.byteLength(frame) > 256 * 1024) { res.destroy(); return close(); }
              res.write(frame);
              after = event.seq;
            }
            if (Date.now() - heartbeat >= 15_000) {
              heartbeat = Date.now();
              res.write(": ping\n\n");
            }
            if (terminal.has(run.status) && after === run.lastEventSeq) return close();
            timer = setTimeout(poll, 50);
          } catch (error) {
            if (![401, 403, 404].includes(error.status)) return reset();
            close();
          }
        }
        poll();
        return;
      }
      fail("not_found");
    } catch (error) {
      if (!(error instanceof HarnessError)) throw error;
      throw new HttpError({ forbidden: 403, not_found: 404, invalid_input: 400, conflict: 409, resume_not_ready: 409, storage_busy: 503 }[error.code] ?? 500,
        error.userMessage, error.code);
    }
  };
}

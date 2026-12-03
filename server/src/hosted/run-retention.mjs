import { transaction } from "./db.mjs";

// Keep the latest terminal snapshot and its anchor event. Never prune active work or unresolved external effects.
export function compactRunHistory(db, { before, limit = 100 }) {
  if (!Number.isFinite(Date.parse(before)) || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw new Error("无效的保留范围");
  const cutoff = new Date(before).toISOString();
  return transaction(db, () => {
    const candidates = db.prepare(`SELECT r.id, c.version, c.last_event_seq AS anchor
      FROM agent_runs r JOIN messages m ON m.id=r.client_request_id AND m.room_id=r.session_id
      JOIN agent_checkpoints c ON c.run_id=r.id AND c.last_event_seq=r.last_event_seq
        AND c.version=(SELECT max(version) FROM agent_checkpoints WHERE run_id=r.id)
      WHERE r.status IN ('COMPLETED','FAILED','CANCELLED') AND r.updated_at<? AND m.status IN ('done','failed','stopped')
        AND NOT EXISTS (SELECT 1 FROM agent_tool_calls t WHERE t.run_id=r.id AND t.status IN ('RUNNING','UNKNOWN'))
        AND EXISTS (SELECT 1 FROM agent_events e WHERE e.run_id=r.id AND e.seq<c.last_event_seq)
      ORDER BY r.updated_at,r.id LIMIT ?`).all(cutoff, limit);
    const dropCheckpoints = db.prepare("DELETE FROM agent_checkpoints WHERE run_id=? AND version<?");
    const dropEvents = db.prepare("DELETE FROM agent_events WHERE run_id=? AND seq<?");
    let checkpoints = 0, events = 0;
    for (const row of candidates) {
      checkpoints += Number(dropCheckpoints.run(row.id, row.version).changes);
      events += Number(dropEvents.run(row.id, row.anchor).changes);
    }
    return { runs: candidates.length, checkpoints, events };
  });
}

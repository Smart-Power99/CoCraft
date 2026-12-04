import { z } from "zod";
import { transaction } from "../../shared/sqlite-transaction.mjs";
import { Run } from "../schemas/contracts.mjs";
import { authorizeRun } from "../core/persistence-policy.mjs";
import { HarnessError } from "../core/errors.mjs";

const claimInput = z.strictObject({ checkpointVersion: z.int().min(1).optional(), owner: z.string().min(1).max(128), runId: z.uuid().optional(),
  leaseMs: z.int().min(100).max(300_000).default(15_000) });
const settlementInput = claimInput.omit({ checkpointVersion: true }).extend({ runId: z.uuid(), expectedVersion: z.int().min(0) });
const leaseInput = z.strictObject({ runId: z.uuid(), owner: z.string().min(1).max(128), fencingToken: z.int().min(1) });
const view = row => row && ({ runId: row.run_id, queuedAt: row.queued_at, priority: row.priority,
  attempt: row.attempt, owner: row.lease_owner, leaseUntil: row.lease_until, fencingToken: row.fencing_token });
const parse = (schema, raw) => {
  const result = schema.safeParse(raw);
  if (!result.success) throw new HarnessError("invalid_input");
  return result.data;
};

// Check within the same write transaction as any effect owned by a worker.
export function ownsLease(db, runId, lease) {
  const row = db.prepare("SELECT lease_owner,lease_until,fencing_token FROM agent_run_queue WHERE run_id=?").get(runId);
  return Boolean(row && lease?.runId === runId && lease.owner === row.lease_owner
    && lease.fencingToken === row.fencing_token && row.lease_until > Date.now());
}

// Same local SQLite file/transaction as Run admission. No model work under the write lock.
export function createSQLiteQueue(db, { authorize }) {
  if (typeof authorize !== "function") throw new HarnessError("invalid_input");
  const read = db.prepare("SELECT * FROM agent_run_queue WHERE run_id=?");
  function permit(id, action) {
    const row = db.prepare("SELECT data FROM agent_runs WHERE id=?").get(id);
    if (!row) throw new HarnessError("not_found");
    authorizeRun(authorize, action, Run.parse(JSON.parse(row.data)));
  }
  return {
    get(runId) { permit(runId, "read"); return view(read.get(runId)) ?? null; },
    claim(raw, limits) {
      const { owner, runId, leaseMs, checkpointVersion } = parse(claimInput, raw);
      if (checkpointVersion && !runId) throw new HarnessError("invalid_input");
      return transaction(db, () => {
        const now = Date.now();
        const row = checkpointVersion
          ? db.prepare(`SELECT q.* FROM agent_run_queue q JOIN agent_runs r ON r.id=q.run_id
              JOIN agent_checkpoints c ON c.run_id=r.id AND c.last_event_seq=r.last_event_seq
              WHERE q.run_id=? AND q.lease_until<=? AND r.status='RUNNING' AND c.version=?
                AND json_type(c.data,'$.execution')='object'
                AND json_extract(c.data,'$.phase') IN ('before-model','after-model','executing-tools','after-tools')
                AND (json_extract(c.data,'$.execution.loop.requiresLiveProtocol') IS NOT 1
                  OR json_type(c.data,'$.execution.completion')='object')`)
            .get(runId, now, checkpointVersion)
          : db.prepare(`SELECT q.* FROM agent_run_queue q JOIN agent_runs r ON r.id=q.run_id
              WHERE r.status='QUEUED' AND (q.lease_until IS NULL OR q.lease_until<=?)
              AND (? IS NULL OR q.run_id=?) ORDER BY q.priority DESC,q.queued_at,q.run_id LIMIT 1`).get(now, runId ?? null, runId ?? null);
        if (!row) return null;
        permit(row.run_id, "commit");
        if (limits) {
          const counts = db.prepare(`SELECT count(*) AS total,
              count(*) FILTER (WHERE r.session_id=target.session_id) AS room,
              count(*) FILTER (WHERE r.actor_id=target.actor_id) AS user
            FROM agent_run_queue q JOIN agent_runs r ON r.id=q.run_id
            JOIN agent_runs target ON target.id=?
            WHERE q.lease_until>? AND r.status IN ('QUEUED','RUNNING','CANCELLING')`).get(row.run_id, now);
          if (counts.total >= limits.global || counts.room >= limits.room || counts.user >= limits.user) return null;
        }
        return view(db.prepare(`UPDATE agent_run_queue SET attempt=attempt+1,lease_owner=?,lease_until=?,
          fencing_token=fencing_token+1 WHERE run_id=? RETURNING *`).get(owner, now + leaseMs, row.run_id));
      });
    },
    claimInterrupted(raw) {
      const { owner, runId, leaseMs, expectedVersion } = parse(settlementInput, raw);
      return transaction(db, () => {
        const now = Date.now();
        const row = db.prepare(`SELECT q.* FROM agent_run_queue q JOIN agent_runs r ON r.id=q.run_id
          WHERE q.run_id=? AND (q.lease_until<=? OR (q.lease_until IS NULL AND q.attempt>0 AND r.status='QUEUED'))
            AND r.version=? AND r.status IN ('QUEUED','RUNNING','CANCELLING')`).get(runId, now, expectedVersion);
        if (!row) return null;
        permit(runId, "commit");
        return { ...view(db.prepare(`UPDATE agent_run_queue SET lease_owner=?,lease_until=?,fencing_token=fencing_token+1
          WHERE run_id=? RETURNING *`).get(owner, now + leaseMs, runId)), settlement: true };
      });
    },
    renew(raw, leaseMs = 15_000) {
      const held = parse(leaseInput, raw);
      parse(claimInput, { owner: held.owner, leaseMs });
      return transaction(db, () => {
        permit(held.runId, "commit");
        const now = Date.now();
        const row = db.prepare(`UPDATE agent_run_queue SET lease_until=? WHERE run_id=? AND lease_owner=?
          AND fencing_token=? AND lease_until>? AND EXISTS (SELECT 1 FROM agent_runs WHERE id=run_id
          AND status IN ('QUEUED','RUNNING','CANCELLING')) RETURNING *`)
          .get(now + leaseMs, held.runId, held.owner, held.fencingToken, now);
        if (!row) throw new HarnessError("conflict");
        return view(row);
      });
    },
  };
}

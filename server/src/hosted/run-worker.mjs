import { HarnessError } from "../harness/core/errors.mjs";
import { roomAiSettings } from "./rooms.mjs";

const runUserConcurrency = 2;

export function createRunWorker({ config, legacyCount }) {
  const waiting = new Map();
  const running = new Map();
  const lastServed = new Map();
  let turn = 0;
  let drainScheduled = false;
  let closed = false;

  function wake() {
    if (closed || drainScheduled) return;
    drainScheduled = true;
    queueMicrotask(drain);
  }

  function drain() {
    drainScheduled = false;
    if (closed) return;
    const fairOrder = job => lastServed.get(job.actorId) ?? 0;
    const blocked = new Set();
    for (;;) {
      const job = [...waiting.values()].filter(item => !blocked.has(item.runId))
        .sort((a, b) => fairOrder(a) - fairOrder(b) || a.order - b.order)[0];
      if (!job) break;
      blocked.add(job.runId);
      try {
        if (!job.isPending()) {
          waiting.delete(job.runId);
          job.ready.resolve(null);
          continue;
        }
        const { roomId, actorId } = job;
        const room = job.authorize();
        const active = [...running.values()];
        const roomLimit = roomAiSettings(room, config.roomAiConcurrencyMax).aiConcurrency;
        // Earlier requests in a private session stay ahead even when fairness reorders users.
        if (room.private_chat && [...waiting.values()].some(other => other.roomId === roomId && other.order < job.order)) continue;
        if (active.length + legacyCount() >= config.aiConcurrency
          || active.filter(x => x.roomId === roomId).length + legacyCount(roomId) >= roomLimit
          || active.filter(x => x.actorId === actorId).length >= runUserConcurrency) continue;
        const lease = job.claim({
          global: config.aiConcurrency - legacyCount(), room: roomLimit - legacyCount(roomId), user: runUserConcurrency,
        });
        if (!lease) continue;
        waiting.delete(job.runId);
        running.set(job.runId, job);
        lastServed.set(actorId, ++turn);
        job.ready.resolve(lease);
      } catch (error) {
        // SQLite can be briefly locked by another connection. Keep the queued task for the next wake.
        if ([5, 6].includes(error.errcode & 255)) continue;
        waiting.delete(job.runId);
        job.ready.reject(error);
      }
    }
    const activeActors = new Set([...waiting.values(), ...running.values()].map(job => job.actorId));
    for (const actorId of lastServed.keys()) if (!activeActors.has(actorId)) lastServed.delete(actorId);
  }

  // Also observe changes made through a different SQLite connection or room setting.
  const timer = setInterval(wake, 100);
  timer.unref();
  return {
    wake,
    wait(job) {
      if (closed) throw new HarnessError("interrupted");
      const ready = Promise.withResolvers();
      waiting.set(job.runId, { ...job, ready });
      wake();
      return ready.promise;
    },
    release(runId) { running.delete(runId); wake(); },
    close() {
      closed = true;
      clearInterval(timer);
      for (const job of waiting.values()) job.ready.reject(new HarnessError("interrupted"));
      waiting.clear();
    },
  };
}

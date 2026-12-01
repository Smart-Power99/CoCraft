import { now } from "../db.mjs";
import { rateLimit } from "../limits.mjs";

export function createPresence({ rooms, events, signal, ttlMs = 45_000 }) {
  const takeUpdate = rateLimit(2, 1000);
  const byRoom = new Map();
  signal.addEventListener("abort", () => {
    for (const records of byRoom.values()) {
      for (const { timer } of records.values()) clearTimeout(timer);
    }
    byRoom.clear();
  }, { once: true });

  return {
    update(roomId, user, input) {
      if (signal.aborted) return;
      const userId = user.id;
      takeUpdate(userId);
      if (!byRoom.has(roomId)) byRoom.set(roomId, new Map());
      const records = byRoom.get(roomId);
      clearTimeout(records.get(userId)?.timer);
      const value = { ...input, userId, name: user.nickname, at: now() };
      const timer = setTimeout(() => {
        records.delete(userId);
        if (records.size === 0) byRoom.delete(roomId);
        events.instant(roomId, "presence", { userId, activity: "gone" });
      }, ttlMs);
      timer.unref();
      records.set(userId, { value, timer });
      events.instant(roomId, "presence", value);
    },
    snapshot(roomId) {
      const records = byRoom.get(roomId);
      if (!records) return [];
      return rooms.members(roomId).flatMap(({ id, name }) => {
        const record = records.get(id);
        return record ? [{ ...record.value, name }] : [];
      });
    },
  };
}

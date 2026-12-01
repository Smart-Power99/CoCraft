// Chat replies, automatic edits and future AI tasks use the same room slots.
export function createAiLocks(limit) {
  const active = new Map();
  const listeners = new Set();

  return {
    has: roomId => active.has(roomId),
    get full() { return active.size >= limit; },
    acquire(roomId) {
      if (active.has(roomId) || active.size >= limit) return null;
      const release = () => {
        if (active.get(roomId) !== release) return;
        active.delete(roomId);
        for (const listener of listeners) listener();
      };
      active.set(roomId, release);
      return release;
    },
    onRelease(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

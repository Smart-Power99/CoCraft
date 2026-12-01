import { fail } from "./http.mjs";

export function rateLimit(limit, duration) {
  const entries = new Map();
  let purgeAt = 0;
  return (...keys) => {
    const now = Date.now();
    if (now >= purgeAt) {
      for (const [key, entry] of entries) if (entry.end <= now) entries.delete(key);
      purgeAt = now + duration;
    }
    const current = keys.map(key => {
      const existing = entries.get(key);
      return existing?.end > now ? existing : { count: 0, end: now + duration };
    });
    if (current.some(entry => entry.count >= limit)) fail("rate_limited");
    keys.forEach((key, index) => {
      const entry = current[index];
      entry.count++;
      entries.set(key, entry);
    });
  };
}

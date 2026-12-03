import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";

export const OutputBufferOptions = z.strictObject({
  intervalMs: z.int().min(1).max(5000).default(80),
  maxBytes: z.int().min(1).max(65_536).default(4096),
});

/** Coalesce output, and advance committed offsets only after the injected transaction succeeds.
 * No observer receives model memory or uncommitted text. */
export function createOutputBuffer({ readOutput, commitDelta, onFailure, options = {}, initial = { text: "", summary: "" } }) {
  const parsed = OutputBufferOptions.safeParse(options);
  if (!parsed.success || typeof readOutput !== "function" || typeof commitDelta !== "function"
    || typeof onFailure !== "function") throw new HarnessError("invalid_input");
  const { intervalMs, maxBytes } = parsed.data;
  const committed = { ...initial };
  let timer, failure, closed = false, tail = Promise.resolve();
  function flush() {
    clearTimeout(timer); timer = undefined;
    const result = tail.then(async () => {
      if (failure) throw failure;
      const output = readOutput();
      for (const [key, field] of [["text", "text"], ["summary", "reasoning-summary"]]) {
        const delta = output[key].slice(committed[key].length);
        if (!delta) continue;
        const snapshot = { ...committed, [key]: output[key] };
        await commitDelta(field, delta, snapshot);
        committed[key] = output[key];
      }
    });
    tail = result.catch(error => { failure ??= error; });
    return result;
  }
  return {
    flush,
    async append() {
      if (failure) throw failure;
      if (closed) throw new HarnessError("invalid_transition");
      const value = readOutput();
      const bytes = new TextEncoder().encode(value.text.slice(committed.text.length) + value.summary.slice(committed.summary.length)).length;
      if (bytes >= maxBytes) return flush();
      timer ??= setTimeout(() => { void flush().catch(onFailure); }, intervalMs);
    },
    async close() { closed = true; clearTimeout(timer); return flush(); },
    stop() { closed = true; clearTimeout(timer); },
    snapshot() { return { ...committed }; },
  };
}

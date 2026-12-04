import { z } from "zod";

const milliseconds = z.int().min(1).max(2_147_483_647);
export const ExecutionLimits = z.strictObject({
  modelTimeoutMs: milliseconds.default(180_000),
  runTimeoutMs: milliseconds.default(300_000),
  cancellationTimeoutMs: milliseconds.default(1000),
  maxSteps: z.int().min(1).max(3).default(2),
  maxOutputChars: z.int().min(1).max(100_000).default(30_000),
  maxOutputTokens: z.int().min(1).max(100_000).default(4096),
});
// A trusted per-Run grant, not token usage, prices or an account-wide quota ledger.
export const ExecutionBudget = z.strictObject({
  modelCalls: z.int().min(0).max(3), outputTokens: z.int().min(0).max(200_000),
});
/** @typedef {z.infer<typeof ExecutionLimits>} ExecutionLimitsValue */

/** @template T @param {Promise<T>} promise @param {AbortSignal} signal @returns {Promise<T>} */
export async function abortable(promise, signal) {
  let onAbort;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      onAbort = () => reject(signal.reason);
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    })]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

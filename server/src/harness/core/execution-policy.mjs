import { z } from "zod";

const milliseconds = z.int().min(1).max(2_147_483_647);
export const ExecutionLimits = z.strictObject({
  modelTimeoutMs: milliseconds.default(180_000),
  runTimeoutMs: milliseconds.default(300_000),
  cancellationTimeoutMs: milliseconds.default(1000),
  maxSteps: z.int().min(1).max(2).default(2),
  maxOutputChars: z.int().min(1).max(100_000).default(30_000),
  maxOutputTokens: z.int().min(1).max(100_000).default(4096),
});
// A trusted per-Run grant, not token usage, prices or an account-wide quota ledger.
export const ExecutionBudget = z.strictObject({
  modelCalls: z.int().min(0).max(2), outputTokens: z.int().min(0).max(200_000),
});
/** @typedef {z.infer<typeof ExecutionLimits>} ExecutionLimitsValue */

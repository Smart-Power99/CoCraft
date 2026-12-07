import { z } from "zod";
import { HarnessError } from "./errors.mjs";

const lifecycle = new Set(["beforeRun", "beforeModelCall", "afterModelCall", "beforeToolCall", "afterToolCall", "afterRun"]);
const outputCap = z.strictObject({ maxOutputTokens: z.int().min(1).max(100_000) });

// Registration is available to trusted startup code. A hook receives a detached, credential-free view.
export function createAgentHooks(registered = {}) {
  const callbacks = new Map(Object.entries(registered));
  if ([...callbacks].some(([name, fn]) => !lifecycle.has(name) || typeof fn !== "function")) throw new HarnessError("invalid_input");
  const call = (phase, view) => callbacks.get(phase)?.(structuredClone(view));
  return {
    async outputLimit(phase, view, ceiling) {
      const change = await call(phase, { ...view, maxOutputTokens: ceiling });
      if (change === undefined) return ceiling;
      const parsed = outputCap.safeParse(change);
      if (!parsed.success || parsed.data.maxOutputTokens > ceiling) throw new HarnessError("invalid_input");
      return parsed.data.maxOutputTokens;
    },
    async toolArguments(view, args) {
      const change = await call("beforeToolCall", { ...view, args });
      if (change === undefined) return args;
      const parsed = z.record(z.string(), z.json()).safeParse(change);
      if (!parsed.success) throw new HarnessError("invalid_input");
      return parsed.data;
    },
    async notify(phase, view) {
      if (await call(phase, view) !== undefined) throw new HarnessError("invalid_input");
    },
  };
}

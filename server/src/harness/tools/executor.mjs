import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { abortable } from "../core/execution-policy.mjs";
import { ToolResult } from "../schemas/contracts.mjs";
import { failedToolResult } from "./results.mjs";
import { ToolDecision } from "./policy.mjs";

/** @typedef {import('./registry.mjs').RegisteredDefinition} Definition */
/** @typedef {import('./registry.mjs').ToolContext} ToolContext */

const jsonArgs = z.record(z.string(), z.json());

async function wait(milliseconds, signal) {
  let timer;
  try { await abortable(new Promise(resolve => { timer = setTimeout(resolve, milliseconds); }), signal); }
  finally { clearTimeout(timer); }
}

/** @param {import('./registry.mjs').RegisteredTool} tool @param {Record<string, unknown>} args @param {ToolContext} context */
async function attempt({ definition, execute }, args, context) {
  const deadline = new AbortController();
  const signal = AbortSignal.any([context.signal, deadline.signal]);
  const timer = setTimeout(() => deadline.abort(new HarnessError("tool_timeout")), definition.timeoutMs);
  try {
    signal.throwIfAborted();
    const raw = await abortable(Promise.resolve(execute(args, { ...context, signal })), signal);
    const envelope = ToolResult.safeParse(raw);
    if (!envelope.success) throw new HarnessError("tool_invalid_output");
    const result = envelope.data;
    if (result.status === "completed") {
      const output = await abortable(definition.outputSchema.safeParseAsync(result.modelContent), signal);
      const validated = output.success && ToolResult.safeParse({ ...result, modelContent: output.data });
      if (!validated || !validated.success) throw new HarnessError("tool_invalid_output");
      return validated.data;
    }
    result.error = new HarnessError(result.error.code).toJSON();
    return result;
  } catch (error) {
    context.signal.throwIfAborted();
    if (definition.risk !== "read") return failedToolResult("unknown", new HarnessError("tool_result_unknown"));
    return failedToolResult("failed", error instanceof HarnessError ? error : new HarnessError("tool_error"));
  } finally { clearTimeout(timer); }
}

/** @param {ReadonlyMap<string, import('./registry.mjs').RegisteredTool>} discovered */
export function createToolExecutor(discovered) {
  const tools = new Map(discovered);
  async function prepare(name, input, invalidCode) {
    const entry = tools.get(name);
    if (!entry) throw new HarnessError("forbidden");
    const parsed = await entry.definition.inputSchema.safeParseAsync(input);
    const args = parsed.success && jsonArgs.safeParse(parsed.data);
    if (!args || !args.success) throw new HarnessError(invalidCode);
    return { ...entry, args: args.data };
  }
  return {
    /** @param {string} name @param {unknown} input */
    async validate(name, input) {
      return (await prepare(name, input, "invalid_input")).args;
    },
    /** Rebuild private content from an authorized immutable source after restart.
     * @param {string} name @param {unknown} input @param {ToolContext} context */
    async rehydrate(name, input, context) {
      context.signal.throwIfAborted();
      const tool = await abortable(prepare(name, input, "resume_not_ready"), context.signal);
      if (tool.definition.risk !== "read" || !tool.definition.idempotent || tool.definition.approvalRequired) {
        throw new HarnessError("resume_not_ready");
      }
      const result = await attempt(tool, tool.args, context);
      if (result.status !== "completed") throw new HarnessError(result.error.code === "forbidden" ? "forbidden" : "resume_not_ready");
      return result;
    },
    /** @param {string} name @param {unknown} input @param {ToolContext} context
     * @param {{decide: (tool: Definition, args: Record<string, unknown>, context: ToolContext) =>
     *   import('./policy.mjs').ToolDecisionValue | Promise<import('./policy.mjs').ToolDecisionValue>,
     * persistIntent: () => Promise<unknown>, persistResult: (value: import('./results.mjs').ToolResultValue) => Promise<unknown>}} hooks */
    async execute(name, input, context, hooks) {
      const { signal } = context;
      signal.throwIfAborted();
      if ([hooks?.decide, hooks?.persistIntent, hooks?.persistResult].some(hook => typeof hook !== "function")) {
        throw new HarnessError("invalid_input");
      }
      const tool = await abortable(prepare(name, input, "invalid_input"), signal);
      const { definition, args } = tool;
      async function checkPermission() {
        signal.throwIfAborted();
        const decision = ToolDecision.safeParse(await abortable(Promise.resolve(hooks.decide(definition, args, context)), signal));
        signal.throwIfAborted();
        if (!decision.success) throw new HarnessError("forbidden");
        if (decision.data.type === "deny" && !["resource", "approval"].includes(decision.data.reason)) {
          throw new HarnessError(decision.data.reason === "budget" ? "budget_exceeded" : "forbidden");
        }
        return decision.data.type === "deny" ? decision.data.reason : decision.data.type;
      }
      const decision = await checkPermission();
      if (decision === "require-approval") return decision;
      if (decision === "resource" || decision === "approval") {
        const result = failedToolResult("denied", new HarnessError(decision === "approval" ? "approval_denied" : "forbidden"));
        await hooks.persistResult(result);
        return result;
      }
      await hooks.persistIntent();
      let result = await attempt(tool, args, context);
      for (let count = 1; count < definition.retry.maxAttempts && definition.risk === "read" && definition.idempotent
        && result.status === "failed" && result.error.retryable; count++) {
        await wait(definition.retry.backoffMs * 2 ** (count - 1), signal);
        if (await checkPermission() !== "allow") throw new HarnessError("forbidden");
        result = await attempt(tool, args, context);
      }
      signal.throwIfAborted();
      await hooks.persistResult(result);
      return result;
    },
  };
}

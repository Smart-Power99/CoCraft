import { z } from "zod";

export const ToolDecision = z.discriminatedUnion("type", [
  z.strictObject({ type: z.enum(["allow", "require-approval"]) }),
  z.strictObject({ type: z.literal("deny"), reason: z.enum(["subject", "resource", "budget", "approval"]) }),
]);

/** @typedef {import('./registry.mjs').RegisteredDefinition} Definition */
/** @typedef {import('./registry.mjs').ToolContext} ToolContext */
/** @typedef {(tool: Definition, args: Record<string, unknown>, context: ToolContext) => boolean | Promise<boolean>} PolicyCheck */
/** @typedef {z.infer<typeof ToolDecision>} ToolDecisionValue */

/** @param {{tools: ReadonlyMap<string, import('./registry.mjs').RegisteredTool>, checkSubject: PolicyCheck,
 * checkResource: PolicyCheck, checkBudget: PolicyCheck,
 * readApproval?: (tool: Definition, args: Record<string, unknown>, context: ToolContext) => Promise<'approved'|'denied'|null>}} options */
export function createToolPolicy({ tools, checkSubject, checkResource, checkBudget, readApproval }) {
  /** @param {Definition} tool @param {Record<string, unknown>} args @param {ToolContext} context
   * @returns {Promise<ToolDecisionValue>} */
  return async function decide(tool, args, context) {
    const { signal } = context;
    signal.throwIfAborted();
    if (tools.get(tool.name)?.definition !== tool || await checkSubject(tool, args, context) !== true) {
      return { type: "deny", reason: "subject" };
    }
    signal.throwIfAborted();
    if (await checkResource(tool, args, context) !== true) return { type: "deny", reason: "resource" };
    signal.throwIfAborted();
    if (await checkBudget(tool, args, context) !== true) return { type: "deny", reason: "budget" };
    signal.throwIfAborted();
    if (tool.risk === "read" && !tool.approvalRequired) return { type: "allow" };
    const decision = await readApproval?.(tool, args, context);
    if (decision === "denied") return { type: "deny", reason: "approval" };
    return { type: decision === "approved" ? "allow" : "require-approval" };
  };
}

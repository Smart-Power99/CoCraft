import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { ModelToolName } from "../schemas/contracts.mjs";

const stableId = z.string().regex(/^[a-z][a-z0-9_-]*(\.[a-z0-9_-]+)*$/).max(180);
const timeout = z.int().min(1).max(2_147_483_647);
export const ToolDefinition = z.strictObject({
  id: stableId,
  version: z.int().min(1),
  name: ModelToolName.optional(),
  description: z.string().trim().min(1).max(4000),
  inputSchema: z.instanceof(z.ZodObject),
  modelInputSchema: z.record(z.string(), z.json()).optional(),
  outputSchema: z.instanceof(z.ZodType),
  source: z.strictObject({ kind: z.enum(["builtin", "skill", "mcp"]), id: stableId }).readonly(),
  risk: z.enum(["read", "write", "external"]),
  approvalRequired: z.literal(true).optional(),
  permissions: z.array(stableId).min(1).readonly(),
  timeoutMs: timeout,
  retry: z.strictObject({ maxAttempts: z.int().min(1).max(5), backoffMs: z.int().min(0).max(60_000) }).readonly(),
  idempotent: z.boolean(),
  parallel: z.boolean(),
}).refine(tool => (!tool.parallel || (tool.risk === "read" && tool.idempotent))
  && (tool.retry.maxAttempts === 1 || tool.idempotent));

/** @typedef {Readonly<Omit<z.infer<typeof ToolDefinition>, 'name'> & {name: string}>} RegisteredDefinition */
/** @typedef {{runId: string, stepId: string, toolCallId: string, signal: AbortSignal}} ToolContext */
/** @typedef {Readonly<{definition: RegisteredDefinition,
 * execute: (args: Record<string, unknown>, context: ToolContext) => unknown}>} RegisteredTool */

export function createToolRegistry() {
  /** @type {Map<string, Map<number, RegisteredTool>>} */
  const versions = new Map();
  /** @type {Map<string, string>} */
  const nameOwners = new Map();
  return {
    /** @param {unknown} rawDefinition @param {RegisteredTool['execute']} execute */
    register(rawDefinition, execute) {
      const parsed = ToolDefinition.safeParse(rawDefinition);
      if (!parsed.success || typeof execute !== "function") throw new HarnessError("invalid_input");
      const tool = parsed.data;
      const candidate = ModelToolName.safeParse(tool.name ?? tool.id.replaceAll(".", "_"));
      if (!candidate.success) throw new HarnessError("invalid_input");
      const name = candidate.data;
      const owner = nameOwners.get(name);
      const installed = versions.get(tool.id) ?? new Map();
      if ((owner && owner !== tool.id) || installed.has(tool.version)) throw new HarnessError("conflict");
      const entry = Object.freeze({ definition: Object.freeze({ ...tool, name }), execute });
      installed.set(tool.version, entry);
      versions.set(tool.id, installed);
      nameOwners.set(name, tool.id);
      return entry;
    },
    /** @param {{agentToolIds: ReadonlySet<string>, permissions: ReadonlySet<string>,
     * pinnedVersions?: ReadonlyMap<string, number>}} grant */
    discover({ agentToolIds, permissions, pinnedVersions }) {
      /** @type {Map<string, RegisteredTool>} */
      const granted = new Map();
      for (const id of agentToolIds) {
        const installed = versions.get(id);
        if (!installed) continue;
        const version = pinnedVersions?.get(id) ?? Math.max(...installed.keys());
        const entry = installed.get(version);
        if (entry?.definition.permissions.every(permission => permissions.has(permission))) {
          granted.set(entry.definition.name, entry);
        }
      }
      return granted;
    },
  };
}

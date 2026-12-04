import { canonicalJson } from "../schemas/canonical-json.mjs";

/** @typedef {import('zod').infer<typeof import('../schemas/approval.mjs').ApprovalResource>} Resource */
/** @typedef {{actorId: string, sessionId: string, roomId?: string, visibility?: 'private'|'room'}} ApprovalScope */
/** @typedef {{definition: import('zod').input<typeof import('./registry.mjs').ToolDefinition>,
 * available: (scope: ApprovalScope) => boolean,
 * bind: (args: Record<string, unknown>, scope: ApprovalScope) => Resource | null,
 * effect?: string,
 * describe?: (args: Record<string, unknown>, scope: ApprovalScope) => {description: string, action?: 'publish'|'adopt', preview?: string},
 * execute: (args: Record<string, unknown>, scope: ApprovalScope, context: import('./registry.mjs').ToolContext, approved?: Resource) => unknown}} ApprovalTool */

/** @param {Resource} expected @param {Resource | null} current */
export function sameApprovalResource(expected, current) {
  return current !== null && JSON.stringify(canonicalJson(expected)) === JSON.stringify(canonicalJson(current));
}

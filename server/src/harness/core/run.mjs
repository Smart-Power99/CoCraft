import { AgentDefinition, Id, Run, RunInput, Trigger } from "../schemas/contracts.mjs";
import { HarnessError } from "./errors.mjs";

/**
 * Build an initial value only: does not authorize, persist, queue, or execute.
 * actorId/trigger/parent come from the trusted application layer after authorization.
 * @param {unknown} input
 * @param {unknown} definition
 * @param {{actorId: string, trigger: import('../schemas/contracts.mjs').RunValue['trigger'], parent?: import('../schemas/contracts.mjs').RunValue, retryOfRunId?: string}} context
 * @returns {import('../schemas/contracts.mjs').RunValue}
 */
export function createRun(input, definition, { actorId, trigger, parent, retryOfRunId }) {
  const traceId = globalThis.crypto.randomUUID();
  try {
    const parsed = RunInput.parse(input);
    const agent = AgentDefinition.parse(definition);
    Id.parse(actorId);
    Trigger.parse(trigger);
    const ancestor = parent && Run.parse(parent);
    // A child can narrow visibility; changing actor/session/room needs a separate authorized root.
    if (ancestor && (ancestor.actorId !== actorId || ancestor.input.scope.sessionId !== parsed.scope.sessionId
      || ancestor.input.scope.roomId !== parsed.scope.roomId
      || (ancestor.input.scope.visibility === "private" && parsed.scope.visibility === "room"))) {
      throw new HarnessError("forbidden", { traceId });
    }
    const id = globalThis.crypto.randomUUID();
    const time = new Date().toISOString();
    return Run.parse({
      schemaVersion: 1, id, actorId, input: parsed,
      agentId: agent.id, agentVersion: agent.version, definition: agent, trigger,
      rootRunId: ancestor?.rootRunId ?? id, parentRunId: ancestor?.id ?? null, ...(retryOfRunId && { retryOfRunId }),
      traceId, status: "CREATED", suspension: null, version: 0, lastEventSeq: 0,
      createdAt: time, updatedAt: time, usage: { estimated: false }, error: null,
    });
  } catch (cause) {
    if (cause instanceof HarnessError) throw cause;
    throw new HarnessError("invalid_input", { traceId, cause });
  }
}

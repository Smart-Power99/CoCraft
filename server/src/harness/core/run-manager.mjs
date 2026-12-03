import { AgentDefinition } from "../schemas/contracts.mjs";
import { HarnessEvent } from "../events/contracts.mjs";
import { HarnessError } from "./errors.mjs";
import { createRun } from "./run.mjs";
import { Principal, Submission } from "./runtime.mjs";
import { transitionRun } from "./state-machine.mjs";

/** Admission only: QUEUED in the repository is the queue, not an in-memory callback.
 * @param {{runs: import('../persistence/contracts.mjs').RunRepository,
 * authorize: import('./runtime.mjs').RuntimeDependencies['authorize'],
 * readDefinition: (reference: {id: string, version: number}, principal: import('zod').infer<typeof Principal>,
 * scope: import('zod').infer<typeof import('../schemas/contracts.mjs').Scope>) => Promise<unknown>}} dependencies
 * @returns {Pick<import('./runtime.mjs').AgentRuntime, 'submit'>} */
export function createRunManager({ runs, authorize, readDefinition }) {
  if (!runs || typeof authorize !== "function" || typeof readDefinition !== "function") {
    throw new HarnessError("invalid_input");
  }
  async function permit(principal, scope) {
    // The existing Runtime authorization port succeeds by returning void, and rejects on denial.
    if (await authorize(principal, "submit", scope) !== undefined) throw new HarnessError("forbidden");
  }
  return {
    async submit(raw, identity) {
      try {
        const command = Submission.safeParse(raw);
        const principal = Principal.safeParse(identity);
        if (!command.success || !principal.success) throw new HarnessError("invalid_input");
        const { input, trigger, parentRunId, retryOfRunId } = command.data;
        await permit(principal.data, input.scope);
        const { id, version } = command.data.definition;
        const definition = AgentDefinition.safeParse(await readDefinition({ id, version }, principal.data, input.scope));
        if (!definition.success) throw new HarnessError("invalid_input");
        if (definition.data.id !== id || definition.data.version !== version) throw new HarnessError("conflict");
        const parent = parentRunId ? await runs.get({ runId: parentRunId }) : undefined;
        if (parentRunId && !parent) throw new HarnessError("not_found");
        const proposed = createRun(input, definition.data, { actorId: principal.data.actorId, trigger, parent, retryOfRunId });
        await permit(principal.data, input.scope);
        const created = await runs.create(proposed);
        const current = created.run;
        await permit(principal.data, current.input.scope);
        if (current.actorId !== principal.data.actorId) throw new HarnessError("forbidden");
        if (current.status !== "CREATED") return current;
        const queued = transitionRun(current, { type: "queue", expectedVersion: current.version }, { now: new Date().toISOString() });
        const event = HarnessEvent.parse({ schemaVersion: 1, id: globalThis.crypto.randomUUID(),
          runId: current.id, actorId: current.actorId, scope: current.input.scope, traceId: current.traceId,
          seq: current.lastEventSeq + 1, timestamp: queued.updatedAt, type: "run.queued", payload: { status: "QUEUED" } });
        try {
          return await runs.commit(queued, current.version, event);
        } catch (error) {
          // A concurrent identical submit may already have queued or started this same persisted Run.
          if (!(error instanceof HarnessError) || error.code !== "conflict") throw error;
          const latest = await runs.get({ runId: current.id });
          if (!latest || latest.status === "CREATED") throw error;
          await permit(principal.data, latest.input.scope);
          if (latest.actorId !== principal.data.actorId) throw new HarnessError("forbidden");
          return latest;
        }
      } catch (error) {
        throw error instanceof HarnessError
          ? new HarnessError(error.code, { traceId: error.traceId }) : new HarnessError("internal_error");
      }
    },
  };
}

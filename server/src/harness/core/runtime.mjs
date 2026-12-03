import { z } from "zod";
import { AgentDefinition, Counter, Id, UserMessage, RunInput, Trigger } from "../schemas/contracts.mjs";
import { RunQuery } from "../persistence/contracts.mjs";

export const Principal = z.strictObject({ actorId: Id });
export const Submission = z.strictObject({
  input: RunInput, definition: AgentDefinition, trigger: Trigger, parentRunId: Id.optional(), retryOfRunId: Id.optional(),
});
export const CancelCommand = RunQuery.extend({ expectedVersion: Counter });
export const ResumeCommand = CancelCommand.extend({ checkpointVersion: Counter, input: UserMessage.optional() });

/**
 * Application-facing contract, NOT a running executor. Principal and Submission are server-built.
 * submit/cancel/resume are commands; getRun/subscribe are queries.
 * Every method must reauthorize the actor and scope; subscribe must terminate on revocation.
 * submit's duplicate key is (principal.actorId, input.scope.sessionId, input.clientRequestId).
 * cancel is a request, not immediate completion. resume cannot increase budgets or grant approvals.
 * getRun returns null for absent/inaccessible runs, avoiding private resource enumeration.
 * @typedef {object} AgentRuntime
 * @property {(command: z.infer<typeof Submission>, principal: z.infer<typeof Principal>) => Promise<import('../schemas/contracts.mjs').RunValue>} submit
 * @property {(query: z.infer<typeof RunQuery>, principal: z.infer<typeof Principal>) => Promise<import('../schemas/contracts.mjs').RunValue | null>} getRun
 * @property {(command: z.infer<typeof CancelCommand>, principal: z.infer<typeof Principal>) => Promise<import('../schemas/contracts.mjs').RunValue>} cancel
 * @property {(command: z.infer<typeof ResumeCommand>, principal: z.infer<typeof Principal>) => Promise<import('../schemas/contracts.mjs').RunValue>} resume
 * @property {(query: import('zod').infer<typeof import('../persistence/contracts.mjs').EventQuery>, principal: z.infer<typeof Principal>, options: {signal: AbortSignal}) => AsyncIterable<import('../events/contracts.mjs').HarnessEventValue>} subscribe
 */

/**
 * No Hosted DB or model SDK imports in the core; concrete implementations are injected later.
 * Authorization rejects with HarnessError and is checked again before side effects.
 * @typedef {object} RuntimeDependencies
 * @property {import('../persistence/contracts.mjs').RunRepository} runs
 * @property {import('../persistence/contracts.mjs').EventStore} events
 * @property {import('../persistence/contracts.mjs').CheckpointStore} checkpoints
 * @property {import('../models/executor.mjs').ModelExecutor} models
 * @property {(principal: z.infer<typeof Principal>, action: 'submit'|'getRun'|'cancel'|'resume'|'subscribe', scope: import('zod').infer<typeof import('../schemas/contracts.mjs').Scope>) => Promise<void>} authorize
 */

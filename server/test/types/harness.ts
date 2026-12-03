import type { AgentRuntime, RuntimeDependencies } from "../../src/harness/core/runtime.mjs";
import type { RunValue } from "../../src/harness/schemas/contracts.mjs";
import type { HarnessEventValue } from "../../src/harness/events/contracts.mjs";
import { HarnessEvent } from "../../src/harness/events/contracts.mjs";
import { Principal, Submission, CancelCommand, ResumeCommand } from "../../src/harness/core/runtime.mjs";
import { RunQuery, EventQuery, CheckpointQuery, CommitEntities } from "../../src/harness/persistence/contracts.mjs";
import { ModelRequest } from "../../src/harness/models/executor.mjs";
import { aiSdkModelExecutor } from "../../src/harness/models/ai-sdk-adapter.mjs";
import { createRunManager } from "../../src/harness/core/run-manager.mjs";
import { createRunExecution } from "../../src/harness/core/run-execution.mjs";
import { createUIMessageRunAdapter, writeUIMessageBatch } from "../../src/harness/events/legacy-adapters.mjs";
import type { ModelExecutor } from "../../src/harness/models/executor.mjs";
import { StorageAccess, RunObservation } from "../../src/harness/schemas/observation.mjs";
import type { StorageAuthorization } from "../../src/harness/schemas/observation.mjs";
import { RunCommand, RunTransitionContext, EntityCommand, EntityTransitionContext } from "../../src/harness/schemas/transitions.mjs";

// Compile-only consumer: checks JSDoc ports without supplying a fake production Runtime.
export function checkPorts(runtime: AgentRuntime, dependencies: RuntimeDependencies, raw: unknown, signal: AbortSignal) {
  const sdkExecutor: ModelExecutor = aiSdkModelExecutor;
  sdkExecutor.execute(ModelRequest.parse(raw), { signal, connection: { baseURL: "https://model.invalid/v1", apiKey: "ephemeral-only", api: "openai-compatible" } });
  const principal = Principal.parse(raw);
  const submission = Submission.parse(raw);
  const manager = createRunManager({ runs: dependencies.runs, authorize: dependencies.authorize,
    readDefinition: async () => submission.definition });
  manager.submit(submission, principal);
  const execution = createRunExecution({ runs: dependencies.runs, checkpoints: dependencies.checkpoints,
    authorize: async () => {}, readBudget: async () => ({ modelCalls: 1, outputTokens: 1024 }),
    execute: async function* () {} });
  execution.cancel(CancelCommand.parse(raw), principal);
  const cancelExecution: AgentRuntime["cancel"] = execution.cancel;
  const ui = createUIMessageRunAdapter({ reader: raw, runId: submission.input.scope.sessionId });
  ui.read(principal).then(batch => {
    const chunks: import('ai').UIMessageChunk[] = batch.chunks;
    const outcome: import('ai').UIMessageStreamOutcome | undefined = batch.outcome;
    return { chunks, outcome, writeUIMessageBatch };
  });
  const query = RunQuery.parse(raw);
  const events = EventQuery.parse(raw);
  const run: Promise<RunValue> = runtime.submit(submission, principal);
  const current: Promise<RunValue | null> = runtime.getRun(query, principal);
  const cancelled: Promise<RunValue> = runtime.cancel(CancelCommand.parse(raw), principal);
  const resumed: Promise<RunValue> = runtime.resume(ResumeCommand.parse(raw), principal);
  const stream: AsyncIterable<HarnessEventValue> = runtime.subscribe(events, principal, { signal });
  dependencies.runs.get(query);
  dependencies.events.read(events);
  dependencies.checkpoints.get(CheckpointQuery.parse(raw));
  const commitEntities: import("zod").infer<typeof CommitEntities> = CommitEntities.parse(raw);
  run.then(value => dependencies.runs.commit(value, value.version, HarnessEvent.parse(raw), undefined, commitEntities));
  dependencies.models.execute(ModelRequest.parse(raw), { signal, connection: { baseURL: "https://model.invalid/v1", apiKey: "ephemeral-only" } });
  dependencies.authorize(principal, "submit", submission.input.scope);
  const change: import("zod").infer<typeof RunCommand> = RunCommand.parse(raw);
  const transitionContext: import("zod").infer<typeof RunTransitionContext> = RunTransitionContext.parse(raw);
  const entityChange: import("zod").infer<typeof EntityCommand> = EntityCommand.parse(raw);
  const entityContext: import("zod").infer<typeof EntityTransitionContext> = EntityTransitionContext.parse(raw);
  const access = StorageAccess.parse(raw);
  const observation = RunObservation.parse(raw);
  const authorize: StorageAuthorization = candidate => candidate.actorId === principal.actorId;
  authorize(access);
  // @ts-expect-error Transaction authorization must return a synchronous boolean.
  const asyncPolicy: StorageAuthorization = async () => true;
  // @ts-expect-error Observation never exposes private input content.
  observation.input;
  // @ts-expect-error Lifecycle commands cannot bypass optimistic version checks.
  const unversioned: typeof change = { type: "complete" };
  // @ts-expect-error An outcome must be established, not guessed as pending during reconciliation.
  const unresolved: typeof entityChange = { type: "resolve", expectedVersion: 0, outcome: "PENDING" };
  // @ts-expect-error A query cannot be used as a cancellation command without a version.
  runtime.cancel(query, principal);
  // @ts-expect-error Authenticated identity is mandatory on reads as well as writes.
  runtime.getRun(query);
  // @ts-expect-error The internal event cursor is numeric, never a string/room SSE cursor.
  dependencies.events.read({ runId: query.runId, afterSeq: "10", limit: 20 });
  return { run, current, cancelled, resumed, stream, change, transitionContext, entityChange, entityContext };
}

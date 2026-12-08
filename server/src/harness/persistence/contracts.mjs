import { z } from "zod";
import { Counter, Id, Step, ToolCall } from "../schemas/contracts.mjs";
import { Approval, ApprovalResource } from "../schemas/approval.mjs";
import { ElicitationAnswers } from "../schemas/elicitation.mjs";

export const RunQuery = z.strictObject({ runId: Id });
export const EventQuery = RunQuery.extend({ afterSeq: Counter, limit: z.int().min(1).max(500) });
export const CheckpointQuery = RunQuery.extend({ version: Counter.optional() });
export const ToolCallQuery = RunQuery.extend({ toolCallId: Id });
export const ApprovalQuery = RunQuery.extend({ approvalId: Id });
export const DecideApproval = ApprovalQuery.extend({ decision: z.enum(["approved", "denied", "cancelled", "expired"]),
  actorId: Id.nullable(), paramsHash: Approval.shape.paramsHash, resource: ApprovalResource });
export const InputQuery = RunQuery.extend({ requestId: Id, actorId: Id });
export const SubmitInput = InputQuery.extend({ answers: ElicitationAnswers });
const toolMutation = z.strictObject({ record: ToolCall, expectedVersion: Counter.nullable() });
export const CommitEntities = z.strictObject({
  step: z.strictObject({ record: Step, expectedVersion: Counter.nullable() }).optional(),
  toolCall: toolMutation.optional(),
  toolPayload: z.string().regex(/^v1\.[\w.-]+$/).max(180_000).optional(),
  abandonedTools: z.array(toolMutation.extend({ expectedVersion: Counter })).min(1).max(64).optional(),
  approval: Approval.optional(),
  approvalContinuation: Id.optional(),
  inputContinuation: Id.optional(),
  externalContinuation: Id.optional(),
}).refine(value => !(value.toolCall && (value.step || value.abandonedTools))
  && !(value.approval && (value.step || value.toolCall || value.abandonedTools || value.approvalContinuation || value.inputContinuation))
  && !(value.approvalContinuation && value.inputContinuation),
{ message: "审批提交只接受绑定的调用和运行状态" });

/**
 * Internal storage port; authorization is the runtime/application's responsibility.
 * create is idempotent by (actorId, sessionId, clientRequestId); changed input is a conflict.
 * commit MUST compare expectedVersion and atomically update the run + append event + optional checkpoint.
 * No independent event append is exposed, so callers cannot publish an uncommitted event.
 * @typedef {object} RunRepository
 * @property {(query: z.infer<typeof RunQuery>) => Promise<import('../schemas/contracts.mjs').RunValue | null>} get
 * @property {(run: import('../schemas/contracts.mjs').RunValue) => Promise<{run: import('../schemas/contracts.mjs').RunValue, duplicate: boolean}>} create
 * commit also accepts the atomic [message.completed, run.completed] pair; one CAS version, two event seqs.
 * @property {(run: import('../schemas/contracts.mjs').RunValue, expectedVersion: number, event: import('../events/contracts.mjs').HarnessEventValue | import('../events/contracts.mjs').HarnessEventValue[], checkpoint?: import('../schemas/contracts.mjs').CheckpointValue, entities?: z.infer<typeof CommitEntities>) => Promise<import('../schemas/contracts.mjs').RunValue>} commit
 */

/**
 * Read committed events for one run, strictly after afterSeq, in ascending seq order.
 * This cursor is never a public room cursor. Live notification follows a successful commit.
 * @typedef {object} EventStore
 * @property {(query: z.infer<typeof EventQuery>) => Promise<import('../events/contracts.mjs').HarnessEventValue[]>} read
 */

/**
 * Omitted version reads the latest committed checkpoint. Writes go through RunRepository.commit.
 * @typedef {object} CheckpointStore
 * @property {(query: z.infer<typeof CheckpointQuery>) => Promise<import('../schemas/contracts.mjs').CheckpointValue | null>} get
 */

/** @typedef {object} ToolCallStore
 * @property {(query: z.infer<typeof ToolCallQuery>) => Promise<import('../schemas/contracts.mjs').ToolCallValue | null>} get
 * @property {(query: z.infer<typeof RunQuery>) => Promise<import('../schemas/contracts.mjs').ToolCallValue[]>} unfinished */

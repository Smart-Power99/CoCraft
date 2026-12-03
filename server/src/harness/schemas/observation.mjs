import { z } from "zod";
import { Counter, Id, RunStatus, Scope, Timestamp, Usage } from "./contracts.mjs";

export const StorageAccess = z.strictObject({
  action: z.enum(["create", "read", "commit", "events", "checkpoint", "observe", "retry-source"]),
  runId: Id, actorId: Id, scope: Scope,
});
export const RunObservation = z.strictObject({
  schemaVersion: z.literal(1), runId: Id, traceId: Id, rootRunId: Id, parentRunId: Id.nullable(),
  actorId: Id, scope: Scope, agentId: z.string().min(1), agentVersion: z.int().min(1),
  status: RunStatus, version: Counter, lastEventSeq: Counter, usage: Usage,
  createdAt: Timestamp, updatedAt: Timestamp,
});

/** @typedef {z.infer<typeof StorageAccess>} StorageAccessValue */
/** @typedef {z.infer<typeof RunObservation>} RunObservationValue */
/** @typedef {(access: StorageAccessValue) => boolean} StorageAuthorization */

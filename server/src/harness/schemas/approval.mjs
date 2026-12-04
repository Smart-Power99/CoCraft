import { z } from "zod";
import { Counter, Id, Timestamp } from "./contracts.mjs";

export const ApprovalResource = z.strictObject({
  kind: z.enum(["room", "artifact", "attachment", "external"]),
  id: z.string().min(1).max(180),
  versionId: Id.optional(),
  expectedHeadVersionId: Id.nullable().optional(),
  revision: Counter.optional(),
});

export const Approval = z.strictObject({
  id: Id, runId: Id, toolCallId: Id, requestedBy: Id, executorId: Id,
  tool: z.strictObject({ id: z.string().min(1).max(180), version: z.int().min(1) }),
  paramsHash: z.string().regex(/^[0-9a-f]{64}$/), resource: ApprovalResource,
  status: z.enum(["pending", "approved", "denied", "expired", "cancelled"]),
  decidedBy: Id.nullable(), createdAt: Timestamp, expiresAt: Timestamp, decidedAt: Timestamp.nullable(),
}).refine(record => {
  if (Date.parse(record.expiresAt) <= Date.parse(record.createdAt)) return false;
  if (record.status === "pending") return record.decidedBy === null && record.decidedAt === null;
  if (!record.decidedAt || Date.parse(record.decidedAt) < Date.parse(record.createdAt)) return false;
  if (record.status === "expired") return !record.decidedBy && Date.parse(record.decidedAt) >= Date.parse(record.expiresAt);
  return Boolean(record.decidedBy) && (record.status === "cancelled" || Date.parse(record.decidedAt) < Date.parse(record.expiresAt));
}, { message: "审批状态、主体或时间不一致" });

/** @typedef {z.infer<typeof Approval>} ApprovalValue */

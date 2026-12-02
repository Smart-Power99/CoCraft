import { z } from "zod";
import { Run } from "../schemas/contracts.mjs";
import { RunObservation, StorageAccess } from "../schemas/observation.mjs";
import { HarnessError } from "./errors.mjs";

const credentialFields = new Set(["apikey", "gatewaykey", "gatewaykeyenc", "authorization", "cookie", "setcookie",
  "password", "passwordhash", "secret", "clientsecret", "accesskey", "secretkey", "accesskeyid", "secretaccesskey",
  "token", "accesstoken", "refreshtoken", "privatekey"]);

export function authorizeRun(authorize, action, run) {
  if (typeof authorize !== "function") throw new HarnessError("forbidden");
  const allowed = authorize(StorageAccess.parse({ action, runId: run.id, actorId: run.actorId, scope: run.input.scope }));
  if (allowed && typeof allowed.then === "function") {
    // A transaction cannot await a policy. Observe rejection without leaking the policy's error.
    void Promise.resolve(allowed).catch(() => {});
    throw new HarnessError("invalid_input");
  }
  if (allowed !== true) throw new HarnessError("forbidden", { traceId: run.traceId });
}

export function persistenceGuard(secrets = []) {
  // shortcut: free-text credentials require registered values; the runtime adapter must supply its active secrets.
  const known = z.array(z.string().min(1)).parse(secrets);
  return function inspect(value) {
    if (typeof value === "string") {
      if (known.some(secret => value.includes(secret))) throw new HarnessError("sensitive_data");
    } else if (value && typeof value === "object") {
      for (const [key, child] of Object.entries(value)) {
        if (credentialFields.has(key.replace(/[^a-z]/gi, "").toLowerCase())) throw new HarnessError("sensitive_data");
        inspect(child);
      }
    }
  };
}

/** Metadata only; never include prompts, messages, tool arguments, or model connection credentials.
 * @param {import('../schemas/contracts.mjs').RunValue} value
 * @param {import('../schemas/observation.mjs').StorageAuthorization} authorize
 * @returns {import('../schemas/observation.mjs').RunObservationValue} */
export function observeRun(value, authorize) {
  const run = Run.parse(value);
  authorizeRun(authorize, "observe", run);
  return RunObservation.parse({ schemaVersion: 1, runId: run.id, traceId: run.traceId, rootRunId: run.rootRunId, parentRunId: run.parentRunId,
    actorId: run.actorId, scope: run.input.scope, agentId: run.agentId, agentVersion: run.agentVersion,
    status: run.status, version: run.version, lastEventSeq: run.lastEventSeq, usage: run.usage, createdAt: run.createdAt, updatedAt: run.updatedAt });
}

import { RunQuery } from "../persistence/contracts.mjs";
import { Principal } from "../core/runtime.mjs";
import { HarnessError } from "../core/errors.mjs";
import { createProjection, replayEvents } from "./reducer.mjs";

/** A bounded, authorized snapshot of committed events. No model memory or implicit live subscription. */
export function createCommittedReader({ runs, events, authorize }) {
  if (!runs || !events || typeof authorize !== "function") throw new HarnessError("invalid_input");
  async function check(query, principal) {
    const input = RunQuery.safeParse(query);
    const identity = Principal.safeParse(principal);
    if (!input.success || !identity.success) throw new HarnessError("invalid_input");
    const run = await runs.get(input.data);
    if (!run) throw new HarnessError("not_found");
    if (await authorize(identity.data, run) !== undefined) throw new HarnessError("forbidden");
    return run;
  }
  return {
    check,
    async read(query, principal) {
      const run = await check(query, principal);
      const watermark = run.lastEventSeq;
      let projection = createProjection(run);
      while (projection.afterSeq < watermark) {
        await check(query, principal);
        const page = (await events.read({ runId: run.id, afterSeq: projection.afterSeq, limit: 500 })).filter(event => event.seq <= watermark);
        if (!page.length) throw new HarnessError("event_gap");
        projection = replayEvents(projection, page);
      }
      await check(query, principal);
      return { run, projection };
    },
  };
}

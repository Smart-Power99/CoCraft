const parallelism = 4;

/** @param {{definition: import('./registry.mjs').RegisteredDefinition, resourceKey?: string}} item */
function parallelKey({ definition, resourceKey }) {
  return definition.risk === "read" && !definition.approvalRequired && definition.idempotent && definition.parallel ? resourceKey : undefined;
}

/** @template {{definition: import('./registry.mjs').RegisteredDefinition, resourceKey?: string}} T
 * @param {T[]} items @param {(item: T) => Promise<unknown>} execute @returns {Promise<boolean>} */
export async function executeToolBatch(items, execute) {
  for (let index = 0; index < items.length;) {
    const first = items[index++];
    const key = parallelKey(first);
    if (!key) {
      if (await execute(first) === false) return false;
      continue;
    }
    const resources = new Set([key]);
    const group = [first];
    while (index < items.length && group.length < parallelism) {
      const next = items[index];
      const nextKey = parallelKey(next);
      if (!nextKey || resources.has(nextKey)) break;
      resources.add(nextKey);
      group.push(next);
      index++;
    }
    // All admitted reads must stop or commit before a later group can start.
    const outcomes = await Promise.allSettled(group.map(item => execute(item)));
    const failure = outcomes.find(outcome => outcome.status === "rejected");
    if (failure?.status === "rejected") throw failure.reason;
    if (outcomes.some(outcome => outcome.status === "fulfilled" && outcome.value === false)) return false;
  }
  return true;
}

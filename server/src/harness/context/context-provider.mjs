import { HarnessError } from "../core/errors.mjs";

// The order is application policy. A source cannot choose its role or a higher trust level.
const trust = Object.freeze({
  system: "instruction", agent: "instruction", task: "user",
  history: "reference", discussion: "reference", attachment: "reference",
  artifact: "reference", skill: "reference", "tool-result": "reference", memory: "reference",
});

/**
 * @template T, R
 * @param {keyof typeof trust} source
 * @param {() => void} authorize
 * @param {() => T} read
 * @param {R} reference
 */
export function readContext(source, authorize, read, reference) {
  if (!Object.hasOwn(trust, source)) throw new HarnessError("invalid_input");
  authorize();
  return { source, trust: trust[source], reference, value: read() };
}

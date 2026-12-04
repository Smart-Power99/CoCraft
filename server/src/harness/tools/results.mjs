import { publicError } from "../core/errors.mjs";
import { ToolResult, ToolResultRecord } from "../schemas/contracts.mjs";

/** @typedef {import('zod').infer<typeof ToolResult>} ToolResultValue */

/** @param {ToolResultValue} result */
export function toolResultForModel(result) {
  if (result.status === "completed") return { type: /** @type {const} */ ("json"), value: result.modelContent };
  return { type: /** @type {const} */ ("error-json"), value: { code: result.error.code, message: result.error.userMessage } };
}

/** @param {ToolResultValue} result */
export function toolResultForStorage({ status, artifactRefs, displayData, error, usage }) {
  return ToolResultRecord.parse({ view: { status, artifactRefs, displayData, error, usage },
    audit: { status, artifactCount: artifactRefs.length, code: error?.code ?? null, usage } });
}

/** @param {Exclude<ToolResultValue['status'], 'completed'>} status @param {unknown} error */
export function failedToolResult(status, error) {
  return ToolResult.parse({ status, error: publicError(error), modelContent: null, artifactRefs: [], displayData: null, usage: null });
}

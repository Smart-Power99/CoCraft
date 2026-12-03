import { APICallError } from "ai";
import { HarnessError } from "../core/errors.mjs";

const networkCodes = new Set(["ECONNRESET", "ECONNREFUSED", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT", "EPIPE",
  "UND_ERR_CONNECT_TIMEOUT", "UND_ERR_SOCKET", "UND_ERR_HEADERS_TIMEOUT", "UND_ERR_BODY_TIMEOUT"]);
const contextCodes = new Set(["context_length_exceeded", "max_context_length_exceeded", "context_window_exceeded"]);
const filterCodes = new Set(["content_filter", "content_policy_violation", "moderation_blocked"]);

export function modelFailure(error) {
  if (error instanceof HarnessError) return new HarnessError(error.code, { traceId: error.traceId });
  if (error?.name === "TimeoutError") return new HarnessError("model_timeout");
  if (APICallError.isInstance(error)) {
    if ([401, 403].includes(error.statusCode)) return new HarnessError("model_authentication");
    if (error.statusCode === 429) return new HarnessError("model_rate_limited");
    let code;
    // Inspect only structured codes, never copy upstream text, bodies or headers into errors.
    try { code = JSON.parse(error.responseBody)?.error?.code; } catch {}
    if (contextCodes.has(code)) return new HarnessError("model_context_limit");
    if (filterCodes.has(code)) return new HarnessError("model_content_filtered");
    if (error.statusCode >= 500 && error.statusCode <= 599) return new HarnessError("model_provider");
  }
  // Both SDK-wrapped transport errors and fetch's TypeError may carry a safe network code in cause.
  if ([error, error?.cause, error?.cause?.cause].some(cause => networkCodes.has(cause?.code))) return new HarnessError("model_network");
  if (contextCodes.has(error?.code)) return new HarnessError("model_context_limit");
  if (filterCodes.has(error?.code)) return new HarnessError("model_content_filtered");
  return new HarnessError("model_error");
}

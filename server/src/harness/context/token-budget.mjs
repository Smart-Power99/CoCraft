import { HarnessError } from "../core/errors.mjs";

export const unknownContextWindow = 32_768;
export const imageTokens = 2_048;
const utf8 = new TextEncoder();

export function estimateText(value) {
  const input = typeof value === "string" ? value : JSON.stringify(value) ?? "";
  const ascii = input.replace(/[^\x00-\x7f]/g, "").length;
  return Math.ceil(ascii / 3) + utf8.encode(input).length - ascii;
}

export function clipText(input, limit) {
  let result = "", cost = 0;
  for (const character of input) {
    cost += utf8.encode(character).length;
    if (cost > limit) break;
    result += character;
  }
  return result;
}

export function estimateMessages(messages) {
  return messages.reduce((total, message) => {
    const parts = message.parts ?? message.content;
    return total + 12 + (Array.isArray(parts) ? parts.reduce((cost, part) =>
      cost + (["image", "file"].includes(part.type) ? imageTokens : estimateText(part)), 0) : estimateText(parts));
  }, 0);
}

export function tokenBudget({ window = unknownContextWindow, outputTokens, tools = {}, protocol = [], instructions = "" }) {
  const toolTokens = estimateText(tools);
  const protocolTokens = estimateMessages(protocol) + 256;
  const overhead = toolTokens + protocolTokens + estimateText(instructions);
  const inputLimit = window - outputTokens - overhead;
  if (inputLimit <= 0) throw new HarnessError("model_context_limit");
  return {
    inputLimit,
    record(messages, { history = [], summary = [], files = [], omitted = 0 } = {}) {
      const inputTokens = estimateMessages(messages) + overhead;
      if (inputTokens + outputTokens > window) throw new HarnessError("model_context_limit");
      return { window, inputTokens, outputTokens, toolTokens, protocolTokens,
        attachmentTokens: messages.flatMap(message => message.parts ?? []).filter(part => part.type === "image").length * imageTokens,
        warning: omitted > 0 || inputTokens + outputTokens >= window * 0.8,
        history, files, ...(omitted && { compaction: { version: 1, method: "extractive", omitted, sources: summary } }) };
    },
  };
}

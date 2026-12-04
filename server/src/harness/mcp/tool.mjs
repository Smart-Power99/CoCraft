import { createHash } from "node:crypto";
import { AjvJsonSchemaValidator } from "@modelcontextprotocol/client/validators/ajv";
import { z } from "zod";
import { HarnessError } from "../core/errors.mjs";
import { canonicalJson } from "../schemas/canonical-json.mjs";

const maxSchemaBytes = 8192;
const maxModelBytes = 24_000;
const jsonObject = z.looseObject({ type: z.literal("object") });
const ajv = new AjvJsonSchemaValidator();
const unsafeKeywords = new Set(["$id", "$ref", "$dynamicRef", "$defs", "$anchor", "pattern", "patternProperties", "format"]);

/** @param {unknown} value @param {number} depth */
function safeSchema(value, depth = 0) {
  if (depth > 8) return false;
  if (!value || typeof value !== "object") return true;
  return Object.entries(value).every(([key, item]) => !unsafeKeywords.has(key) && safeSchema(item, depth + 1));
}

export function validateMcpSchema(value) {
  const parsed = jsonObject.safeParse(value);
  if (!parsed.success || Buffer.byteLength(JSON.stringify(parsed.data)) > maxSchemaBytes || !safeSchema(parsed.data)) {
    throw new HarnessError("tool_invalid_output");
  }
  try {
    return { schema: z.record(z.string(), z.json()).parse(parsed.data), test: ajv.getValidator(parsed.data) };
  } catch {
    throw new HarnessError("tool_invalid_output");
  }
}

export function toolHash(value) {
  return createHash("sha256").update(JSON.stringify(canonicalJson(value))).digest("hex");
}

/** @param {import('@modelcontextprotocol/client').Tool} tool */
export function catalogEntry(tool) {
  const inputSchema = validateMcpSchema(tool.inputSchema).schema;
  const outputSchema = tool.outputSchema ? validateMcpSchema(tool.outputSchema).schema : null;
  return { name: tool.name, inputSchema, outputSchema };
}

/** @param {import('@modelcontextprotocol/client').CallToolResult} result @param {string | undefined} credential */
export function mcpModelContent(result, credential) {
  const parts = result.content?.filter(part => part.type === "text").map(part => part.text) ?? [];
  let text = parts.join("\n");
  if (result.structuredContent) text += `\n${JSON.stringify(result.structuredContent)}`;
  if (credential) {
    const bytes = Buffer.from(credential);
    for (const secret of new Set([credential, encodeURIComponent(credential), bytes.toString("base64"), bytes.toString("base64url")])) {
      text = text.replaceAll(secret, "[凭据已移除]");
    }
  }
  if (Buffer.byteLength(text) > maxModelBytes) throw new HarnessError("tool_output_limit");
  return { untrustedText: text };
}

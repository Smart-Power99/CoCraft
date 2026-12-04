import { z } from "zod";
import { ownGatewayURL } from "./gateway.mjs";

const policyEntry = z.strictObject({
  endpoint: z.string().trim().min(1).max(300),
  tools: z.record(z.string().regex(/^[a-zA-Z0-9_.-]{1,128}$/), z.strictObject({
    risk: z.enum(["read", "write"]), description: z.string().trim().min(1).max(500),
    effect: z.string().trim().min(1).max(500).optional(),
  })).refine(tools => Object.keys(tools).length > 0 && Object.keys(tools).length <= 24),
}).refine(entry => Object.values(entry.tools).every(tool => tool.risk !== "write" || Boolean(tool.effect)));

export function publicMcpEndpoint(value) {
  ownGatewayURL(value, { keepPath: true });
  return new URL(value).href;
}

/** The deployment grants protocol capabilities and write effects. Remote annotations cannot grant them. */
export function readMcpPolicy(text, parseEndpoint = publicMcpEndpoint) {
  try {
    if (text.length > 32_768) throw new Error();
    const entries = z.array(policyEntry).max(20).parse(text ? JSON.parse(text) : []);
    const policy = new Map();
    for (const entry of entries) {
      const endpoint = parseEndpoint(entry.endpoint);
      if (policy.has(endpoint)) throw new Error();
      policy.set(endpoint, entry.tools);
    }
    return policy;
  } catch {
    throw new Error("COCRAFT_MCP_ALLOWLIST 无效");
  }
}

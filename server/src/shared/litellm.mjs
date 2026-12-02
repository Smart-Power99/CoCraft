import { createOpenAI } from "@ai-sdk/openai";
import { z } from "zod";

const loopbackHosts = new Set(["127.0.0.1", "localhost", "[::1]"]);
export const defaultGateway = "http://127.0.0.1:4000/v1";
export const reasoningEffort = z.enum(["none", "minimal", "low", "medium", "high", "xhigh", "max"]);
export const reasoningEfforts = z.array(reasoningEffort).max(reasoningEffort.options.length);

export function parseGatewayURL(value, { allowHTTP = hostname => loopbackHosts.has(hostname) } = {}) {
  const url = new URL(value);
  if ((url.protocol !== "https:" && !(url.protocol === "http:" && allowHTTP(url.hostname)))
    || url.username || url.password || url.hash || url.search) {
    throw new Error("LiteLLM 地址需要 HTTPS 或本机 HTTP，且不能包含凭据、查询参数或片段");
  }
  const path = url.pathname.replace(/\/+$/, "");
  url.pathname = path.endsWith("/v1") ? path : path + "/v1";
  return url.href;
}

export function connectLiteLLM({ baseURL, apiKey, fetch: gatewayFetch = globalThis.fetch }) {
  // LiteLLM exposes these routes via the OpenAI wire format. The configured
  // model names belong to the gateway, and vendor keys stay on the gateway.
  return createOpenAI({
    name: "litellm",
    baseURL,
    apiKey,
    fetch: (url, init) => {
      // The SDK requests Base64 for opaque aliases. LiteLLM drops that field
      // when the selected upstream already returns Base64 unconditionally.
      if (String(url) === baseURL + "/images/generations" && typeof init?.body === "string") {
        const body = JSON.parse(init.body);
        if (body.response_format === "b64_json") {
          return gatewayFetch(url, { ...init, body: JSON.stringify({ ...body, drop_params: true }), redirect: "error" });
        }
      }
      return gatewayFetch(url, { ...init, redirect: "error" });
    },
  });
}

export async function getLiteLLMModels({ baseURL, apiKey, fetch: gatewayFetch = globalThis.fetch, signal }) {
  const response = await gatewayFetch(baseURL + "/models", {
    headers: apiKey ? { Authorization: `Bearer ${apiKey}` } : undefined,
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(8000)]) : AbortSignal.timeout(8000),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`LiteLLM 模型目录返回 HTTP ${response.status}`);
  }
  const result = z.object({ data: z.array(z.object({ id: z.string() })) }).safeParse(await response.json());
  if (!result.success) throw new Error("LiteLLM 返回的模型目录格式无效");
  return [...new Set(result.data.data.map(model => model.id))];
}

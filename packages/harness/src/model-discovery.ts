import type { DiscoveredModel, ModelApi } from "@cocraft/protocol";
import { ConfigError, ProviderError } from "./errors.ts";
import type { CustomProviderConfig } from "./model-gateway.ts";

export function normalizeProviderUrl(api: ModelApi, value: string): string {
  const url = URL.parse(value);
  if (
    !url ||
    !["http:", "https:"].includes(url.protocol) ||
    url.username ||
    url.password ||
    url.search ||
    url.hash
  ) {
    throw new ConfigError(
      "Provider baseUrl must be an HTTP(S) URL without credentials, query, or fragment",
    );
  }
  let path = url.pathname.replace(/\/+$/, "");
  if (api === "anthropic-messages") path = path.replace(/\/v1$/, "");
  return url.origin + path;
}

/** Only called with startup-configured URLs and server-side credentials. */
export async function discoverProviderModels(
  provider: CustomProviderConfig,
): Promise<DiscoveredModel[]> {
  const anthropic = provider.api === "anthropic-messages";
  const url = new URL(`${provider.baseUrl}${anthropic ? "/v1" : ""}/models`);
  const key = provider.apiKey ?? (provider.apiKeyEnv ? process.env[provider.apiKeyEnv] : undefined);
  if (provider.apiKeyEnv && !key) throw new ProviderError("Provider API key is not configured");
  const headers = new Headers({ accept: "application/json" });
  if (anthropic) {
    headers.set("anthropic-version", "2023-06-01");
    if (key) headers.set("x-api-key", key);
  } else if (key) {
    headers.set("authorization", `Bearer ${key}`);
  }

  const signal = AbortSignal.timeout(8_000);
  const models = new Map<string, DiscoveredModel>();
  const cursors = new Set<string>();
  while (true) {
    let response: Response;
    let page: unknown;
    try {
      response = await fetch(url, { headers, signal, redirect: "error" });
      if (response.ok) page = await response.json();
      else await response.body?.cancel();
    } catch {
      throw new ProviderError("Could not read the provider model directory");
    }
    if (!response.ok) {
      throw new ProviderError(`Provider model directory returned HTTP ${response.status}`);
    }
    if (!isRecord(page) || !Array.isArray(page.data)) {
      throw new ProviderError("Provider model directory returned an invalid response");
    }
    for (const entry of page.data as unknown[]) {
      if (!isRecord(entry) || typeof entry.id !== "string" || !entry.id) {
        throw new ProviderError("Provider model directory returned an invalid model");
      }
      const architecture = isRecord(entry.architecture) ? entry.architecture : {};
      const outputModalities = readModalities(
        entry.output_modalities ?? architecture.output_modalities,
      );
      const inputModalities = readModalities(
        entry.input_modalities ?? architecture.input_modalities,
      );
      models.set(entry.id, {
        ...(outputModalities.length ? { outputModalities } : {}),
        ...(inputModalities.length ? { inputModalities } : {}),
        id: entry.id,
        name:
          typeof entry.display_name === "string"
            ? entry.display_name
            : typeof entry.name === "string"
              ? entry.name
              : undefined,
        contextWindow: positiveInteger(entry.max_input_tokens),
        maxTokens: positiveInteger(entry.max_output_tokens) ?? positiveInteger(entry.max_tokens),
      });
    }
    if (!anthropic || page.has_more !== true) return [...models.values()];
    if (typeof page.last_id !== "string" || !page.last_id || cursors.has(page.last_id)) {
      throw new ProviderError("Provider model directory returned an invalid page cursor");
    }
    cursors.add(page.last_id);
    url.searchParams.set("after_id", page.last_id);
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function positiveInteger(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : undefined;
}

function readModalities(value: unknown): string[] {
  return Array.isArray(value)
    ? value.filter((mode): mode is string => typeof mode === "string" && mode.length <= 32)
    : [];
}

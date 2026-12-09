import {
  createModels,
  createProvider,
  envApiKeyAuth,
  type Api,
  type Model,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import { ConfigError, UnknownModelError } from "./errors.ts";

/** An OpenAI-compatible endpoint (LiteLLM, vLLM, an intranet gateway, ...). */
export interface CustomProviderConfig {
  id: string;
  api: "openai-completions";
  baseUrl: string;
  /** Environment variable holding the API key. Omit for keyless endpoints. */
  apiKeyEnv?: string;
  models: {
    id: string;
    name?: string;
    contextWindow: number;
    maxTokens: number;
    reasoning?: boolean;
    input?: ("text" | "image")[];
  }[];
}

export interface ModelGatewayConfig {
  /** Enabled models as `provider/modelId`. Only these can be used by runs. */
  models: string[];
  defaultModel: string;
  providers?: CustomProviderConfig[];
}

export interface ResolvedModel {
  key: string;
  model: Model<Api>;
}

/**
 * Thin layer over pi-ai: which models are enabled and how a run names them.
 * Provider wire protocols and credential resolution stay in pi-ai.
 */
export class ModelGateway {
  readonly streamFn: StreamFn;
  readonly defaultModel: string;
  private readonly enabled: ReadonlyMap<string, Model<Api>>;

  constructor(enabled: ReadonlyMap<string, Model<Api>>, defaultModel: string, models: Models) {
    this.enabled = enabled;
    this.defaultModel = defaultModel;
    this.streamFn = models.streamSimple.bind(models);
  }

  resolve(key: string = this.defaultModel): ResolvedModel {
    const model = this.enabled.get(key);
    if (!model) throw new UnknownModelError(key);
    return { key, model };
  }

  list(): string[] {
    return [...this.enabled.keys()];
  }
}

export function createModelGateway(
  config: ModelGatewayConfig,
  options: { extraProviders?: Provider[] } = {},
): ModelGateway {
  const models = createModels();
  for (const provider of builtinProviders()) models.setProvider(provider);
  for (const provider of config.providers ?? []) models.setProvider(customProvider(provider));
  for (const provider of options.extraProviders ?? []) models.setProvider(provider);

  const enabled = new Map<string, Model<Api>>();
  for (const key of config.models) {
    const slash = key.indexOf("/");
    if (slash <= 0 || slash === key.length - 1) {
      throw new ConfigError(`Model "${key}" must be written as provider/modelId`);
    }
    const model = models.getModel(key.slice(0, slash), key.slice(slash + 1));
    if (!model) throw new ConfigError(`Model "${key}" is not known to any configured provider`);
    enabled.set(key, model);
  }
  if (!enabled.has(config.defaultModel)) {
    throw new ConfigError(`defaultModel "${config.defaultModel}" must be listed in models`);
  }
  return new ModelGateway(enabled, config.defaultModel, models);
}

function customProvider(config: CustomProviderConfig): Provider {
  const auth = config.apiKeyEnv
    ? envApiKeyAuth(`${config.id} API key`, [config.apiKeyEnv])
    : { name: config.id, resolve: async () => ({ auth: {} }) };
  return createProvider<"openai-completions">({
    id: config.id,
    baseUrl: config.baseUrl,
    auth: { apiKey: auth },
    models: config.models.map((model) => ({
      id: model.id,
      name: model.name ?? model.id,
      api: "openai-completions",
      provider: config.id,
      baseUrl: config.baseUrl,
      reasoning: model.reasoning ?? false,
      input: model.input ?? ["text"],
      cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
    })),
    api: openAICompletionsApi(),
  });
}

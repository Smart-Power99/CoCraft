import type { DiscoveredModel, ModelApi, ModelRunOptions, ThinkingLevel } from "@cocraft/protocol";
import {
  createModels,
  createProvider,
  envApiKeyAuth,
  getSupportedThinkingLevels,
  normalizeContext,
  type Api,
  type Model,
  type Models,
  type Provider,
} from "@earendil-works/pi-ai";
import { anthropicMessagesApi } from "@earendil-works/pi-ai/api/anthropic-messages.lazy";
import { openAICompletionsApi } from "@earendil-works/pi-ai/api/openai-completions.lazy";
import { openAIResponsesApi } from "@earendil-works/pi-ai/api/openai-responses.lazy";
import { builtinProviders } from "@earendil-works/pi-ai/providers/all";
import type { StreamFn } from "@earendil-works/pi-agent-core";
import {
  ConfigError,
  InvalidModelOptionsError,
  ProviderError,
  UnknownModelError,
  UnknownProviderError,
} from "./errors.ts";
import { discoverProviderModels, normalizeProviderUrl } from "./model-discovery.ts";

export interface CustomProviderConfig {
  id: string;
  api: ModelApi;
  baseUrl: string;
  /** Environment variable holding the API key. Omit for keyless endpoints. */
  apiKeyEnv?: string;
  /** Runtime-only credential from the managed server settings. */
  apiKey?: string;
  models: {
    id: string;
    name?: string;
    contextWindow: number;
    maxTokens: number;
    reasoning?: boolean;
    adaptiveThinking?: boolean;
    thinkingLevelMap?: Partial<Record<ThinkingLevel, string | null>>;
    input?: ("text" | "image")[];
    defaults?: ModelRunOptions;
  }[];
}

export interface ModelGatewayConfig {
  /** Enabled models as `provider/modelId`. Only these can be used by runs. */
  models: string[];
  defaultModel: string;
  providers?: CustomProviderConfig[];
}

interface EnabledModel {
  model: Model<Api>;
  defaults: ModelRunOptions;
}

export interface ResolvedModel extends EnabledModel {
  key: string;
  options: ModelRunOptions;
}

/** CoCraft owns model selection and defaults. Pi owns the wire protocols. */
export class ModelGateway {
  readonly streamFn: StreamFn;
  readonly defaultModel: string;
  private readonly enabled: ReadonlyMap<string, EnabledModel>;
  private readonly providers: ReadonlyMap<string, CustomProviderConfig>;

  constructor(
    enabled: ReadonlyMap<string, EnabledModel>,
    defaultModel: string,
    models: Models,
    providers: ReadonlyMap<string, CustomProviderConfig>,
  ) {
    this.enabled = enabled;
    this.defaultModel = defaultModel;
    this.streamFn = models.streamSimple.bind(models);
    this.providers = providers;
  }

  resolve(key: string = this.defaultModel, overrides?: ModelRunOptions): ResolvedModel {
    const enabled = this.enabled.get(key);
    if (!enabled) throw new UnknownModelError(key);
    const options = { ...enabled.defaults, ...overrides };
    validateOptions(enabled.model, options);
    return { key, ...enabled, options };
  }

  list(): string[] {
    return [...this.enabled.keys()];
  }

  listProfiles() {
    return [...this.enabled].map(([key, { model, defaults }]) => ({
      key,
      name: model.name,
      api: model.api,
      acceptsImages: model.input.includes("image"),
      contextWindow: model.contextWindow,
      maxTokens: model.maxTokens,
      thinkingLevels: getSupportedThinkingLevels(model),
      defaults,
    }));
  }

  discover(providerId: string): Promise<DiscoveredModel[]> {
    const provider = this.providers.get(providerId);
    if (!provider) throw new UnknownProviderError(providerId);
    return discoverProviderModels(provider);
  }

  async test(key: string): Promise<void> {
    const { model, options } = this.resolve(key);
    const timeout = AbortSignal.timeout(15_000);
    const stream = await this.streamFn(
      model,
      normalizeContext({
        messages: [{ role: "user", content: "Reply with OK.", timestamp: Date.now() }],
      }),
      {
        signal: timeout,
        maxTokens: options.maxTokens ?? Math.min(model.maxTokens, 256),
        reasoning: options.thinkingLevel === "off" ? undefined : options.thinkingLevel,
      },
    );
    const response = await stream.result();
    if (response.stopReason === "error" || response.stopReason === "aborted") {
      throw new ProviderError("Model test failed. Check the connection and model settings.");
    }
    if (!response.content.some((part) => part.type === "text" && part.text.trim().length > 0)) {
      throw new ProviderError("Model test returned no text.");
    }
  }
}

export function createModelGateway(
  config: ModelGatewayConfig,
  options: { extraProviders?: Provider[] } = {},
): ModelGateway {
  const models = createModels();
  const providers = new Map<string, CustomProviderConfig>();
  for (const provider of builtinProviders()) models.setProvider(provider);
  for (const entry of config.providers ?? []) {
    if (providers.has(entry.id)) throw new ConfigError(`Duplicate provider "${entry.id}"`);
    const provider = { ...entry, baseUrl: normalizeProviderUrl(entry.api, entry.baseUrl) };
    providers.set(entry.id, provider);
    models.setProvider(customProvider(provider, models));
  }
  for (const provider of options.extraProviders ?? []) models.setProvider(provider);

  const enabled = new Map<string, EnabledModel>();
  for (const key of config.models) {
    const slash = key.indexOf("/");
    if (slash <= 0 || slash === key.length - 1) {
      throw new ConfigError(`Model "${key}" must be written as provider/modelId`);
    }
    const providerId = key.slice(0, slash);
    const modelId = key.slice(slash + 1);
    const model = models.getModel(providerId, modelId);
    if (!model) throw new ConfigError(`Model "${key}" is not known to any configured provider`);
    const customModel = providers.get(providerId)?.models.find((entry) => entry.id === modelId);
    const defaults = customModel
      ? {
          ...customModel.defaults,
          maxTokens:
            customModel.defaults?.maxTokens ??
            Math.min(
              model.reasoning && model.contextWindow >= 32768 ? 16384 : 4096,
              model.maxTokens,
            ),
        }
      : {};
    try {
      validateOptions(model, defaults);
    } catch (error) {
      throw new ConfigError(`Invalid defaults for model "${key}": ${(error as Error).message}`);
    }
    enabled.set(key, { model, defaults });
  }
  if (!enabled.has(config.defaultModel)) {
    throw new ConfigError(`defaultModel "${config.defaultModel}" must be listed in models`);
  }
  return new ModelGateway(enabled, config.defaultModel, models, providers);
}

function validateOptions(model: Model<Api>, options: ModelRunOptions): void {
  if (
    options.thinkingLevel !== undefined &&
    !getSupportedThinkingLevels(model).includes(options.thinkingLevel)
  ) {
    throw new InvalidModelOptionsError(
      `Thinking level "${options.thinkingLevel}" is unsupported for this model`,
    );
  }
  if (
    options.maxTokens !== undefined &&
    (!Number.isInteger(options.maxTokens) ||
      options.maxTokens < 1 ||
      options.maxTokens > model.maxTokens)
  ) {
    throw new InvalidModelOptionsError(`maxTokens must be between 1 and ${model.maxTokens}`);
  }
}

function customProvider(config: CustomProviderConfig, models: Models): Provider {
  const auth = config.apiKey
    ? { name: config.id, resolve: async () => ({ auth: { apiKey: config.apiKey } }) }
    : config.apiKeyEnv
      ? envApiKeyAuth(`${config.id} API key`, [config.apiKeyEnv])
      : {
          name: config.id,
          // The SDKs require a key at construction. Null headers suppress it on keyless requests.
          resolve: async () => ({
            auth: { apiKey: "keyless", headers: { authorization: null, "x-api-key": null } },
          }),
        };
  const api = {
    "openai-completions": openAICompletionsApi(),
    "openai-responses": openAIResponsesApi(),
    "anthropic-messages": anthropicMessagesApi(),
  };
  return createProvider<ModelApi>({
    id: config.id,
    baseUrl: config.baseUrl,
    auth: { apiKey: auth },
    models: config.models.map((model) => {
      const knownAnthropicModel =
        config.api === "anthropic-messages" ? models.getModel("anthropic", model.id) : undefined;
      const compat = knownAnthropicModel?.compat;
      const adaptiveThinking =
        model.adaptiveThinking ??
        (compat && "forceAdaptiveThinking" in compat ? compat.forceAdaptiveThinking : undefined);
      if (model.adaptiveThinking !== undefined && config.api !== "anthropic-messages") {
        throw new ConfigError("adaptiveThinking is only supported by Anthropic Messages");
      }
      return {
        id: model.id,
        name: model.name ?? model.id,
        api: config.api,
        provider: config.id,
        baseUrl: config.baseUrl,
        reasoning:
          model.reasoning ??
          (adaptiveThinking === true ||
            model.thinkingLevelMap !== undefined ||
            knownAnthropicModel?.reasoning === true),
        thinkingLevelMap: model.thinkingLevelMap ?? knownAnthropicModel?.thinkingLevelMap,
        ...(adaptiveThinking === undefined
          ? {}
          : { compat: { forceAdaptiveThinking: adaptiveThinking } }),
        input: model.input ?? ["text"],
        cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0 },
        contextWindow: model.contextWindow,
        maxTokens: model.maxTokens,
      };
    }),
    api,
  });
}

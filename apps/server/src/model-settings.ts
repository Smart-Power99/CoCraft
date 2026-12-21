import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";
import {
  ConfigError,
  HarnessError,
  createModelGateway,
  discoverProviderModels,
  normalizeProviderUrl,
  type CustomProviderConfig,
  type ModelGateway,
  type ModelGatewayConfig,
} from "@cocraft/harness";
import type {
  GenerateImageInput,
  GeneratedImage,
  ManagedChatModel,
  ManagedModel,
  ModelConnection,
  ModelConnectionDraft,
  ModelConnectionInput,
} from "@cocraft/protocol";
import { eq } from "drizzle-orm";
import type { Database } from "./db/store.ts";
import { modelConnections } from "./db/schema.ts";
import { generateProviderImage } from "./image-generation.ts";

type ConnectionRow = typeof modelConnections.$inferSelect;
type Address = Pick<ConnectionRow, "id" | "api" | "baseUrl">;

export interface SettingsCredentials {
  key: Buffer;
}

export function readSettingsCredentials(
  env: Record<string, string | undefined>,
): SettingsCredentials | undefined {
  const secret = env.COCRAFT_MODEL_SECRET;
  if (!secret) return undefined;
  if (!/^[A-Za-z0-9_-]{43}$/.test(secret)) {
    throw new ConfigError("COCRAFT_MODEL_SECRET must be 32 bytes encoded as base64url");
  }
  return { key: Buffer.from(secret, "base64url") };
}

export class ModelSettings {
  gateway: ModelGateway;
  private readonly db: Database;
  private readonly base: ModelGatewayConfig;
  private readonly credentials?: SettingsCredentials;
  private rows: Map<string, ConnectionRow>;
  private writes = Promise.resolve();

  private constructor(
    db: Database,
    base: ModelGatewayConfig,
    rows: ConnectionRow[],
    credentials?: SettingsCredentials,
  ) {
    this.db = db;
    this.base = base;
    this.credentials = credentials;
    this.rows = new Map(rows.map((row) => [row.id, row]));
    this.gateway = this.buildGateway(this.rows);
  }

  static async open(db: Database, base: ModelGatewayConfig, credentials?: SettingsCredentials) {
    const rows = await db.select().from(modelConnections);
    return new ModelSettings(db, base, rows, credentials);
  }

  ensureAvailable(): void {
    if (!this.credentials)
      throw new HarnessError("model_settings_unavailable", "Model settings are not enabled");
  }

  list(): ModelConnection[] {
    return [...this.rows.values()].map(projectConnection);
  }

  discover(input: ModelConnectionDraft) {
    const provider = this.draft(input.id ?? "", input, []);
    return discoverProviderModels(provider);
  }

  async test(id: string, input: ModelConnectionInput): Promise<void> {
    if (input.model.kind === "image") {
      const provider = this.draft(id, input, []);
      if (provider.api === "anthropic-messages")
        throw invalidConnection("Anthropic Messages does not serve image generation");
      await generateProviderImage(
        provider,
        input.model.id,
        "An orange circle on a white background.",
      );
      return;
    }
    const provider = this.draft(id, input, [input.model]);
    const key = `${id}/${input.model.id}`;
    const gateway = validatedGateway({ providers: [provider], models: [key], defaultModel: key });
    await gateway.test(key);
  }

  save(id: string, input: ModelConnectionInput): Promise<ModelConnection> {
    return this.write(async () => {
      if (
        this.base.providers?.some((provider) => provider.id === id) ||
        this.base.models.some((model) => model.startsWith(`${id}/`))
      ) {
        throw new HarnessError(
          "invalid_model_connection",
          "This connection ID is already used by the server configuration",
        );
      }
      const prior = this.rows.get(id);
      const models = prior ? modelsOf(prior) : [];
      const previous = input.previousModelId ?? input.model.id;
      if (input.previousModelId && !models.some((model) => model.id === previous)) {
        throw new HarnessError("unknown_model", "The model no longer exists");
      }
      if (previous !== input.model.id && models.some((model) => model.id === input.model.id)) {
        throw invalidConnection("This model ID is already configured for this connection");
      }
      const updated = models.some((model) => model.id === previous)
        ? models.map((model) => (model.id === previous ? input.model : model))
        : [...models, input.model];
      if (updated.length > 64) throw invalidConnection("A connection supports up to 64 models");
      if (input.api === "anthropic-messages" && updated.some((model) => model.kind === "image")) {
        throw invalidConnection("Anthropic Messages does not serve image generation");
      }
      const { api, baseUrl, apiKey } = this.draft(id, input, updated.filter(isChatModel));
      const row: ConnectionRow = {
        displayName: input.displayName?.trim() ?? prior?.displayName ?? null,
        id,
        api,
        baseUrl,
        model: packModels(updated),
        sealedKey: apiKey ? seal(this.encryptionKey(), { id, api, baseUrl }, apiKey) : null,
      };
      const next = new Map(this.rows).set(id, row);
      const gateway = this.buildGateway(next);
      await this.db
        .insert(modelConnections)
        .values(row)
        .onConflictDoUpdate({
          target: modelConnections.id,
          set: {
            displayName: row.displayName,
            api,
            baseUrl,
            model: row.model,
            sealedKey: row.sealedKey,
          },
        });
      this.rows = next;
      this.gateway = gateway;
      return projectConnection(row);
    });
  }

  setEnabled(id: string, enabled: boolean, modelId?: string): Promise<ModelConnection> {
    return this.write(async () => {
      const saved = this.connection(id);
      // Without a model ID the switch applies to every model of the connection.
      const target = modelId === undefined ? undefined : findManaged(saved, modelId).id;
      const models = modelsOf(saved).map((item) =>
        target === undefined || item.id === target ? { ...item, enabled } : item,
      );
      await this.updateModels(saved, models);
      return projectConnection({ ...saved, model: packModels(models) });
    });
  }

  removeModel(id: string, modelId: string): Promise<void> {
    return this.write(async () => {
      const saved = this.connection(id);
      findManaged(saved, modelId);
      const models = modelsOf(saved).filter((model) => model.id !== modelId);
      await this.updateModels(saved, models);
    });
  }

  listWorkbenchProfiles() {
    const enabled = new Map(
      this.availableModels()
        .filter(({ model }) => isChatModel(model))
        .map(({ key, row }) => [key, row]),
    );
    return this.gateway.listProfiles().flatMap((profile) => {
      const row = enabled.get(profile.key);
      return row ? [{ ...profile, provider: row.displayName ?? row.id }] : [];
    });
  }

  listImageProfiles(): import("@cocraft/protocol").ImageModelProfile[] {
    return this.availableModels()
      .filter(({ model }) => model.kind === "image")
      .map(({ key, model, row }) => ({
        key,
        name: model.name ?? model.id,
        provider: row.displayName ?? row.id,
      }));
  }

  generateImage(
    { model: key, prompt }: GenerateImageInput,
    signal?: AbortSignal,
    references?: Blob[],
  ): Promise<GeneratedImage> {
    const item = this.availableModels().find(
      (entry) => entry.key === key && entry.model.kind === "image",
    );
    if (!item) throw new HarnessError("unknown_model", "This image model is unavailable");
    const { id, api, baseUrl, sealedKey } = item.row;
    return generateProviderImage(
      {
        baseUrl,
        apiKey: sealedKey
          ? unseal(this.encryptionKey(), { id, api, baseUrl }, sealedKey)
          : undefined,
      },
      item.model.id,
      prompt.trim(),
      signal,
      references,
    );
  }

  private connection(id: string): ConnectionRow {
    const row = this.rows.get(id);
    if (!row) throw new HarnessError("unknown_provider", "The model connection does not exist");
    return row;
  }

  private availableModels() {
    return [...this.rows.values()].flatMap((row) =>
      modelsOf(row)
        .filter((model) => model.enabled !== false)
        .map((model) => ({
          row,
          model,
          key: row.id + "/" + model.id,
        })),
    );
  }

  private async updateModels(row: ConnectionRow, models: ManagedModel[]): Promise<void> {
    const next = new Map(this.rows);
    if (models.length) next.set(row.id, { ...row, model: packModels(models) });
    else next.delete(row.id);
    const gateway = this.buildGateway(next);
    if (models.length) {
      await this.db
        .update(modelConnections)
        .set({ model: packModels(models) })
        .where(eq(modelConnections.id, row.id));
    } else {
      await this.db.delete(modelConnections).where(eq(modelConnections.id, row.id));
    }
    this.rows = next;
    this.gateway = gateway;
  }

  remove(id: string): Promise<void> {
    return this.write(async () => {
      if (!this.rows.has(id))
        throw new HarnessError("unknown_provider", "The model connection does not exist");
      const next = new Map(this.rows);
      next.delete(id);
      const gateway = this.buildGateway(next);
      await this.db.delete(modelConnections).where(eq(modelConnections.id, id));
      this.rows = next;
      this.gateway = gateway;
    });
  }

  private write<T>(operation: () => Promise<T>): Promise<T> {
    const result = this.writes.then(operation);
    this.writes = result.then(
      () => {},
      () => {},
    );
    return result;
  }

  private draft(
    id: string,
    input: ModelConnectionDraft,
    models: CustomProviderConfig["models"],
  ): CustomProviderConfig {
    let baseUrl: string;
    try {
      baseUrl = normalizeProviderUrl(input.api, input.baseUrl);
    } catch (error) {
      throw new HarnessError("invalid_model_connection", (error as Error).message);
    }

    const saved = this.rows.get(id);
    let apiKey = input.apiKey ?? undefined;
    if (saved?.sealedKey && input.apiKey === undefined) {
      if (saved.api !== input.api || saved.baseUrl !== baseUrl) {
        throw new HarnessError(
          "invalid_model_connection",
          "Enter the key again or clear it when changing the connection address or protocol",
        );
      }
      apiKey = unseal(this.encryptionKey(), saved, saved.sealedKey);
    }
    if (apiKey !== undefined && (!apiKey.trim() || /[\r\n]/.test(apiKey))) {
      throw new HarnessError("invalid_model_connection", "Enter a valid API key");
    }
    for (const model of models) {
      if (model.maxTokens > model.contextWindow) {
        throw new HarnessError(
          "invalid_model_connection",
          "Maximum output must fit within the context window",
        );
      }
    }
    return { id, api: input.api, baseUrl, apiKey, models };
  }

  private buildGateway(rows: ReadonlyMap<string, ConnectionRow>): ModelGateway {
    const managed = [...rows.values()].flatMap((row) => {
      const models = modelsOf(row)
        .filter(isChatModel)
        .filter((model) => model.enabled !== false);
      return models.length ? [{ row, models }] : [];
    });
    return validatedGateway({
      defaultModel: this.base.defaultModel,
      models: [
        ...this.base.models,
        ...managed.flatMap(({ row, models }) => models.map((model) => row.id + "/" + model.id)),
      ],
      providers: [
        ...(this.base.providers ?? []),
        ...managed.map(({ row, models }) => ({
          id: row.id,
          api: row.api,
          baseUrl: row.baseUrl,
          models,
          apiKey: row.sealedKey ? unseal(this.encryptionKey(), row, row.sealedKey) : undefined,
        })),
      ],
    });
  }

  private encryptionKey(): Buffer {
    if (!this.credentials) throw new ConfigError("Stored model keys require COCRAFT_MODEL_SECRET");
    return this.credentials.key;
  }
}

function validatedGateway(config: ModelGatewayConfig): ModelGateway {
  try {
    return createModelGateway(config);
  } catch (error) {
    if (!(error instanceof ConfigError)) throw error;
    throw new HarnessError("invalid_model_connection", error.message);
  }
}

function modelsOf(row: ConnectionRow): ManagedModel[] {
  return Array.isArray(row.model) ? row.model : [row.model];
}

function packModels(models: ManagedModel[]): ManagedModel | ManagedModel[] {
  return models.length === 1 ? models[0]! : models;
}

function isChatModel(model: ManagedModel): model is ManagedChatModel {
  return model.kind !== "image";
}

function invalidConnection(message: string): HarnessError {
  return new HarnessError("invalid_model_connection", message);
}

function findManaged(row: ConnectionRow, modelId?: string): ManagedModel {
  const models = modelsOf(row);
  if (modelId === undefined && models.length !== 1) throw invalidConnection("Choose a model ID");
  const model = modelId === undefined ? models[0] : models.find((item) => item.id === modelId);
  if (!model) throw new HarnessError("unknown_model", "The model does not exist");
  return model;
}

function projectConnection(row: ConnectionRow): ModelConnection {
  const { id, api, baseUrl, sealedKey } = row;
  return {
    id,
    ...(row.displayName ? { displayName: row.displayName } : {}),
    api,
    baseUrl,
    models: modelsOf(row),
    hasKey: sealedKey !== null,
  };
}

function connectionIdentity({ id, api, baseUrl }: Address): Buffer {
  return Buffer.from(JSON.stringify([id, api, baseUrl]));
}

export function seal(key: Buffer, address: Address, secret: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  cipher.setAAD(connectionIdentity(address));
  const encrypted = Buffer.concat([cipher.update(secret, "utf8"), cipher.final()]);
  return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64url");
}

export function unseal(key: Buffer, address: Address, value: string): string {
  try {
    const encrypted = Buffer.from(value, "base64url");
    const decipher = createDecipheriv("aes-256-gcm", key, encrypted.subarray(0, 12));
    decipher.setAAD(connectionIdentity(address));
    decipher.setAuthTag(encrypted.subarray(12, 28));
    return Buffer.concat([decipher.update(encrypted.subarray(28)), decipher.final()]).toString(
      "utf8",
    );
  } catch {
    throw new ConfigError("Cannot decrypt stored model credentials. Check COCRAFT_MODEL_SECRET");
  }
}

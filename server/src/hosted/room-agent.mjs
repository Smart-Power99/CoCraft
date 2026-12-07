import { z } from "zod";
import { ownGatewayURL } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { encryption } from "./secrets.mjs";

const behavior = {
  instructions: z.string().trim().max(4000),
  replyMode: z.enum(["automatic", "mention"]),
  cooldownSeconds: z.int().min(10).max(600),
  temperature: z.number().min(0).max(2).nullable(),
  maxOutputTokens: z.int().min(64).max(32_768).nullable(),
  disabledSkills: z.array(z.string().max(64)).max(256),
  vision: z.boolean().optional(),
  tools: z.boolean().optional(),
  contextWindow: z.int().min(1024).max(2_000_000).nullable().optional(),
};

export const roomAgentInput = z.discriminatedUnion("source", [
  z.strictObject({ ...behavior, source: z.literal("default") }),
  z.strictObject({
    ...behavior, source: z.literal("custom"),
    baseURL: z.string().trim().min(1).max(2048),
    chatModel: z.string().trim().min(1).max(180),
    apiKey: z.string().trim().max(4096).optional(),
  }),
]);

const defaults = {
  source: "default", instructions: "", replyMode: "automatic", cooldownSeconds: 30,
  temperature: null, maxOutputTokens: null, disabledSkills: [],
};

export function createRoomAgent(db, config, gateway, skills) {
  const keys = encryption(config.secret, "room-ai-key-v1");
  const read = db.prepare("SELECT settings, key_enc FROM room_agent WHERE id = 1");
  const write = db.prepare(`INSERT INTO room_agent (id, settings, key_enc) VALUES (1, ?, ?)
    ON CONFLICT(id) DO UPDATE SET settings = excluded.settings, key_enc = excluded.key_enc`);

  function current() {
    const row = read.get();
    return row ? { settings: JSON.parse(row.settings), key: row.key_enc } : { settings: defaults, key: null };
  }

  function available(settings) {
    return settings.source === "custom" || Boolean(config.defaultGateway);
  }

  function status() {
    const { settings } = current();
    return { available: available(settings), replyMode: settings.replyMode, cooldownSeconds: settings.cooldownSeconds };
  }

  function get() {
    const { settings, key } = current();
    return {
      ...settings,
      disabledSkills: settings.disabledSkills.filter(slug => skills.has(slug)),
      available: available(settings), hasApiKey: Boolean(key),
      platformModel: config.defaultGateway?.chatModel ?? null,
    };
  }

  return {
    get,
    status,
    save({ apiKey, ...settings }) {
      const disabled = [...new Set(settings.disabledSkills)];
      if (disabled.some(slug => !skills.has(slug))) fail("invalid_input", "没有找到选中的技能");
      const previous = current();
      let key = previous.key;
      if (settings.source === "custom") {
        settings.baseURL = ownGatewayURL(settings.baseURL, { keepPath: true });
        if (previous.key && settings.baseURL !== previous.settings.baseURL && apiKey === undefined) {
          fail("gateway_key_required");
        }
        key = apiKey === undefined ? previous.key : apiKey ? keys.encrypt(apiKey) : null;
      } else if (previous.settings.baseURL) {
        settings.baseURL = previous.settings.baseURL;
        settings.chatModel = previous.settings.chatModel;
      }
      write.run(JSON.stringify({ ...settings, disabledSkills: disabled, revision: crypto.randomUUID() }), key);
      return get();
    },
    select() {
      const { settings, key } = current();
      if (!available(settings)) fail("room_ai_unavailable");
      let model = config.defaultGateway;
      if (settings.source === "custom") {
        let apiKey = "";
        if (key) {
          try { apiKey = keys.decrypt(key); }
          catch { fail("room_ai_unavailable", "CoCraft AI 的密钥已失效，请管理员在设置中重新填写"); }
        }
        model = { baseURL: settings.baseURL, chatModel: settings.chatModel, apiKey, fetch: gateway.fetch };
      }
      return {
        ...model,
        ...(settings.vision !== undefined && { vision: settings.vision && (settings.source === "custom" || model.vision === true) }),
        ...(settings.tools !== undefined && { tools: settings.tools && model.tools !== false }),
        ...(settings.contextWindow && { contextWindow: Math.min(settings.contextWindow, model.contextWindow ?? settings.contextWindow) }),
        roomRevision: settings.revision,
        instructions: settings.instructions,
        disabledSkills: settings.disabledSkills,
        temperature: settings.temperature ?? undefined,
        maxOutputTokens: settings.maxOutputTokens ?? undefined,
      };
    },
  };
}

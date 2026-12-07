import { z } from "zod";
import { getLiteLLMModels, reasoningEfforts } from "../shared/litellm.mjs";
import { now } from "./db.mjs";
import { createUserGateway, ownGatewayURL } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { createRoomAgent } from "./room-agent.mjs";
import { encryption } from "./secrets.mjs";
import { chatProfile, routeModel } from "../harness/models/registry.mjs";

const gatewayFields = {
  baseURL: z.string().trim().min(1).max(2048),
  apiKey: z.string().trim().max(4096).optional(),
};
const modelId = z.string().trim().min(1).max(180);
export const modelInput = z.union([
  z.object({ source: z.literal("default") }),
  z.object({
    source: z.literal("own"), ...gatewayFields, chatModel: modelId,
    models: z.array(modelId).min(1).max(50).optional(),
    reasoningEfforts: reasoningEfforts.optional(),
    vision: z.boolean().optional(),
    activate: z.boolean().default(true),
  }),
  z.strictObject({ source: z.literal("own") }),
]);
export const checkModelInput = z.object(gatewayFields);
const skillSlug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/).max(64);
export const skillPreferenceInput = z.object({
  disabled: z.array(skillSlug).max(256),
  defaultSkill: skillSlug.nullable(),
});

export function readSkillPreferences(user) {
  return { disabled: JSON.parse(user.disabled_skills), defaultSkill: user.default_skill };
}

const readReasoning = user => JSON.parse(user.gateway_reasoning);
const effortsFor = (reasoning, model) => Object.hasOwn(reasoning, model) ? reasoning[model] : [];

export function quotaClock(timeZone) {
  const date = new Intl.DateTimeFormat("en-CA", {
    timeZone, year: "numeric", month: "2-digit", day: "2-digit",
  });
  const dayAt = time => date.format(time);
  let cached;
  return {
    dayAt,
    resetsAt(time, day) {
      if (cached?.day === day) return cached.iso;
      // The clock can jump at midnight due to DST. Find the first instant
      // whose local date differs instead of adding 24 hours to local midnight.
      let low = time, high = time + 48 * 60 * 60 * 1000;
      while (high - low > 1) {
        const middle = Math.floor((low + high) / 2);
        if (dayAt(middle) === day) low = middle;
        else high = middle;
      }
      const iso = new Date(high).toISOString();
      cached = { day, iso };
      return iso;
    },
  };
}

export function createModels(db, config, skills) {
  const userGateway = createUserGateway();
  const roomAgent = createRoomAgent(db, config, userGateway, skills);
  const keys = encryption(config.secret, "gateway-key-v1");
  const clock = quotaClock(config.timeZone);
  const personUsage = db.prepare("SELECT count FROM usage_daily WHERE user_id = ? AND day = ?");
  const used = (userId, day) => personUsage.get(userId, day)?.count ?? 0;
  const readUser = db.prepare("SELECT * FROM users WHERE id = ?");
  const totalUsage = db.prepare("SELECT coalesce(sum(count), 0) AS total FROM usage_daily WHERE day = ?");
  const charge = db.prepare(`INSERT INTO usage_daily (user_id, day, count) VALUES (?, ?, 1)
    ON CONFLICT(user_id, day) DO UPDATE SET count = count + 1`);
  const pendingUsage = db.prepare("INSERT INTO ai_pending_usage (message_id, user_id, day) VALUES (?, ?, ?)");
  const markOutput = db.prepare("UPDATE ai_pending_usage SET has_text = 1 WHERE message_id = ?");
  const removePending = db.prepare("DELETE FROM ai_pending_usage WHERE message_id = ? RETURNING user_id, day, has_text");
  const refund = db.prepare("UPDATE usage_daily SET count = count - 1 WHERE user_id = ? AND day = ? AND count > 0");

  function allowGateway() {
    if (!config.userGatewayAllowed) fail("user_gateway_disabled");
  }

  function sharedUsage(user) {
    const day = clock.dayAt(Date.now());
    const count = used(user.id, day);
    if (count >= config.dailyLimit) fail("quota_exceeded", `今天的共享 AI 额度已用完（${count}/${config.dailyLimit}）`);
    if (config.dailyTotalLimit && totalUsage.get(day).total >= config.dailyTotalLimit) fail("quota_exceeded_global");
    return { userId: user.id, day };
  }

  function me(user) {
    const time = Date.now();
    const day = clock.dayAt(time);
    const reasoningEffortsByModel = readReasoning(user);
    const configured = effortsFor(reasoningEffortsByModel, user.gateway_model);
    const activeEfforts = user.model_source === "own" ? configured : config.defaultGateway?.reasoningEfforts;
    const own = user.gateway_url && user.gateway_model ? {
      baseURL: user.gateway_url, chatModel: user.gateway_model, hasApiKey: Boolean(user.gateway_key_enc),
      models: JSON.parse(user.gateway_models),
      ...(Object.keys(reasoningEffortsByModel).length > 0 && { reasoningEffortsByModel }),
      vision: Boolean(user.gateway_vision),
    } : null;
    return {
      id: user.id, name: user.nickname, isAdmin: Boolean(user.is_admin),
      skillPreferences: readSkillPreferences(user),
      model: {
        source: user.model_source, defaultAvailable: Boolean(config.defaultGateway),
        vision: user.model_source === "own" ? Boolean(own?.vision) : Boolean(config.defaultGateway?.vision),
        userGatewayAllowed: config.userGatewayAllowed, own,
        ...(activeEfforts?.length > 0 && { reasoningEfforts: activeEfforts }),
        quota: { used: used(user.id, day), limit: config.dailyLimit, resetsAt: clock.resetsAt(time, day) },
      },
    };
  }

  return {
    me,
    roomAgent,
    close: userGateway.close,
    set(user, input) {
      if (input.source === "default") {
        db.prepare("UPDATE users SET model_source = 'default', updated_at = ? WHERE id = ?").run(now(), user.id);
      } else if (!("baseURL" in input)) {
        allowGateway();
        if (!user.gateway_url || !user.gateway_model) fail("model_not_configured");
        db.prepare("UPDATE users SET model_source = 'own', updated_at = ? WHERE id = ?").run(now(), user.id);
      } else {
        allowGateway();
        const baseURL = ownGatewayURL(input.baseURL);
        if (user.gateway_key_enc && user.gateway_url !== baseURL && input.apiKey === undefined) {
          fail("gateway_key_required");
        }
        const encrypted = input.apiKey === undefined ? user.gateway_key_enc
          : input.apiKey ? keys.encrypt(input.apiKey) : null;
        const previous = baseURL === user.gateway_url ? JSON.parse(user.gateway_models) : [];
        const models = input.models ?? [...new Set([input.chatModel, ...previous])].slice(0, 50);
        if (!models.includes(input.chatModel) || new Set(models).size !== models.length) {
          fail("invalid_input", "模型 ID 不能重复，默认模型须在已保存列表里");
        }
        const previousEfforts = baseURL === user.gateway_url ? Object.entries(readReasoning(user)) : [];
        const efforts = new Map(previousEfforts.filter(([id]) => models.includes(id)));
        if (input.reasoningEfforts?.length) efforts.set(input.chatModel, [...new Set(input.reasoningEfforts)]);
        else if (input.reasoningEfforts) efforts.delete(input.chatModel);
        // 看图能力只记在当前默认模型上，换了模型需要重新声明。
        const sameModel = user.gateway_url === baseURL && user.gateway_model === input.chatModel;
        const vision = input.vision ?? (sameModel && Boolean(user.gateway_vision));
        db.prepare(`UPDATE users SET model_source = ?, gateway_url = ?, gateway_model = ?,
          gateway_key_enc = ?, gateway_models = ?, gateway_reasoning = ?, gateway_vision = ?, updated_at = ? WHERE id = ?`)
          .run(input.activate ? "own" : user.model_source, baseURL, input.chatModel,
            encrypted, JSON.stringify(models), JSON.stringify(Object.fromEntries(efforts)), Number(vision), now(), user.id);
      }
      return me(readUser.get(user.id));
    },
    setSkillPreferences(user, { disabled, defaultSkill }, skills) {
      const unique = [...new Set(disabled)];
      if (unique.some(slug => !skills.has(slug)) ||
          (defaultSkill && !["auto", "none"].includes(defaultSkill) &&
            (!skills.has(defaultSkill) || unique.includes(defaultSkill)))) {
        fail("invalid_input", "请选择可用的技能，默认技能需要启用");
      }
      db.prepare("UPDATE users SET disabled_skills = ?, default_skill = ?, updated_at = ? WHERE id = ?")
        .run(JSON.stringify(unique), defaultSkill, now(), user.id);
      return me(readUser.get(user.id));
    },
    async check(user, input, signal) {
      allowGateway();
      const baseURL = ownGatewayURL(input.baseURL);
      try {
        let { apiKey } = input;
        if (apiKey === undefined && baseURL === user.gateway_url && user.gateway_key_enc) {
          apiKey = keys.decrypt(user.gateway_key_enc);
        }
        return await getLiteLLMModels({ baseURL, apiKey, fetch: userGateway.fetch, signal });
      } catch {
        fail("gateway_unreachable");
      }
    },
    selectForReply(user, reservation, selected, required) {
      if (user.model_source === "own") {
        allowGateway();
        if (!user.gateway_url || !user.gateway_model) fail("model_not_configured");
        const model = selected ?? user.gateway_model;
        if (selected && !JSON.parse(user.gateway_models).includes(selected)) fail("model_incompatible", "请求的模型不在个人网关的已配置列表中");
        let apiKey = "";
        if (user.gateway_key_enc) {
          try { apiKey = keys.decrypt(user.gateway_key_enc); }
          catch { fail("model_not_configured", "个人网关的密钥已失效，请在设置里重新填写"); }
        }
        return { baseURL: user.gateway_url, apiKey, chatModel: model, fetch: userGateway.fetch,
          reasoningEfforts: effortsFor(readReasoning(user), model), vision: model === user.gateway_model && Boolean(user.gateway_vision) };
      }
      if (!config.defaultGateway) fail("default_model_unavailable");
      const primary = config.defaultGateway;
      let model = primary;
      if (required || selected) {
        const alternatives = (config.alternateModels ?? []).map(option => ({ ...primary, contextWindow: undefined, ...option }));
        const choices = [primary, ...alternatives].map(settings => ({ id: settings.chatModel, profile: chatProfile(settings), settings }));
        try { model = routeModel(choices, { selected, required: required ?? ["text"] }).settings; }
        catch { fail("model_incompatible", "没有可用于本次任务的已配置平台模型，请检查所选模型及能力要求。"); }
      }
      return { ...model, usage: reservation ?? sharedUsage(user) };
    },
    sharedUsage,
    reserve(messageId, { usage }) {
      if (!usage) return;
      charge.run(usage.userId, usage.day);
      pendingUsage.run(messageId, usage.userId, usage.day);
    },
    markOutput: messageId => markOutput.run(messageId),
    settle(messageId, failed) {
      const pending = removePending.get(messageId);
      if (failed && pending && !pending.has_text) refund.run(pending.user_id, pending.day);
    },
  };
}

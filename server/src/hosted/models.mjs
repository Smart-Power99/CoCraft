import { z } from "zod";
import { getLiteLLMModels } from "../shared/litellm.mjs";
import { now } from "./db.mjs";
import { createUserGateway, ownGatewayURL } from "./gateway.mjs";
import { fail } from "./http.mjs";
import { encryption } from "./secrets.mjs";

const gatewayFields = {
  baseURL: z.string().trim().min(1).max(2048),
  apiKey: z.string().trim().max(4096).optional(),
};
export const modelInput = z.discriminatedUnion("source", [
  z.object({ source: z.literal("default") }),
  z.object({ source: z.literal("own"), ...gatewayFields, chatModel: z.string().trim().min(1).max(180), vision: z.boolean().optional() }),
]);
export const checkModelInput = z.object(gatewayFields);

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

export function createModels(db, config) {
  const userGateway = createUserGateway();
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

  function me(user) {
    const time = Date.now();
    const day = clock.dayAt(time);
    const own = user.gateway_url && user.gateway_model ? {
      baseURL: user.gateway_url, chatModel: user.gateway_model, hasApiKey: Boolean(user.gateway_key_enc),
      vision: Boolean(user.gateway_vision),
    } : null;
    return {
      id: user.id, name: user.nickname, isAdmin: Boolean(user.is_admin),
      model: {
        source: user.model_source, defaultAvailable: Boolean(config.defaultGateway),
        vision: user.model_source === "own" ? Boolean(own?.vision) : Boolean(config.defaultGateway?.vision),
        userGatewayAllowed: config.userGatewayAllowed, own,
        quota: { used: used(user.id, day), limit: config.dailyLimit, resetsAt: clock.resetsAt(time, day) },
      },
    };
  }

  return {
    me,
    close: userGateway.close,
    set(user, input) {
      if (input.source === "default") {
        db.prepare("UPDATE users SET model_source = 'default', updated_at = ? WHERE id = ?").run(now(), user.id);
      } else {
        allowGateway();
        const baseURL = ownGatewayURL(input.baseURL);
        if (user.gateway_key_enc && user.gateway_url !== baseURL && input.apiKey === undefined) {
          fail("gateway_key_required");
        }
        const encrypted = input.apiKey === undefined ? user.gateway_key_enc
          : input.apiKey ? keys.encrypt(input.apiKey) : null;
        const sameModel = user.gateway_url === baseURL && user.gateway_model === input.chatModel;
        const vision = input.vision ?? (sameModel && Boolean(user.gateway_vision));
        db.prepare(`UPDATE users SET model_source = 'own', gateway_url = ?, gateway_model = ?,
          gateway_key_enc = ?, gateway_vision = ?, updated_at = ? WHERE id = ?`)
          .run(baseURL, input.chatModel, encrypted, Number(vision), now(), user.id);
      }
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
    selectForReply(user) {
      if (user.model_source === "own") {
        allowGateway();
        if (!user.gateway_url || !user.gateway_model) fail("model_not_configured");
        let apiKey = "";
        if (user.gateway_key_enc) {
          try { apiKey = keys.decrypt(user.gateway_key_enc); }
          catch { fail("model_not_configured", "个人网关的密钥已失效，请在设置里重新填写"); }
        }
        return {
          baseURL: user.gateway_url, apiKey, chatModel: user.gateway_model,
          vision: Boolean(user.gateway_vision), fetch: userGateway.fetch,
        };
      }
      if (!config.defaultGateway) fail("default_model_unavailable");
      const day = clock.dayAt(Date.now());
      const count = used(user.id, day);
      if (count >= config.dailyLimit) fail("quota_exceeded", `今天的默认模型额度已用完（${count}/${config.dailyLimit}）`);
      if (config.dailyTotalLimit && totalUsage.get(day).total >= config.dailyTotalLimit) fail("quota_exceeded_global");
      return { ...config.defaultGateway, usage: { userId: user.id, day } };
    },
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

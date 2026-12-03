import { isApiError } from "../api/types";

export function validateNickname(raw: string): string | null {
  const normalized = raw.normalize("NFKC").trim();
  if (normalized.length < 1 || normalized.length > 20) {
    return "昵称长度需在 1 到 20 个字之间。";
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized) || normalized.includes("@")) {
    return "昵称不能包含控制字符或 @。";
  }
  return null;
}

export function validatePassword(password: string): string | null {
  if (password.length < 8) {
    return "密码至少需要 8 位。";
  }
  if (password.length > 128) {
    return "密码不能超过 128 位。";
  }
  return null;
}

export function validateRoomName(raw: string): string | null {
  const trimmed = raw.trim();
  if (trimmed.length < 1 || trimmed.length > 40) {
    return "房间名需在 1 到 40 个字之间。";
  }
  return null;
}

export function formatRoleLabel(role: "owner" | "editor" | "viewer"): string {
  if (role === "owner") return "房主";
  if (role === "editor") return "编辑";
  return "只读";
}

export function formatErrorMessage(error: unknown, fallback = "操作失败，请稍后重试。"): string {
  if (!isApiError(error)) {
    return fallback;
  }
  if (error.message && error.message.trim()) {
    return error.message;
  }
  switch (error.code) {
    case "setup_code_invalid":
      return "设置码不对，请看服务器启动日志。";
    case "bad_credentials":
      return "昵称或密码不对。";
    case "nickname_taken":
      return "这个昵称已经有人用了，换一个吧。";
    case "ai_busy":
      return "房间里 AI 正在忙碌，请稍后再试。";
    case "ai_capacity":
      return "现在用 AI 的人太多，稍后再试。";
    default:
      return fallback;
  }
}

export const aiMention = /(^|[\s\p{P}\p{Script=Han}])@CoCraft[ \t]+AI(?=[\s\p{P}\p{Script=Han}]|$)[ \t，,：:]*/iu;

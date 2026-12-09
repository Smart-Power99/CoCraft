import { reasoningEffortLabels, type ReasoningEffort } from "../api/types";

type HomeDraft = { text: string; reasoningEffort?: ReasoningEffort };

// 草稿与首条消息配置保存在当前标签页，正文不放入 URL。
const key = (chatId: string) => `cocraft:home-draft:v2:${chatId}`;
const legacyKey = (chatId: string) => `cocraft:home-draft:${chatId}`;

export function stashHomeDraft(chatId: string, draft: HomeDraft): void {
  try {
    window.sessionStorage.setItem(key(chatId), JSON.stringify(draft));
  } catch {
    // 存储可能被浏览器禁用。
  }
}

export function peekHomeDraft(chatId: string): HomeDraft | undefined {
  try {
    const stored = window.sessionStorage.getItem(key(chatId));
    if (!stored) {
      const text = window.sessionStorage.getItem(legacyKey(chatId));
      return text ? { text } : undefined;
    }
    const draft = JSON.parse(stored);
    if (typeof draft?.text !== "string" || !draft.text) return undefined;
    const reasoningEffort = typeof draft.reasoningEffort === "string" && Object.hasOwn(reasoningEffortLabels, draft.reasoningEffort)
      ? draft.reasoningEffort as ReasoningEffort : undefined;
    return { text: draft.text, reasoningEffort };
  } catch {
    return undefined;
  }
}

export function clearHomeDraft(chatId: string): void {
  try {
    window.sessionStorage.removeItem(key(chatId));
    window.sessionStorage.removeItem(legacyKey(chatId));
  } catch {
    // 存储不可用时没有可清理的草稿。
  }
}

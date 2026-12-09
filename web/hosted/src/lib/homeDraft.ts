// 首页输入先落在 sessionStorage，再进入新建的个人对话：正文不进 URL，刷新也不丢。
const key = (chatId: string) => `cocraft:home-draft:${chatId}`;

export function stashHomeDraft(chatId: string, text: string): void {
  try {
    window.sessionStorage.setItem(key(chatId), text);
  } catch {
    // 存储被禁用时直接进入空对话，用户可重新输入。
  }
}

export function peekHomeDraft(chatId: string): string | undefined {
  try {
    return window.sessionStorage.getItem(key(chatId)) || undefined;
  } catch {
    return undefined;
  }
}

export function clearHomeDraft(chatId: string): void {
  try {
    window.sessionStorage.removeItem(key(chatId));
  } catch {
    // 无需处理：存储不可用时本来就没有暂存。
  }
}

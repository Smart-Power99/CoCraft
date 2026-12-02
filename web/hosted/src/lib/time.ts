function pad2(n: number): string {
  return String(n).padStart(2, "0");
}

function formatHM(date: Date): string {
  return `${pad2(date.getHours())}:${pad2(date.getMinutes())}`;
}

export function isSameDay(a: Date, b: Date): boolean {
  return (
    a.getFullYear() === b.getFullYear() &&
    a.getMonth() === b.getMonth() &&
    a.getDate() === b.getDate()
  );
}

function isYesterday(date: Date, now: Date): boolean {
  const yesterday = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1);
  return isSameDay(date, yesterday);
}

/**
 * Room list item timestamp: 14:22 / 昨天 / 11月28日 / 2025年11月28日
 */
export function formatRoomListTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  if (isSameDay(date, now)) {
    return formatHM(date);
  }
  if (isYesterday(date, now)) {
    return "昨天";
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日`;
}

/**
 * Timeline divider timestamp per UI spec 4.1:
 * 今天 14:08 / 昨天 21:30 / 11月28日 09:15 / 2025年11月28日 09:15
 */
export function formatDividerTime(iso: string, now = new Date()): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hm = formatHM(date);
  if (isSameDay(date, now)) {
    return `今天 ${hm}`;
  }
  if (isYesterday(date, now)) {
    return `昨天 ${hm}`;
  }
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

/**
 * AI block header timestamp: 14:22
 */
export function formatAiTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  return formatHM(date);
}

/**
 * Confirmation timestamp: 14:55 (today) / 昨天 14:55 / 11月28日 14:55 / 2025年11月28日 14:55
 */
export function formatConfirmTime(iso: string | undefined, now = new Date()): string {
  if (!iso) return "";
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const hm = formatHM(date);
  if (isSameDay(date, now)) return hm;
  if (isYesterday(date, now)) return `昨天 ${hm}`;
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

/**
 * Invite remaining duration: 还剩 6 天 / 还剩 5 小时 / 还剩 20 分钟 / 即将过期
 */
export function formatInviteRemaining(expiresAt: string, now = Date.now()): string {
  const target = new Date(expiresAt).getTime();
  if (Number.isNaN(target)) return "";
  const diffMs = target - now;
  if (diffMs <= 60_000) return "即将过期";
  const minutes = Math.floor(diffMs / 60_000);
  if (minutes < 60) return `还剩 ${minutes} 分钟`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `还剩 ${hours} 小时`;
  const days = Math.ceil(diffMs / (24 * 60 * 60 * 1000));
  return `还剩 ${days} 天`;
}

export function formatExpiryDate(expiresAt: string, now = new Date()): string {
  const date = new Date(expiresAt);
  if (Number.isNaN(date.getTime())) return "";
  const hm = formatHM(date);
  if (date.getFullYear() === now.getFullYear()) {
    return `${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
  }
  return `${date.getFullYear()}年${date.getMonth() + 1}月${date.getDate()}日 ${hm}`;
}

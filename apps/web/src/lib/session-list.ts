import type { Session } from "@cocraft/protocol";
export function sessionTime(value: string, now = new Date()) {
  const date = new Date(value);
  if (date.toDateString() === now.toDateString()) {
    return date.toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit", hour12: false });
  }
  return date.toLocaleDateString("zh-CN", {
    ...(date.getFullYear() !== now.getFullYear() && { year: "numeric" }),
    month: "short",
    day: "numeric",
  });
}

export function groupSessions(
  sessions: Session[],
  now = new Date(),
): { label: string; items: Session[] }[] {
  const start = (days: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() - days).getTime();
  const today = start(0),
    yesterday = start(1),
    week = start(6);
  const groups = [
    { label: "今天", items: [] as Session[] },
    { label: "昨天", items: [] as Session[] },
    { label: "最近 7 天", items: [] as Session[] },
    { label: "更早", items: [] as Session[] },
  ];
  for (const session of sessions) {
    const at = Date.parse(session.updatedAt);
    const group = at >= today ? 0 : at >= yesterday ? 1 : at >= week ? 2 : 3;
    groups[group]!.items.push(session);
  }
  return groups.filter((group) => group.items.length > 0);
}

export function matchesSession(
  session: Pick<Session, "title" | "projectName">,
  draft: string,
  needle: string,
) {
  return (
    !needle ||
    [session.title || "新对话", session.projectName, draft].some((value) =>
      value?.toLowerCase().includes(needle),
    )
  );
}

// Pages can overlap when a conversation receives a reply between requests.
export function combineSessions(current: Session[], page: Session[]) {
  const byId = new Map(current.map((s) => [s.id, s]));
  for (const session of page) if (!byId.has(session.id)) byId.set(session.id, session);
  return [...byId.values()].sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt));
}

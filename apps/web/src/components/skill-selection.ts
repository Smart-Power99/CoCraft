import type { SkillSummary } from "@cocraft/protocol";
export function skillDetail(s: SkillSummary) {
  return [s.description, ...(s.toolNames ?? [])].join(" · ");
}
export type Group = { name: string; ids: string[]; team?: string };
export const isAddedSkill = (id: string) => id.startsWith("user-");
export const key = (account: string) => "cocraft.skill-groups." + account;
export function groups(account: string): Group[] {
  try {
    const data = JSON.parse(localStorage.getItem(key(account)) ?? "[]");
    return Array.isArray(data)
      ? data.filter(
          (g) =>
            typeof g?.name === "string" &&
            (g.team === undefined || typeof g.team === "string") &&
            Array.isArray(g.ids) &&
            new Set(g.ids).size === g.ids.length &&
            (g.ids.length > 0 || !!g.team) &&
            g.ids.length <= 32 &&
            g.ids.every(
              (id: unknown) =>
                typeof id === "string" &&
                /^[a-z][a-z0-9-]{0,70}$/.test(id) &&
                !id.startsWith("mcp-"),
            ),
        )
      : [];
  } catch {
    return [];
  }
}
export function titleFor(account: string, ids: string[]) {
  return groups(account).find(
    (g) => !g.team && g.ids.length === ids.length && g.ids.every((id) => ids.includes(id)),
  )?.name;
}

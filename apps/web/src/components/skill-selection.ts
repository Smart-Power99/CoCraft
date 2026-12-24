export type Group = { name: string; ids: string[] };
export const isAddedSkill = (id: string) => id.startsWith("user-");
export const key = (account: string) => "cocraft.skill-groups." + account;
export function groups(account: string): Group[] {
  try {
    const data = JSON.parse(localStorage.getItem(key(account)) ?? "[]");
    return Array.isArray(data)
      ? data.filter(
          (g) =>
            typeof g?.name === "string" &&
            Array.isArray(g.ids) &&
            new Set(g.ids).size === g.ids.length &&
            g.ids.length >= 2 &&
            g.ids.length <= 32 &&
            g.ids.every((id: unknown) => typeof id === "string" && isAddedSkill(id)),
        )
      : [];
  } catch {
    return [];
  }
}
export function titleFor(account: string, ids: string[]) {
  return (
    groups(account).find(
      (g) => g.ids.length === ids.length && g.ids.every((id) => ids.includes(id)),
    )?.name ?? "技能组"
  );
}

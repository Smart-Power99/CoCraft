import {
  agentLabel,
  resolveMember,
  rosterLimit,
  type AgentProfile,
  type AgentRoster,
} from "@cocraft/protocol";
import type { Group } from "./skill-selection.ts";

export const coordinator =
  "按用户目标组织指定成员。需要协作时使用 delegate_task，按职责把本轮 Skills 的 ID 分给对应成员，检查交付后汇总。不要声称未实际发生的委派。";
export function sameMembers(left: string[], right: string[]) {
  return left.length === right.length && left.every((n) => right.includes(n));
}
export function prepareComposition(
  roster: AgentRoster,
  members: string[],
  ids: string[],
  name: string,
  base?: AgentProfile,
) {
  const unique = [...new Set(members)];
  if (unique.length > rosterLimit) throw Error("团队最多 31 位成员");
  const people = unique.map((n) => {
    const a = resolveMember(roster.agents, n);
    if (!a || a.members?.length) throw Error("成员已变更，请重新选择");
    return a;
  });
  let agent: AgentProfile | undefined;
  if (base && sameMembers(base.members ?? [base.name], unique)) agent = base;
  else if (people.length === 1 && !people[0]!.name.startsWith("✦")) agent = people[0];
  else if (unique.length)
    agent = roster.agents.find(
      (a) => a.members && a.instructions === coordinator && sameMembers(a.members, unique),
    );
  let update: AgentRoster | undefined;
  if (unique.length && !agent) {
    const names = new Set(roster.agents.map((a) => a.name.toLowerCase()));
    if (roster.agents.filter((a) => !a.name.startsWith("✦")).length >= 32)
      throw Error("账号已有 32 个角色或团队，请先在角色管理中整理");
    const stem =
      (name || unique.map((n) => n.replace(/^✦/, "")).join("_"))
        .replace(/[^a-zA-Z0-9_一-龥-]/g, "")
        .slice(0, 17) || "共创";
    let title = stem;
    for (let n = 2; names.has(title.toLowerCase()); n++) title = stem + "_" + n;
    agent = { name: title, face: "🦉", members: unique, instructions: coordinator };
    update = { ...roster, agents: [...roster.agents, agent] };
  }
  if (new Set([...ids, ...(agent?.skillIds ?? [])]).size > 32)
    throw Error("包含角色自带的 Skills 后最多可选 32 项");
  if (agent?.members?.length && ids.some((id) => id.startsWith("mcp-")))
    throw Error("固定团队暂不支持 MCP，请先移除对应工具");
  return { agent, update, label: agent ? agentLabel(agent) : undefined };
}
export function matchesGroup(g: Group, label: string | undefined, ids: string[]) {
  return (
    g.team === label &&
    sameMembers(
      g.ids,
      ids.filter((id) => !id.startsWith("mcp-")),
    )
  );
}

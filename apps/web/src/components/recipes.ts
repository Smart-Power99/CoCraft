import { teamPresets, type SkillSummary } from "@cocraft/protocol";
import type { Group } from "./skill-selection.ts";

export type Recipe = Group & { art?: number; about: string; members: readonly string[] };
const catalog = [
  {
    name: "产品原型",
    team: "✦ 产品设计",
    ids: ["html", "text"],
    about: "梳理需求，搭建可交互网页",
  },
  {
    name: "调研决策",
    team: "✦ 研究决策",
    ids: ["extract", "pdf", "word"],
    about: "比对资料，整理决策报告",
  },
  { name: "内容创作", team: "✦ 内容创作", ids: ["word", "text"], about: "从选题、撰稿到校对" },
  { name: "表格分析", team: "✦ 研究决策", ids: ["excel", "text"], about: "核对数据，提炼业务结论" },
];
export function recipes(saved: Group[], skills: SkillSummary[]): Recipe[] {
  const available = new Set(skills.map((s) => s.id));
  return [
    ...saved.map((g) => ({
      ...g,
      about:
        g.ids.map((id) => skills.find((s) => s.id === id)?.name ?? id).join(" · ") || g.team || "",
      members: [],
    })),
    ...catalog
      .map((g, art) => ({
        ...g,
        art,
        ids: g.ids.filter((id) => available.has(id)),
        members: teamPresets.find((p) => p.label === g.team)!.members,
      }))
      .filter((g) => g.ids.length),
  ];
}
export function slashToken(value: string, cursor: number) {
  const match = value
    .slice(0, cursor)
    .match(/(?:^|[\s\p{Script=Han}，。！？：；、])([/／$])([\p{L}\p{N}_.-]*)$/u);
  if (!match) return;
  return { start: cursor - match[2]!.length - 1, end: cursor, query: match[2]!.toLowerCase() };
}
export function findSkills(skills: SkillSummary[], query: string) {
  const score = (s: SkillSummary) => {
    const terms = [s.name, s.id, s.id.replace(/^user-/, "")].map((v) => v.toLowerCase());
    if (!query) return s.installed ? 0 : 1;
    if (terms.includes(query)) return 0;
    if (terms.some((v) => v.startsWith(query))) return 1;
    if (terms.some((v) => v.includes(query))) return 2;
    return s.description.toLowerCase().includes(query) ? 3 : 4;
  };
  return skills
    .filter((s) => !s.id.startsWith("mcp-") && score(s) < 4)
    .sort((a, b) => score(a) - score(b));
}

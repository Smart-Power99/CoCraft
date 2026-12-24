import { groups, isAddedSkill, type Group } from "./skill-selection.ts";
import { useRef, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  Bot,
  Users,
  Box,
  Check,
  Paperclip,
  Plus,
  Settings2,
  Lightbulb,
  Target,
  FileText,
  Image,
  Table,
  FilePenLine,
  BookOpen,
  Blocks,
  Plug,
  Code,
  Files,
} from "lucide-react";
import type { SkillSummary } from "@cocraft/protocol";

const icons: Record<string, [typeof Image, string]> = {
  imagegen: [Image, "#9773dd"],
  word: [FileText, "#5086e9"],
  pdf: [BookOpen, "#e36056"],
  excel: [Table, "#449a62"],
  text: [FilePenLine, "#3997a6"],
  html: [Code, "#db883e"],
  extract: [Files, "#7687bc"],
};
const aliases: Record<string, string> = {
  images: "imagegen",
  documents: "word",
  spreadsheets: "excel",
  editor: "text",
};
export function PluginIcon({ id, size = 17 }: { id: string; size?: number }) {
  const [Icon, color] = icons[aliases[id] ?? id] ?? [
    id.startsWith("mcp-") ? Plug : Blocks,
    "currentColor",
  ];
  return <Icon aria-hidden size={size} color={color} style={{ flexShrink: 0 }} />;
}

const item =
  "flex min-h-8 cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-[13px] outline-none data-[highlighted]:bg-hover data-[disabled]:cursor-default data-[disabled]:opacity-50";
const group = "px-2.5 pb-1 pt-1.5 text-xs font-medium text-muted";
export function PluginPicker({
  account,
  recentSkills,
  guest = false,
  openGroups,
  team,
  agents,
  skills,
  current,
  plan,
  onMode,
  select,
  manage,
  attach,
  full,
  busy,
}: {
  account?: string;
  recentSkills?: string[];
  guest?: boolean;
  openGroups?: () => void;
  agents?: () => void;
  team?: () => void;
  skills: SkillSummary[] | null;
  plan: boolean;
  onMode: (mode: "plan-mode" | "goal") => void;
  current: string[];
  select: (ids: string[]) => void;
  manage: (() => void) | undefined;
  attach: () => void;
  full: boolean;
  busy: boolean;
}) {
  const [saved, setSaved] = useState<Group[]>([]);
  const added = skills?.filter((s) => s.installed && isAddedSkill(s.id)) ?? [];
  const previous = recentSkills?.filter(isAddedSkill) ?? [];
  const retained = current.filter((id) => !isAddedSkill(id));
  const picked = current.filter(isAddedSkill);
  const shortcuts =
    previous.length &&
    !saved.some(
      (g) => g.ids.length === previous.length && g.ids.every((id) => previous.includes(id)),
    )
      ? [{ name: "复用最近技能", ids: previous }, ...saved]
      : saved;
  const trigger = useRef<HTMLButtonElement>(null);
  const [allowFlip, setAllowFlip] = useState(false);
  const [skillsOnly, setSkillsOnly] = useState(false);

  return (
    <>
      <Menu.Root
        modal={false}
        onOpenChange={(open) => {
          if (!open || !trigger.current) return;
          setSaved(account ? groups(account) : []);
          setSkillsOnly(trigger.current.dataset.skillsOnly === "true");
          delete trigger.current.dataset.skillsOnly;
          const viewport = window.visualViewport;
          const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
          // Prefer a scrollable menu below unless there is too little room for the first few actions.
          setAllowFlip(bottom - trigger.current.getBoundingClientRect().bottom < 200);
        }}
      >
        <Menu.Trigger
          ref={trigger}
          data-plugin-trigger=""
          aria-label={guest ? "技能与附件" : "添加文件或使用插件"}
          title={guest ? "选择技能或添加附件" : "添加文件或使用插件 (/)"}
          style={{
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            gap: 4,
            fontSize: 13,
            width: guest ? 62 : 32,
            height: 32,
            flexShrink: 0,
            borderRadius: 16,
            cursor: "pointer",
            background: "color-mix(in srgb,currentColor 6%,transparent)",
            color: "inherit",
          }}
        >
          <Plus size={guest ? 16 : 19} />
          {guest && "技能"}
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner
            side="bottom"
            collisionAvoidance={{ side: allowFlip ? "flip" : "none", align: "shift" }}
            align="start"
            sideOffset={10}
            collisionPadding={12}
            className="z-40"
          >
            <Menu.Popup
              finalFocus={false}
              className="max-h-[min(410px,var(--available-height))] w-[min(550px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-panel p-1.5 text-fg shadow-lift outline-none"
            >
              {!skillsOnly && (
                <Menu.Group>
                  <Menu.Item className={item} onClick={() => onMode("plan-mode")}>
                    <Lightbulb size={15} />
                    Plan
                    <span className="text-muted">
                      {plan ? "退出计划模式" : "只读分析，先制定计划"}
                    </span>
                    {plan && <Check size={15} />}
                  </Menu.Item>
                  <Menu.Item className={item} onClick={() => onMode("goal")}>
                    <Target size={15} />
                    目标<span className="text-muted">明确目标</span>
                  </Menu.Item>
                  {agents && (
                    <Menu.Item className={item} disabled={busy} onClick={agents}>
                      <Bot size={15} />
                      Agents<span className="text-muted">选择或新建 Agent</span>
                    </Menu.Item>
                  )}
                  {openGroups && (
                    <Menu.Item className={item} disabled={busy} onClick={openGroups}>
                      <Blocks size={15} />
                      Skills<span className="truncate text-muted">选择技能或搭配技能组</span>
                    </Menu.Item>
                  )}
                  {team && !plan && (
                    <Menu.Item className={item} disabled={busy} onClick={team}>
                      <Users size={15} />
                      自动组队<span className="truncate text-muted">按目标分工并整合成果</span>
                    </Menu.Item>
                  )}
                  <Menu.GroupLabel className={group}>添加</Menu.GroupLabel>
                  <Menu.Item disabled={full} className={item} onClick={attach}>
                    <Paperclip size={15} />
                    {full ? "附件数量已达上限" : "添加文件或图片"}
                  </Menu.Item>
                  {manage && (
                    <Menu.Item className={item} onClick={manage}>
                      <Settings2 size={15} />
                      管理插件<span className="truncate text-muted">应用和 MCP</span>
                    </Menu.Item>
                  )}
                </Menu.Group>
              )}
              {skillsOnly && openGroups && (
                <Menu.Item className={item} disabled={busy} onClick={openGroups}>
                  <Blocks size={15} />
                  Skills<span className="truncate text-muted">选择技能或搭配技能组</span>
                </Menu.Item>
              )}
              {account && shortcuts.length > 0 && (
                <Menu.Group>
                  <Menu.GroupLabel className={group}>技能组</Menu.GroupLabel>
                  {shortcuts.map((g, i) => {
                    const active =
                      g.ids.length === picked.length && g.ids.every((id) => picked.includes(id));
                    const missing = g.ids.some((id) => !added.some((s) => s.id === id));
                    const limited = retained.length + g.ids.length > 32;
                    return (
                      <Menu.Item
                        key={i}
                        className={item}
                        disabled={busy || missing || limited}
                        label={g.name}
                        onClick={() => select(active ? retained : [...retained, ...g.ids])}
                      >
                        <Blocks size={15} className="shrink-0" />
                        <span className="max-w-[48%] shrink-0 truncate font-medium">{g.name}</span>
                        <span className="truncate text-muted">
                          {missing
                            ? "含失效项，请在 Skills 中编辑"
                            : limited
                              ? "超出本轮上限"
                              : g.ids.map((id) => added.find((s) => s.id === id)?.name).join("、")}
                        </span>
                        {active && <Check size={14} className="ml-auto shrink-0" />}
                      </Menu.Item>
                    );
                  })}
                </Menu.Group>
              )}
              {[guest ? "通用能力" : "", "已安装技能", "MCP"].map((label, i) => {
                if (!label) return null;
                const list = skills?.filter(
                  (s) => (s.id.startsWith("mcp-") ? 2 : s.installed ? 1 : 0) === i,
                );
                if (!list?.length) return null;
                return (
                  <Menu.Group key={label}>
                    <Menu.GroupLabel className={group}>{label}</Menu.GroupLabel>
                    {list.map((s) => (
                      <Menu.Item
                        key={s.id}
                        disabled={busy || (!current.includes(s.id) && current.length >= 32)}
                        className={item}
                        label={s.name}
                        title={s.name + " · " + s.description}
                        onClick={() =>
                          select(
                            current.includes(s.id)
                              ? current.filter((id) => id !== s.id)
                              : [...current, s.id],
                          )
                        }
                      >
                        <PluginIcon size={15} id={s.id} />
                        <span className="max-w-[55%] shrink-0 truncate font-medium">{s.name}</span>
                        <span className="truncate text-muted">{s.description}</span>
                        {current.includes(s.id) && <Check className="ml-auto size-3.5 shrink-0" />}
                      </Menu.Item>
                    ))}
                  </Menu.Group>
                );
              })}
              {!skills?.length && (
                <p className="px-2.5 py-1 text-[13px] text-muted">暂无可用插件</p>
              )}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </>
  );
}

export function SkillTokens({
  ids,
  skills,
  select,
}: {
  ids: string[];
  skills: SkillSummary[] | null | undefined;
  select: (ids: string[]) => void;
}) {
  return ids.map((id) => {
    const name = skills?.find((s) => s.id === id)?.name ?? id;
    return (
      <button
        type="button"
        className="cc-token"
        key={id}
        title={"移除 " + name}
        aria-label={"移除 " + name}
        onClick={() => select(ids.filter((item) => item !== id))}
      >
        <Box size={15} />
        <span>{name}</span>
      </button>
    );
  });
}

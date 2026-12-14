import { useRef, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  Check,
  Paperclip,
  Plus,
  Settings2,
  X,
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
  "flex min-h-9 cursor-pointer items-center gap-2.5 rounded-xl px-3 py-1.5 text-sm outline-none data-[highlighted]:bg-hover data-[disabled]:cursor-default data-[disabled]:opacity-50";
const group = "px-3 pb-1 pt-2 text-[13px] font-medium text-muted";
export function PluginPicker({
  skills,
  current,
  select,
  manage,
  attach,
  full,
  busy,
}: {
  skills: SkillSummary[] | null;
  current?: string | undefined;
  select: (id?: string) => void;
  manage: () => void;
  attach: () => void;
  full: boolean;
  busy: boolean;
}) {
  const trigger = useRef<HTMLButtonElement>(null);
  const [allowFlip, setAllowFlip] = useState(false);
  const chosen = skills?.find((s) => s.id === current);

  return (
    <>
      <Menu.Root
        modal={false}
        onOpenChange={(open) => {
          if (!open || !trigger.current) return;
          const viewport = window.visualViewport;
          const bottom = viewport ? viewport.offsetTop + viewport.height : window.innerHeight;
          // Prefer a scrollable menu below unless there is too little room for the first few actions.
          setAllowFlip(bottom - trigger.current.getBoundingClientRect().bottom < 200);
        }}
      >
        <Menu.Trigger
          ref={trigger}
          data-plugin-trigger=""
          aria-label="添加文件或使用插件"
          title="添加文件或使用插件 (/)"
          style={{
            display: "grid",
            placeItems: "center",
            width: 32,
            height: 32,
            flexShrink: 0,
            borderRadius: 16,
            cursor: "pointer",
            background: "color-mix(in srgb,currentColor 6%,transparent)",
            color: "inherit",
          }}
        >
          <Plus size={19} />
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
            <Menu.Popup className="max-h-[min(450px,var(--available-height))] w-[min(620px,calc(100vw-24px))] overflow-y-auto overscroll-contain rounded-2xl border border-line bg-panel p-1.5 text-fg shadow-lift outline-none">
              <Menu.Group>
                <Menu.GroupLabel className={group}>添加</Menu.GroupLabel>
                <Menu.Item disabled={full} className={item} onClick={attach}>
                  <Paperclip size={17} />
                  {full ? "附件数量已达上限" : "添加文件或图片"}
                </Menu.Item>
                <Menu.Item className={item} onClick={manage}>
                  <Settings2 size={17} />
                  管理插件<span className="truncate text-muted">应用、MCP 和技能</span>
                </Menu.Item>
              </Menu.Group>
              {["插件", "已安装技能", "MCP"].map((label, i) => {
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
                        disabled={busy}
                        className={item}
                        label={s.name}
                        title={s.name + " · " + s.description}
                        onClick={() => select(current === s.id ? undefined : s.id)}
                      >
                        <PluginIcon id={s.id} />
                        <span className="max-w-[55%] shrink-0 truncate font-medium">{s.name}</span>
                        <span className="truncate text-muted">{s.description}</span>
                        {current === s.id && <Check className="ml-auto size-4 shrink-0" />}
                      </Menu.Item>
                    ))}
                  </Menu.Group>
                );
              })}
              {!skills?.length && <p className="px-3 py-2 text-sm text-muted">暂无可用插件</p>}
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
      {chosen && (
        <button
          type="button"
          aria-label={"移除 " + chosen.name}
          title={"移除 " + chosen.name}
          disabled={busy}
          onClick={() => select()}
          style={{
            display: "inline-flex",
            minWidth: 0,
            alignItems: "center",
            gap: 5,
            borderRadius: 10,
            height: 30,
            padding: "0 8px",
            fontSize: 13,
            color: "inherit",
            background: "color-mix(in srgb,currentColor 7%,transparent)",
            cursor: "pointer",
          }}
        >
          <PluginIcon id={chosen.id} size={15} />
          <span style={{ overflow: "hidden", whiteSpace: "nowrap", textOverflow: "ellipsis" }}>
            {chosen.name}
          </span>
          <X size={13} style={{ flexShrink: 0 }} />
        </button>
      )}
    </>
  );
}

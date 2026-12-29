import { useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { Check, BookOpen, Lightbulb, Target, Paperclip, Settings2 } from "lucide-react";
import type { SkillSummary } from "@cocraft/protocol";
import { findSkills, slashToken, type Recipe } from "./recipes.ts";
import { PluginIcon } from "./PluginPicker.tsx";
import { Print } from "./TeamDeck.tsx";

export function CommandPicker({
  text,
  skills,
  ids,
  teams,
  children,
  choose,
  select,
  manage,
  enabled,
  plan,
  tools,
  full,
  plugins,
  mode,
  quick,
  attach,
  changeText,
}: {
  text: string;
  skills: SkillSummary[];
  ids: string[];
  teams: Recipe[];
  enabled: boolean;
  plan: boolean;
  tools: boolean;
  full: boolean;
  plugins?: () => void;
  mode: (mode: "plan-mode" | "goal") => void;
  quick: (pos: number) => void;
  attach: () => void;
  changeText: (body: string) => void;
  children: (open: () => void) => ReactNode;
  choose: (g: Recipe, body: string) => void;
  select: (ids: string[], body: string, pos: number) => void;
  manage: (body: string) => void;
}) {
  const root = useRef<HTMLDivElement>(null);
  const menu = useRef<HTMLDivElement>(null);
  const [token, set] = useState<{ start: number; end: number; query: string }>();
  const [tab, change] = useState("全部");
  const [index, highlight] = useState(0);
  const open = enabled && !!token;
  const query = token?.query ?? "";
  const team = tab === "Team";
  const q = (team && query === "team") || (tab === "MCP" && query === "mcp") ? "" : query;
  const actions = [
    {
      name: "快捷提示",
      description: "模板、工具与模型",
      alias: "quick",
      Icon: BookOpen,
      run: () => quick(token!.start),
    },
    {
      name: "Plan",
      description: plan ? "退出计划模式" : "只读分析，先制定计划",
      alias: "计划",
      Icon: Lightbulb,
      run: () => mode("plan-mode"),
    },
    {
      name: "目标",
      description: "明确本次任务的目标",
      alias: "goal",
      Icon: Target,
      run: () => mode("goal"),
    },
    {
      name: full ? "附件数量已达上限" : "添加文件或图片",
      description: "上传附件",
      alias: "file attach",
      Icon: Paperclip,
      run: attach,
      disabled: full,
    },
    ...(plugins
      ? [
          {
            name: "管理插件",
            description: "应用和 MCP",
            alias: "plugins",
            Icon: Settings2,
            run: plugins,
          },
        ]
      : []),
  ].filter((a) => [a.name, a.alias, a.description].join(" ").toLowerCase().includes(q));
  const remote = skills.filter((s) => s.id.startsWith("mcp-"));
  const tabs = [
    "全部",
    ...(tools ? ["Skills", ...(!plan ? ["Team"] : []), ...(remote.length ? ["MCP"] : [])] : []),
  ];
  const matches = team
    ? teams.filter((g) => [g.name, g.about, ...g.members].join(" ").toLowerCase().includes(q))
    : [
        ...(tab === "全部" ? actions : []),
        ...(tools && tab !== "Skills"
          ? remote.filter((s) => [s.name, s.id, s.description].join(" ").toLowerCase().includes(q))
          : []),
        ...(tools && tab !== "MCP" ? findSkills(skills, q) : []),
      ];
  const current = Math.min(index, Math.max(0, matches.length - 1));
  function pick(i: number) {
    const item = matches[i];
    if (!item || !token) return;
    const body = text.slice(0, token.start) + text.slice(token.end);
    if ("run" in item) {
      if (item.disabled) return;
      changeText(body);
      item.run();
    } else if ("ids" in item) choose(item, body);
    else {
      const has = ids.includes(item.id);
      if (!has && ids.length >= 32) return;
      select(has ? ids.filter((id) => id !== item.id) : [...ids, item.id], body, token.start);
    }
    set(undefined);
  }
  useLayoutEffect(() => {
    if (!open) return;
    const node = menu.current!;
    const host = root.current!;
    function position() {
      const box = host.getBoundingClientRect();
      const viewport = window.visualViewport;
      const top = viewport?.offsetTop ?? 0;
      const bottom = top + (viewport?.height ?? innerHeight);
      const above = box.top - top > bottom - box.bottom;
      const edge = above ? box.top : box.bottom;
      node.style.left = Math.max(10, Math.min(innerWidth - node.offsetWidth - 10, box.left)) + "px";
      node.style.top = above ? "auto" : edge + 6 + "px";
      node.style.bottom = above ? innerHeight - edge + 6 + "px" : "auto";
      node.style.maxHeight =
        Math.max(125, Math.min(350, (above ? edge - top : bottom - edge) - 16)) + "px";
    }
    function outside(e: Event) {
      if (!e.composedPath().includes(node) && !e.composedPath().includes(host)) set(undefined);
    }
    position();
    document.addEventListener("pointerdown", outside, true);
    window.addEventListener("resize", position);
    window.visualViewport?.addEventListener("resize", position);
    window.addEventListener("scroll", position, true);
    return () => {
      document.removeEventListener("pointerdown", outside, true);
      window.removeEventListener("resize", position);
      window.visualViewport?.removeEventListener("resize", position);
      window.removeEventListener("scroll", position, true);
    };
  }, [open]);
  useLayoutEffect(() => {
    menu.current?.querySelector("[aria-selected=true]")?.scrollIntoView({ block: "nearest" });
  }, [current, tab, query]);
  return (
    <div
      ref={root}
      onInput={(e) => {
        const area = e.nativeEvent.composedPath()[0];
        if (!(area instanceof HTMLTextAreaElement) || !enabled) return;
        const next = slashToken(area.value, area.selectionStart);
        set(next);
        if (!next) change("全部");
        else if (tabs.includes("Team") && next.query === "team") change("Team");
        else if (tabs.includes("MCP") && next.query === "mcp") change("MCP");
        else if (!token || token.start !== next.start || query === "team" || query === "mcp")
          change(tools && area.value[next.start] === "$" ? "Skills" : "全部");
        highlight(0);
      }}
      onKeyDownCapture={(e) => {
        if (!open || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (e.key === "ArrowDown" || e.key === "ArrowUp") {
          highlight(
            (current + (e.key === "ArrowDown" ? 1 : -1) + matches.length) %
              Math.max(1, matches.length),
          );
        } else if (e.key === "Escape") {
          set(undefined);
        } else if (["ArrowLeft", "ArrowRight", "Home", "End"].includes(e.key)) {
          set(undefined);
          return;
        } else if ((e.key === "Enter" || e.key === "Tab") && !e.shiftKey && matches.length) {
          pick(current);
        } else return;
        e.preventDefault();
        e.stopPropagation();
      }}
      onPointerDownCapture={(e) => {
        if (!menu.current?.contains(e.target as Node)) set(undefined);
      }}
    >
      {children(() => {
        change("Team");
        highlight(0);
        set({ start: text.length, end: text.length, query: "" });
        requestAnimationFrame(() =>
          root.current
            ?.querySelector("[data-motion-surface]")
            ?.shadowRoot?.querySelector("textarea")
            ?.focus(),
        );
      })}
      {open &&
        createPortal(
          <div className="commandFlyout" ref={menu} onMouseDown={(e) => e.preventDefault()}>
            <header>
              {tabs.map((s) => (
                <button
                  key={s}
                  aria-pressed={tab === s}
                  onClick={() => {
                    change(s);
                    highlight(0);
                  }}
                >
                  {s === "Skills" ? "技能" : s === "Team" ? "团队" : s}
                </button>
              ))}
              {team ? (
                <button
                  onClick={() => {
                    set(undefined);
                    manage(text.slice(0, token.start) + text.slice(token.end));
                  }}
                >
                  管理团队
                </button>
              ) : (
                <small>{ids.length} / 32</small>
              )}
            </header>
            <div role="listbox" aria-label={tab === "全部" ? "快捷操作" : tab}>
              {matches.map((item, i) => {
                if ("run" in item)
                  return (
                    <button
                      key={item.name}
                      className="slashAction"
                      role="option"
                      aria-selected={i === current}
                      disabled={item.disabled}
                      onClick={() => pick(i)}
                    >
                      <item.Icon size={16} />
                      <strong>{item.name}</strong>
                      <small>{item.description}</small>
                    </button>
                  );
                const group = "ids" in item;
                const has = !group && ids.includes(item.id);
                return (
                  <button
                    key={i}
                    role="option"
                    aria-selected={i === current}
                    disabled={!group && !has && ids.length >= 32}
                    onClick={() => pick(i)}
                  >
                    {group ? <Print art={item.art} /> : <PluginIcon id={item.id} />}
                    <span>
                      <strong>{item.name}</strong>
                      <small>{group ? item.about : item.description}</small>
                    </span>
                    {has && <Check size={16} />}
                  </button>
                );
              })}
              {!matches.length && <p>没有匹配的项目</p>}
            </div>
          </div>,
          document.body,
        )}
    </div>
  );
}

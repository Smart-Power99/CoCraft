import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { ToolList, toolDirectory, type ToolDirectory } from "./ToolList.tsx";
import { PluginIcon } from "./PluginPicker.tsx";
import { ChevronRight } from "lucide-react";
import { skillDetail } from "./skill-selection.ts";
import { ModelChoice } from "./ModelChoice.tsx";
import { request, sendJson, describeError } from "../api.ts";
import { Dialog } from "@base-ui/react/dialog";
import { draftTarget, replaceDraft, type DraftRange } from "../lib/draft-edit.ts";
import { SourceDiff } from "./VersionCompare.tsx";
import { useState, useRef, useEffect, useLayoutEffect } from "react";
import {
  Check,
  Search,
  X,
  Plus,
  Pencil,
  ArrowUpToLine,
  Brain,
  ArrowUp,
  Undo2,
  WandSparkles,
  BookOpen,
  Box,
  Plug,
  Cpu,
} from "lucide-react";
import {
  defaults,
  example,
  isSettings,
  parse,
  scan,
  type Entry as Prompt,
} from "../alma/prompt-app.ts";
import { Runner, type RunApp } from "./PromptApp.tsx";
import { PromptEditor } from "./PromptEditor.tsx";
import { PanelsTopLeft, Upload } from "lucide-react";
import type { SkillSummary, ApprovalMode } from "@cocraft/protocol";
import { type ModelProfile, availableThinkingLevels, thinkingLabels } from "../api.ts";

import { appendPrompt, STARTERS } from "./Home.tsx";

const sections = ["快捷提示", "Skills", "MCP", "模型", "长文"] as const;
export type Section = (typeof sections)[number];
const icons = { 快捷提示: BookOpen, Skills: Box, MCP: Plug, 模型: Cpu, 长文: Pencil };
function load(key: string) {
  try {
    const items: Prompt[] = JSON.parse(localStorage.getItem(key) ?? "[]");
    if (
      Array.isArray(items) &&
      items.every(
        (x) =>
          typeof x?.id === "string" &&
          typeof x.name === "string" &&
          typeof x.content === "string" &&
          (x.app === undefined || isSettings(x.app)),
      )
    )
      return items;
  } catch {
    /* Keep unreadable data intact. */
  }
  return null;
}
export function QuickPanel({
  initial,
  initialSelection,
  approvalMode,
  runApp,
  occupied,
  noTools,
  setNoTools,
  scope,
  text,
  change,
  send,
  disabled,
  busy,
  close,
  skills,
  ids,
  select,
  models,
  model,
  locked,
  choose,
  memory,
  manage,
  manageSkills,
}: {
  initial: Section;
  initialSelection?: DraftRange;
  approvalMode: ApprovalMode;
  runApp: RunApp;
  occupied: boolean;
  noTools: boolean;
  setNoTools: (v: boolean) => void;
  scope: string;
  text: string;
  change: (value: string) => void;
  send: () => void;
  disabled: boolean;
  busy: boolean;
  close: (range?: DraftRange) => void;
  skills: SkillSummary[] | null;
  ids: string[];
  select: (ids: string[]) => void;
  models: ModelProfile[];
  model: string;
  locked: boolean;
  choose: (key: string) => void;
  memory: () => void;
  manage: ((page: "models" | "mcp") => void) | undefined;
  manageSkills: () => void;
}) {
  const key = "cocraft.prompts." + scope;
  const [error, fail] = useState("");
  const toolKey = "cocraft.tool-model." + scope;
  const [tool, setTool] = useState(() => {
    try {
      return localStorage.getItem(toolKey) ?? "";
    } catch {
      return "";
    }
  });
  const [pending, wait] = useState(false);
  const [range, setRange] = useState<DraftRange>(initialSelection ?? [text.length, text.length]);
  const [area, bindArea] = useState<HTMLTextAreaElement | null>(null);
  const draft = draftTarget(text, range);
  const [proposal, propose] = useState<{
    original: string;
    answer: string;
    part: ReturnType<typeof draftTarget>;
  }>();
  const [undo, setUndo] = useState<{ original: string; applied: string; range: DraftRange }>();
  const [compare, setCompare] = useState(false);
  const target = tool || model;
  const optimizing = useRef<AbortController | null>(null);
  useEffect(() => () => optimizing.current?.abort(), []);
  async function optimize() {
    if (!area || !draft.prompt || pending || tooLong) return;
    // A native selection change can arrive between rendering the action and clicking it.
    if (area.selectionStart !== range[0] || area.selectionEnd !== range[1]) {
      setRange([area.selectionStart, area.selectionEnd]);
      fail("选区已变化，请确认后再优化。");
      return;
    }
    fail("");
    wait(true);
    const controller = new AbortController();
    optimizing.current = controller;
    try {
      const result = await request<{ prompt: string }>("/tools/optimize", {
        ...sendJson("POST", { prompt: draft.prompt, model: target }),
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setCompare(false);
      propose({ original: text, answer: result.prompt, part: draft });
    } catch (e) {
      if (!controller.signal.aborted) fail(describeError(e));
    } finally {
      if (!controller.signal.aborted) wait(false);
    }
  }
  const [prompts, set] = useState(() => load(key));
  const [active, open] = useState<Prompt>();
  const file = useRef<HTMLInputElement>(null);
  const [editing, edit] = useState<Prompt>();
  function create(app: boolean) {
    reset();
    edit({
      id: "",
      name: "",
      content: text,
      createdAt: "",
      updatedAt: "",
      sortOrder: 0,
      app: app ? { ...defaults, fields: scan(text) } : undefined,
    });
  }
  const [section, tab] = useState(initial);
  const [expanded, expand] = useState("");
  const [directory, setDirectory] = useState<ToolDirectory>();
  const [toolError, reportTools] = useState("");
  const showMcp = section === "MCP" && !!skills?.some((s) => s.id.startsWith("mcp-"));
  useEffect(() => {
    if (!showMcp) return;
    const controller = new AbortController();
    toolDirectory(controller.signal)
      .then((tools) => {
        if (!controller.signal.aborted) {
          setDirectory(tools);
          reportTools("");
        }
      })
      .catch((e) => {
        if (!controller.signal.aborted) reportTools(describeError(e));
      });
    return () => controller.abort();
  }, [showMcp, skills]);
  const [query, search] = useState("");
  const [index, highlight] = useState(0);
  const list = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  // Keep each tool's place while the dialog is open. No search terms leave this panel.
  const positions = useRef<
    Partial<Record<Section, { query: string; index: number; scroll: number; expanded: string }>>
  >({});
  function switchSection(next: Section) {
    if (next === section || pending || proposal) return;
    positions.current[section] = { query, index, scroll: list.current?.scrollTop ?? 0, expanded };
    const saved = positions.current[next];
    search(saved?.query ?? "");
    highlight(saved?.index ?? 0);
    expand(saved?.expanded ?? "");
    fail("");
    reportTools("");
    tab(next);
  }
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = positions.current[section]?.scroll ?? 0;
  }, [section]);
  function filter(text: string) {
    search(text);
    highlight(0);
    if (list.current) list.current.scrollTop = 0;
  }
  const writer = section === "长文";
  useLayoutEffect(() => {
    if (writer && area && !proposal && !pending) {
      area.focus();
      area.setSelectionRange(...range);
    }
  }, [area, writer, proposal, pending]);
  useLayoutEffect(() => {
    if (!area) return;
    const sync = () => {
      const { selectionStart: start, selectionEnd: end } = area;
      setRange((current) => (current[0] === start && current[1] === end ? current : [start, end]));
    };
    area.addEventListener("select", sync);
    area.addEventListener("selectionchange", sync);
    return () => {
      area.removeEventListener("select", sync);
      area.removeEventListener("selectionchange", sync);
    };
  }, [area]);
  const minimize = () =>
    close(area ? [area.selectionStart, area.selectionEnd] : writer ? range : undefined);
  function undoRewrite() {
    if (!undo || text !== undo.applied || pending || disabled) return;
    change(undo.original);
    setRange(undo.range);
    setUndo(undefined);
    requestAnimationFrame(() => {
      area?.focus();
      area?.setSelectionRange(...undo.range);
    });
  }
  const count = Array.from(draft.selected ? draft.prompt : text).length;
  const tooLong = count > 24_000 && Array.from(draft.prompt).length > 24_000;
  const snippets = section === "快捷提示";
  const Icon = icons[section];
  const reset = () => {
    search("");
    expand("");
    setDirectory(undefined);
    reportTools("");
    highlight(0);
    fail("");
    edit(undefined);
  };
  function save(items: Prompt[]) {
    try {
      const next = items.map((p, sortOrder) => ({ ...p, sortOrder }));
      localStorage.setItem(key, JSON.stringify(next));
      set(next);
      reset();
    } catch {
      fail("未能保存，请检查浏览器存储权限和剩余空间。");
    }
  }
  const examples: Pick<Prompt, "id" | "name" | "content" | "app">[] = STARTERS.map((s) => ({
    id: s.skillId,
    name: s.title,
    content: s.prompt,
  }));
  const rows = (
    snippets
      ? [...(prompts ?? []), example, ...examples].map((p) => ({
          id: p.id,
          skill: undefined,
          name: p.name,
          detail: p.app?.description || p.content,
          active: false,
          blocked: disabled,
          run: () => {
            if (p.app) {
              open(p.id === example.id ? example : prompts?.find((x) => x.id === p.id));
              return;
            }
            change(appendPrompt(text, p.content));
            close();
          },
        }))
      : section === "模型"
        ? models.map((m) => ({
            id: m.key,
            skill: undefined,
            name: m.name,
            active: m.key === model,
            blocked: locked || busy || disabled,
            detail: [
              m.provider,
              m.acceptsImages ? "支持图片" : "纯文本",
              m.contextWindow.toLocaleString() + " 上下文",
              availableThinkingLevels(m)
                .map((l) => thinkingLabels[l])
                .join(" / "),
            ]
              .filter(Boolean)
              .join(" · "),
            run: () => {
              if (m.key !== model) choose(m.key);
              close();
            },
          }))
        : (skills ?? [])
            .filter((s) => s.id.startsWith("mcp-") === (section === "MCP"))
            .map((s) => ({
              id: s.id,
              name: s.name,
              detail: skillDetail(s),
              skill: s,
              active: ids.includes(s.id),
              blocked: noTools || disabled || busy || (!ids.includes(s.id) && ids.length >= 32),
              run: () =>
                select(ids.includes(s.id) ? ids.filter((id) => id !== s.id) : [...ids, s.id]),
            }))
  ).filter((r) =>
    [
      r.name,
      r.id,
      r.detail,
      ...(r.skill?.toolNames?.map((name) => directory?.get(name)?.description) ?? []),
    ]
      .join(" ")
      .toLowerCase()
      .includes(query.trim().toLowerCase()),
  );
  const current = Math.min(index, Math.max(0, rows.length - 1));
  const submit = () => {
    if (!disabled && !pending && text.trim()) {
      close();
      send();
    }
  };
  return (
    <Dialog.Root
      open
      onOpenChange={(v) => {
        if (!v) minimize();
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Popup
          className={writer ? "cc-quick cc-writer" : "cc-quick"}
          data-browse={(!writer && !editing && !active) || undefined}
          initialFocus={() =>
            document.querySelector<HTMLElement>('.cc-quick textarea,.cc-quick input[type="search"]')
          }
          finalFocus={false}
        >
          <Dialog.Title className="sr-only">{section}</Dialog.Title>
          <header>
            {editing ? (
              <strong>{editing.id ? "编辑提示" : editing.app ? "新建应用" : "新建提示"}</strong>
            ) : active ? (
              <strong className="truncate">{active.name}</strong>
            ) : (
              <ChoiceStrip
                label="快捷工具"
                className="quick-sections"
                value={section}
                disabled={pending || !!proposal}
                items={sections.map((id) => {
                  const Symbol = icons[id];
                  return { id, label: id, icon: <Symbol size={15} /> };
                })}
                onSelect={switchSection}
              />
            )}
            <Dialog.Close aria-label="关闭">
              <X size={17} />
            </Dialog.Close>
          </header>
          {active?.app ? (
            <Runner
              entry={active}
              app={active.app}
              models={models}
              skills={skills}
              ids={ids}
              noTools={noTools}
              model={model}
              back={() => open(undefined)}
              blocked={occupied || disabled || busy || locked}
              insert={(body) => {
                change(appendPrompt(text, body));
                close();
              }}
              run={(body, app) => {
                runApp(body, app);
                close();
              }}
            />
          ) : editing ? (
            <PromptEditor
              editing={editing}
              edit={edit}
              prompts={prompts ?? []}
              models={models}
              skills={skills}
              reset={reset}
              save={save}
              fail={fail}
            />
          ) : proposal ? (
            <>
              <div className="flex items-center justify-between px-4 pt-3">
                <strong>{proposal.part.selected ? "选段优化建议" : "优化建议"}</strong>
                <button
                  aria-pressed={compare}
                  className="text-muted"
                  onClick={() => setCompare(!compare)}
                >
                  {compare ? "查看建议" : "对比原文"}
                </button>
              </div>
              {compare ? (
                <SourceDiff
                  before={proposal.part.prompt}
                  after={proposal.answer}
                  label="草稿差异"
                />
              ) : (
                <div className="min-h-0 flex-1 overflow-auto px-4 py-3 text-[15px] leading-7 whitespace-pre-wrap wrap-anywhere select-text">
                  {proposal.part.selected && (
                    <blockquote
                      className="mb-4 max-h-36 overflow-auto border-l-2 border-line pl-3 text-sm leading-6 text-muted"
                      aria-label="原选段"
                    >
                      {proposal.part.prompt}
                    </blockquote>
                  )}
                  <p>{proposal.answer}</p>
                </div>
              )}
              {text === proposal.original && proposal.answer === proposal.part.prompt && (
                <p role="status" className="px-4 pb-2 text-sm text-muted">
                  建议与原文相同。
                </p>
              )}
              {text !== proposal.original && (
                <p className="px-4 pb-2 text-danger" role="alert">
                  原文已更新，请保留原文后重新优化。
                </p>
              )}
              <footer>
                <button onClick={() => propose(undefined)}>保留原文</button>
                <button
                  className="primary"
                  disabled={
                    disabled ||
                    text !== proposal.original ||
                    proposal.answer === proposal.part.prompt
                  }
                  onClick={() => {
                    const next = replaceDraft(proposal.original, proposal.part, proposal.answer);
                    setUndo({ original: proposal.original, applied: next.text, range });
                    setRange(next.range);
                    change(next.text);
                    propose(undefined);
                  }}
                >
                  {proposal.part.selected ? "替换选段" : "替换草稿"}
                </button>
              </footer>
            </>
          ) : writer ? (
            <>
              <textarea
                ref={bindArea}
                className="writer"
                aria-label="长文输入"
                placeholder="写下你的想法…"
                value={text}
                disabled={disabled || pending}
                onChange={(e) => {
                  setUndo(undefined);
                  fail("");
                  change(e.target.value);
                }}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing || e.keyCode === 229 || e.repeat) return;
                  if (
                    (e.ctrlKey || e.metaKey) &&
                    !e.shiftKey &&
                    !e.altKey &&
                    e.key.toLowerCase() === "z" &&
                    undo &&
                    text === undo.applied
                  ) {
                    e.preventDefault();
                    undoRewrite();
                  } else if (
                    (e.ctrlKey || e.metaKey) &&
                    e.shiftKey &&
                    e.key.toLowerCase() === "e"
                  ) {
                    e.preventDefault();
                    minimize();
                  } else if (e.key === "Enter" && !e.shiftKey && (e.ctrlKey || e.metaKey)) {
                    e.preventDefault();
                    submit();
                  }
                }}
              />
              {tooLong && (
                <p role="status" className="px-4 pb-2 text-xs text-muted">
                  每次最多优化 24,000 字，请缩小选区。
                </p>
              )}
              <div className="flex items-center gap-2 px-3 pb-3 text-sm">
                <span className="shrink-0 text-muted max-[480px]:hidden">工具模型</span>
                <div className="compact-select min-w-0 mr-auto">
                  <ModelChoice
                    label="工具模型"
                    models={models}
                    inherit={"跟随对话 · " + (models.find((m) => m.key === model)?.name ?? model)}
                    value={tool}
                    disabled={pending}
                    onChange={(key) => {
                      setTool(key);
                      fail("");
                      try {
                        localStorage.setItem(toolKey, key);
                      } catch {
                        fail("未能保存工具模型选择");
                      }
                    }}
                  />
                </div>
                <button
                  disabled={
                    pending ||
                    disabled ||
                    tooLong ||
                    !draft.prompt.trim() ||
                    !models.some((m) => m.key === target)
                  }
                  className="shrink-0 text-fg"
                  title={
                    draft.selected
                      ? "只将选中文字发送给工具模型"
                      : "仅发送草稿文字，不附带会话历史、记忆或文件"
                  }
                  onClick={() => void optimize()}
                >
                  <WandSparkles size={15} aria-hidden="true" />
                  {pending ? "优化中…" : draft.selected ? "优化选段" : "优化草稿"}
                </button>
              </div>
              <footer>
                <span className="text-xs tabular-nums">
                  {draft.selected ? "选中 " : ""}
                  {count.toLocaleString()} 字
                </span>
                {undo && text === undo.applied && (
                  <button
                    disabled={pending || disabled}
                    title="撤销优化 (Ctrl/⌘ Z)"
                    onClick={undoRewrite}
                  >
                    <Undo2 size={14} />
                    撤销优化
                  </button>
                )}
                <span className="ml-auto hidden text-xs sm:inline">Ctrl / ⌘ Enter 发送</span>
                <button
                  className="primary"
                  onClick={submit}
                  disabled={pending || disabled || !text.trim()}
                >
                  {busy ? "补充" : "发送"} <ArrowUp size={15} />
                </button>
              </footer>
            </>
          ) : (
            <>
              <label>
                <Search size={17} />
                <input
                  type="search"
                  ref={field}
                  aria-label={"搜索" + section}
                  placeholder={showMcp ? "搜索服务、工具名或说明" : "搜索" + section}
                  value={query}
                  onChange={(e) => filter(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.nativeEvent.isComposing || !rows.length) return;
                    if (e.key === "Enter") {
                      e.preventDefault();
                      const row = rows[current];
                      if (row && !row.blocked) row.run();
                    }
                    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
                      e.preventDefault();
                      const n =
                        (current + (e.key === "ArrowUp" ? -1 : 1) + rows.length) % rows.length;
                      highlight(n);
                      list.current?.children[n]?.scrollIntoView({ block: "nearest" });
                    }
                  }}
                />
              </label>
              {showMcp && toolError && (
                <p role="alert" className="px-4 py-2 text-xs text-danger">
                  未能读取工具说明 · {toolError}
                </p>
              )}
              <div key={section} className="min-h-0 flex-1 overflow-y-auto p-2" ref={list}>
                {rows.map((row, i) => {
                  const skill = row.skill;
                  const names = skill?.toolNames;
                  const opened = expanded === row.id;
                  const p = snippets ? prompts?.find((p) => p.id === row.id) : undefined;
                  return (
                    <div
                      className="choice flex-wrap"
                      data-current={current === i}
                      key={row.id}
                      onMouseMove={() => highlight(i)}
                    >
                      <button disabled={row.blocked} aria-pressed={row.active} onClick={row.run}>
                        {skill ? (
                          <PluginIcon id={skill.id} />
                        ) : snippets && (p?.app || row.id === example.id) ? (
                          <PanelsTopLeft size={17} />
                        ) : (
                          <Icon size={17} />
                        )}
                        <span className="min-w-0 flex-1 text-left">
                          <strong>{row.name}</strong>
                          {!showMcp && <small>{skill?.description ?? row.detail}</small>}
                        </span>
                        {row.active && <Check size={16} />}
                      </button>
                      {names?.length ? (
                        <>
                          <button
                            className="shrink-0 text-xs text-muted"
                            aria-label={"查看工具 " + row.name}
                            aria-expanded={opened}
                            onClick={() => expand(opened ? "" : row.id)}
                          >
                            {names.length} 个工具
                            <ChevronRight className={opened ? "rotate-90" : ""} size={14} />
                          </button>
                          {opened && (
                            <div className="min-w-0 basis-full px-3 pb-3">
                              <ToolList
                                names={names}
                                query={query}
                                directory={directory}
                                mode={showMcp ? approvalMode : undefined}
                              />
                            </div>
                          )}
                        </>
                      ) : null}
                      {p && (
                        <>
                          {prompts?.[0] !== p && (
                            <button
                              aria-label={"置顶" + p.name}
                              onClick={() => save([p, ...(prompts ?? []).filter((x) => x !== p)])}
                            >
                              <ArrowUpToLine size={15} />
                            </button>
                          )}
                          <button
                            aria-label={"编辑" + p.name}
                            onClick={() => {
                              fail("");
                              edit(p);
                            }}
                          >
                            <Pencil size={15} />
                          </button>
                        </>
                      )}
                    </div>
                  );
                })}
                {!rows.length && (
                  <div className="quick-empty">
                    <Icon size={24} aria-hidden="true" />
                    <p role="status">
                      {query.trim()
                        ? "没有匹配的" + (section === "MCP" ? " MCP 服务" : section)
                        : section === "MCP"
                          ? "还没有连接 MCP 服务"
                          : section === "模型"
                            ? "暂无可用模型"
                            : skills === null
                              ? "正在读取 Skills…"
                              : "暂无可用 Skills"}
                    </p>
                    {query.trim() && (
                      <button
                        type="button"
                        onClick={() => {
                          filter("");
                          field.current?.focus();
                        }}
                      >
                        清空搜索
                      </button>
                    )}
                  </div>
                )}
              </div>
              <footer>
                <button
                  onClick={() => {
                    close();
                    memory();
                  }}
                >
                  <Brain size={16} />
                  记忆
                </button>
                {snippets ? (
                  <>
                    <input
                      hidden
                      type="file"
                      accept=".json,application/json"
                      ref={file}
                      onChange={async (e) => {
                        const f = e.target.files?.[0];
                        e.target.value = "";
                        if (!f) return;
                        try {
                          if (f.size > 1024 * 1024) throw Error();
                          const imported = parse(await f.text());
                          reset();
                          edit(imported);
                        } catch {
                          fail("请导入 1 MB 以内的 CoCraft 提示 JSON 文件。");
                        }
                      }}
                    />
                    <button
                      disabled={!prompts}
                      aria-label="导入 JSON"
                      title="导入 JSON"
                      onClick={() => file.current?.click()}
                    >
                      <Upload size={16} />
                    </button>
                    <button disabled={!prompts} onClick={() => create(true)}>
                      新建应用
                    </button>
                    <button className="primary" disabled={!prompts} onClick={() => create(false)}>
                      <Plus size={15} />
                      新建提示
                    </button>
                  </>
                ) : section === "模型" ? (
                  <>
                    <span>
                      {locked ? "主 Agent 已绑定模型" : busy ? "本轮结束后可切换" : "选择对话模型"}
                    </span>
                    {manage && (
                      <button
                        onClick={() => {
                          close();
                          manage("models");
                        }}
                      >
                        管理模型
                      </button>
                    )}
                  </>
                ) : (
                  <>
                    {!ids.length ? (
                      <button disabled={busy || disabled} onClick={() => setNoTools(!noTools)}>
                        {noTools ? "启用工具" : "禁用工具"}
                      </button>
                    ) : (
                      <span>已选 {ids.length} / 32</span>
                    )}
                    {ids.length > 0 && (
                      <button disabled={busy || disabled} onClick={() => select([])}>
                        清除选择
                      </button>
                    )}
                    {section === "Skills" ? (
                      <button
                        disabled={busy || disabled}
                        onClick={() => {
                          close();
                          manageSkills();
                        }}
                      >
                        管理 Skills
                      </button>
                    ) : (
                      manage && (
                        <button
                          onClick={() => {
                            close();
                            manage("mcp");
                          }}
                        >
                          管理 MCP
                        </button>
                      )
                    )}
                  </>
                )}
              </footer>
            </>
          )}
          {(error || !prompts) && (
            <p className="p-3 text-danger" role="alert">
              {error || "无法读取本机模板，已暂停写入。"}
            </p>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

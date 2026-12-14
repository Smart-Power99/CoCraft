import { useState, useEffect } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  ChevronDown,
  ChevronRight,
  Search,
  FileText,
  Image,
  Table,
  FilePenLine,
  BookOpen,
  Puzzle,
  Plug,
  Blocks,
  ArrowLeft,
  Plus,
} from "lucide-react";
import { request, sendJson, describeError } from "../api.ts";
import { SkillInstaller, McpPanel } from "./Extensions.tsx";
import { Toggle } from "./bencho/Toggle.tsx";
import { cx } from "../ui.tsx";
import { ghostButton } from "./ModelSettings.tsx";

type Entry = {
  id: string;
  name: string;
  description: string;
  tools: string[];
  enabled: boolean;
  requires?: string;
  installed?: boolean;
  fixed?: boolean;
  connected?: boolean;
};
type Server = { id: string; url: string; tools: string[]; enabled: boolean; connected: boolean };
type Directory = { apps: Entry[]; skills: Entry[]; servers: Server[] };
const tabs = { app: "应用", mcp: "MCP", skill: "技能" };
type Tab = keyof typeof tabs;
type Catalog = Record<Tab, Entry[]>;
const icons: Record<string, typeof Puzzle> = {
  images: Image,
  imagegen: Image,
  documents: FileText,
  word: FileText,
  spreadsheets: Table,
  excel: Table,
  editor: FilePenLine,
  pdf: BookOpen,
};
const menuItem =
  "flex w-full cursor-pointer items-center gap-2 rounded-lg px-3 py-2 text-sm outline-none data-[highlighted]:bg-hover";
async function catalog(): Promise<Catalog> {
  const [directory, { tools }] = await Promise.all([
    request<Directory>("/plugins"),
    request<{ tools: { name: string; server: string | null }[] }>("/tools"),
  ]);
  const mcp: Entry[] = directory.servers.map((s) => ({ ...s, name: s.id, description: s.url }));
  for (const tool of tools) {
    if (!tool.server || mcp.some((s) => !s.fixed && s.tools.includes(tool.name))) continue;
    let server = mcp.find((s) => s.fixed && s.id === tool.server);
    if (!server) {
      server = {
        id: tool.server,
        name: tool.server,
        description: "由服务器配置",
        enabled: true,
        tools: [],
        fixed: true,
      };
      mcp.push(server);
    }
    server.tools.push(tool.name);
  }
  return { app: directory.apps, mcp, skill: directory.skills };
}

export function Plugins({ reload, onUse }: { reload: () => void; onUse: (id: string) => void }) {
  const [data, setData] = useState<Catalog>();
  const [tab, setTab] = useState<Tab>("app");
  const [query, search] = useState("");
  const [detail, show] = useState("");
  const [form, add] = useState<"skill" | "mcp" | null>(null);
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [confirm, ask] = useState("");
  const [notice, report] = useState("");
  useEffect(() => {
    let active = true;
    catalog()
      .then((value) => {
        if (active) setData(value);
      })
      .catch((e) => {
        if (active) fail(describeError(e));
      });
    return () => {
      active = false;
    };
  }, []);
  function select(next: Tab, adding: "skill" | "mcp" | null = null) {
    setTab(next);
    search("");
    show("");
    ask("");
    fail("");
    report("");
    add(adding);
  }
  async function refresh(task?: () => Promise<unknown>, message = "") {
    lock(true);
    fail("");
    report("");
    try {
      await task?.();
      reload();
      setData(await catalog());
      report(message);
      ask("");
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  const q = query.trim().toLowerCase();
  const rows =
    data?.[tab].filter((x) =>
      [x.name, x.description, x.id, ...x.tools].some((field) => field.toLowerCase().includes(q)),
    ) ?? [];
  return (
    <section className="plugin-center min-w-0 sm:px-2 sm:pt-2">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h3 className="text-2xl font-semibold tracking-tight">插件</h3>
          <p className="mt-1 text-sm text-muted">管理应用、技能和 MCP</p>
        </div>
        <div className="flex items-center gap-2">
          <button
            className="h-9 cursor-pointer rounded-xl border border-line px-3 text-sm font-medium hover:bg-hover"
            type="button"
            onClick={() => select("skill")}
          >
            浏览目录
          </button>
          <Menu.Root>
            <Menu.Trigger className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-xl bg-fg px-3 text-sm font-medium text-panel">
              添加
              <ChevronDown className="size-4" />
            </Menu.Trigger>
            <Menu.Portal>
              <Menu.Positioner align="end" sideOffset={5} className="z-[60]">
                <Menu.Popup className="min-w-40 rounded-xl border border-line bg-panel p-1 text-fg shadow-lift">
                  <Menu.Item className={menuItem} onClick={() => select("mcp", "mcp")}>
                    <Plug className="size-4" />
                    添加 MCP 服务
                  </Menu.Item>
                  <Menu.Item className={menuItem} onClick={() => select("skill", "skill")}>
                    <Blocks className="size-4" />
                    安装技能
                  </Menu.Item>
                </Menu.Popup>
              </Menu.Positioner>
            </Menu.Portal>
          </Menu.Root>
        </div>
      </div>
      {error && (
        <div role="alert" className="my-3 text-sm wrap-anywhere text-danger">
          {error}{" "}
          <button className="cursor-pointer underline" onClick={() => void refresh()}>
            刷新列表
          </button>
        </div>
      )}
      {form ? (
        <div className="mt-6 space-y-4">
          <button
            type="button"
            className="inline-flex cursor-pointer items-center gap-2 text-sm text-muted hover:text-fg"
            onClick={() => select(tab)}
          >
            <ArrowLeft className="size-4" />
            返回{tabs[tab]}
          </button>
          {form === "skill" ? (
            <SkillInstaller
              reload={() => {
                select("skill");
                void refresh(undefined, "技能已安装，可在对话中选择。");
              }}
            />
          ) : (
            <McpPanel
              reload={() => {
                select("mcp");
                void refresh(undefined, "已连接，在输入框选择对应的 MCP 服务即可调用。");
              }}
            />
          )}
        </div>
      ) : (
        <>
          <div className="mt-6 mb-4 flex flex-wrap items-center justify-between gap-3 sm:mt-9 sm:mb-6">
            <div className="flex gap-1" aria-label="插件类别">
              {(Object.keys(tabs) as Tab[]).map((key) => (
                <button
                  type="button"
                  key={key}
                  aria-pressed={tab === key}
                  onClick={() => select(key)}
                  className={cx(
                    "inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-lg px-2.5 text-sm hover:bg-hover",
                    tab === key ? "bg-chip font-medium" : "text-muted",
                  )}
                >
                  {tabs[key]}
                  <span className="text-[13px] font-normal text-muted tabular-nums">
                    {data?.[key].length ?? "–"}
                  </span>
                </button>
              ))}
            </div>
            <label className="flex h-9 w-full items-center gap-2 rounded-xl border border-line px-3 text-muted focus-within:border-muted lg:w-56">
              <Search className="size-4 shrink-0" />
              <input
                type="search"
                aria-label={"搜索" + tabs[tab]}
                className="min-w-0 flex-1 bg-transparent text-sm text-fg outline-none"
                value={query}
                onChange={(e) => search(e.target.value)}
                placeholder={"搜索" + tabs[tab]}
              />
            </label>
          </div>
          {notice && (
            <p role="status" className="mb-2 text-sm text-muted">
              {notice}
            </p>
          )}
          {!data && !error && <p className="text-sm text-muted">正在读取插件…</p>}
          {data && !rows.length && (
            <div className="flex flex-col items-center gap-4 py-12 text-sm text-muted">
              {q ? "没有匹配的结果" : "还没有配置 MCP 服务"}
              {q ? (
                <button className={ghostButton} onClick={() => search("")}>
                  清空搜索
                </button>
              ) : (
                <button className={ghostButton} onClick={() => select("mcp", "mcp")}>
                  <Plus className="size-4" />
                  添加 MCP 服务
                </button>
              )}
            </div>
          )}
          <ul className="divide-y divide-line">
            {rows.map((entry) => {
              const key = tab + "-" + entry.id,
                open = detail === key;
              const Icon =
                tab === "mcp" ? Plug : (icons[entry.id] ?? (tab === "skill" ? Blocks : Puzzle));
              const removable = entry.installed || (tab === "mcp" && !entry.fixed);
              const disabled = entry.requires || !entry.enabled || entry.connected === false;
              return (
                <li key={key}>
                  <div className="flex items-center gap-3 py-4">
                    <button
                      type="button"
                      aria-expanded={open}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left"
                      onClick={() => {
                        show(open ? "" : key);
                        ask("");
                      }}
                    >
                      <span className="grid size-9 shrink-0 place-items-center rounded-xl border border-line">
                        <Icon className="size-[19px]" strokeWidth={1.7} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{entry.name}</span>
                        <span
                          className={cx(
                            "mt-1 block text-sm leading-5 text-muted",
                            open ? "wrap-anywhere" : "truncate",
                          )}
                        >
                          {entry.requires
                            ? "需启用 " + entry.requires
                            : entry.connected === false && entry.enabled
                              ? "连接失败 · " + entry.description
                              : entry.description}
                        </span>
                      </span>
                    </button>
                    {!entry.fixed && (
                      <Toggle
                        size="sm"
                        label={"启用 " + entry.name}
                        checked={entry.enabled}
                        disabled={busy}
                        onChange={(enabled) =>
                          void refresh(() =>
                            request("/plugins/" + key, sendJson("PATCH", { enabled })),
                          )
                        }
                      />
                    )}
                    <button
                      type="button"
                      aria-label={"查看 " + entry.name}
                      aria-expanded={open}
                      onClick={() => {
                        show(open ? "" : key);
                        ask("");
                      }}
                      className="grid h-9 w-5 shrink-0 cursor-pointer place-items-center rounded-md text-muted hover:bg-hover"
                    >
                      <ChevronRight className={cx("size-4", open && "rotate-90")} />
                    </button>
                  </div>
                  {open && (
                    <div className="space-y-3 pb-4 sm:pl-12">
                      <p className="text-xs wrap-anywhere text-muted">
                        {tab === "skill"
                          ? (entry.installed ? "已安装" : "内置技能") + " · " + entry.id + " · "
                          : null}
                        {entry.tools.join(" · ") || "暂无可用工具"}
                      </p>
                      <div className="flex flex-wrap gap-2">
                        {tab !== "app" && !entry.fixed && !disabled && (
                          <button
                            className={ghostButton}
                            onClick={() => onUse(tab === "mcp" ? key : entry.id)}
                          >
                            用于下一条消息
                          </button>
                        )}
                        {tab === "mcp" && !entry.fixed && entry.enabled && (
                          <button
                            disabled={busy}
                            className={ghostButton}
                            onClick={() =>
                              void refresh(
                                () =>
                                  request("/mcp/" + entry.id + "/reconnect", { method: "POST" }),
                                "已重新连接",
                              )
                            }
                          >
                            重连
                          </button>
                        )}
                        {removable && (
                          <button
                            disabled={busy}
                            className="cursor-pointer px-2 text-sm text-danger"
                            onClick={() =>
                              confirm === key
                                ? void refresh(() =>
                                    request((tab === "mcp" ? "/mcp/" : "/skills/") + entry.id, {
                                      method: "DELETE",
                                    }),
                                  )
                                : ask(key)
                            }
                          >
                            {confirm === key ? "确认" : ""}
                            {tab === "mcp" ? "移除" : "卸载"}
                          </button>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ul>
        </>
      )}
    </section>
  );
}

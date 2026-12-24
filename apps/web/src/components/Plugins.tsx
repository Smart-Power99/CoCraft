import { SkillBrowser } from "./SkillBrowser.tsx";
import { PluginIcon } from "./PluginPicker.tsx";
import { SettingsFilter } from "./SettingsFilter.tsx";
import { useState, useEffect } from "react";

import { ChevronRight, ArrowLeft, Plus } from "lucide-react";
import { request, sendJson, describeError } from "../api.ts";
import { SkillInstaller, McpPanel, type Preview } from "./Extensions.tsx";
import { Toggle } from "./bencho/Toggle.tsx";
import { cx } from "../ui.tsx";
import { ghostButton, primaryButton } from "./ModelSettings.tsx";

type Entry = {
  origin?: string;
  revision?: number;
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
type Directory = {
  origins?: Record<string, { origin?: string; revision: number }>;
  apps: Entry[];
  skills: Entry[];
  servers: Server[];
};
const tabs = { app: "应用", mcp: "MCP", skill: "通用能力" };
type Tab = keyof typeof tabs;
type Catalog = Record<Tab, Entry[]>;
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
  return {
    app: directory.apps,
    mcp,
    skill: directory.skills.map((s) => ({ ...s, ...directory.origins?.[s.id] })),
  };
}

export function Plugins({
  reload,
  onUse,
  skillOnly = false,
}: {
  skillOnly?: boolean;
  reload: () => void;
  onUse: (id: string) => void;
}) {
  const [page, setPage] = useState("已安装");
  const [preview, setPreview] = useState<Preview>();
  const [pending, setPending] = useState("");
  async function inspect(value: string, check = false) {
    setPending(value);
    fail("");
    report("");
    try {
      const result = await request<Preview & { unchanged?: boolean }>(
        check ? "/skills/" + value + "/check" : "/skills/preview",
        sendJson("POST", check ? {} : { url: value }),
      );
      if (result.unchanged) {
        report("已是最新版本 · " + value.slice(5));
        return;
      }
      setPreview(result);
      add("skill");
    } catch (e) {
      fail(describeError(e));
    } finally {
      setPending("");
    }
  }
  const [data, setData] = useState<Catalog>();
  const [tab, setTab] = useState<Tab>(skillOnly ? "skill" : "app");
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
    setPreview(undefined);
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
    data?.[tab]
      .filter((x) => tab !== "skill" || Boolean(x.installed) === skillOnly)
      .filter((x) =>
        [x.name, x.description, x.id, ...x.tools].some((field) => field.toLowerCase().includes(q)),
      ) ?? [];
  return (
    <section className="plugin-center min-w-0">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <h3 className="text-lg font-semibold tracking-tight">{skillOnly ? "Skills" : "插件"}</h3>
        {!form && (
          <button
            disabled={!!pending}
            className={primaryButton}
            onClick={() => (skillOnly ? select("skill", "skill") : select("mcp", "mcp"))}
          >
            <Plus size={15} />
            {skillOnly ? "添加 Skill" : "添加 MCP 服务"}
          </button>
        )}
      </div>
      {skillOnly && !form && (
        <div className="mt-3 mb-4 flex gap-5 border-b border-line">
          {["已安装", "仓库", "skills.sh"].map((label) => (
            <button
              key={label}
              disabled={!!pending}
              aria-pressed={page === label}
              className="cursor-pointer border-b-2 border-transparent py-2 text-[13px] text-muted aria-pressed:border-accent aria-pressed:font-medium aria-pressed:text-fg"
              onClick={() => {
                setPage(label);
                select("skill");
              }}
            >
              {label}
              {label === "已安装"
                ? " " + (data?.skill.filter((s) => s.installed).length ?? "")
                : ""}
            </button>
          ))}
        </div>
      )}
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
            返回{skillOnly ? "技能" : tabs[tab]}
          </button>
          {form === "skill" ? (
            <SkillInstaller
              initial={preview}
              reload={() => {
                setPage("已安装");
                select("skill");
                void refresh(undefined, "技能已保存，可在对话中选择。");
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
      ) : skillOnly && page !== "已安装" ? (
        <SkillBrowser
          key={page}
          search={page === "skills.sh"}
          installed={data?.skill ?? []}
          pending={pending}
          inspect={inspect}
        />
      ) : (
        <>
          <div className="my-3">
            <SettingsFilter
              label="插件类别"
              items={
                skillOnly
                  ? []
                  : (Object.keys(tabs) as Tab[])
                      .filter((id) => !skillOnly || id === "skill")
                      .map((id) => ({
                        id,
                        label: skillOnly ? "已安装" : tabs[id],
                        count:
                          data?.[id].filter(
                            (x) => id !== "skill" || Boolean(x.installed) === skillOnly,
                          ).length ?? "–",
                      }))
              }
              value={tab}
              onSelect={(id) => select(id)}
              query={query}
              search={search}
              placeholder={"搜索" + (skillOnly ? "技能" : tabs[tab])}
            />
          </div>
          {notice && (
            <p role="status" className="mb-2 text-sm text-muted">
              {notice}
            </p>
          )}
          {!data && !error && <p className="text-sm text-muted">正在读取插件…</p>}
          {data && !rows.length && (
            <div className="flex flex-col items-center gap-4 py-12 text-sm text-muted">
              {q ? "没有匹配的结果" : skillOnly ? "暂无技能" : "还没有配置 MCP 服务"}
              {q ? (
                <button className={ghostButton} onClick={() => search("")}>
                  清空搜索
                </button>
              ) : skillOnly ? null : (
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
              const removable = entry.installed || (tab === "mcp" && !entry.fixed);
              const disabled = entry.requires || !entry.enabled || entry.connected === false;
              return (
                <li key={key}>
                  <div className="flex items-center gap-3 py-2.5">
                    <button
                      type="button"
                      aria-expanded={open}
                      className="flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-lg text-left"
                      onClick={() => {
                        show(open ? "" : key);
                        ask("");
                      }}
                    >
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-sidebar text-muted [&>svg]:text-muted">
                        <PluginIcon size={19} id={tab === "mcp" ? "mcp-" + entry.id : entry.id} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[15px] font-medium">{entry.name}</span>
                        {skillOnly && (
                          <span className="block truncate text-xs text-muted">
                            v{entry.revision ?? 1} ·{" "}
                            {entry.origin?.replace(/^npx skills add /, "").split(" ")[0] === "npx"
                              ? "pbakaus/impeccable"
                              : (entry.origin?.split(" ")[3] ?? "本地导入")}
                          </span>
                        )}
                        <span
                          className={cx(
                            "block text-[13px] leading-5 text-muted",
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
                    {skillOnly && entry.origin && (
                      <button
                        disabled={!!pending || busy}
                        className="shrink-0 cursor-pointer text-xs text-accent disabled:opacity-50"
                        onClick={() => void inspect(entry.id, true)}
                      >
                        {pending === entry.id ? "检查中…" : "检查更新"}
                      </button>
                    )}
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
                      {tab === "skill" && entry.installed && (
                        <SkillVersion key={entry.id} id={entry.id} refresh={() => void refresh()} />
                      )}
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

type Version = { revision: number; source: string; canRollback: boolean };
function SkillVersion({ id, refresh }: { id: string; refresh: () => void }) {
  const [data, set] = useState<Version>();
  const [draft, edit] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [confirm, ask] = useState(false);
  async function load(action: "read" | "update" | "rollback") {
    lock(true);
    fail("");
    try {
      const next = await request<Version>(
        "/skills/" + id + (action === "rollback" ? "/rollback" : "/version"),
        action === "read"
          ? undefined
          : action === "update"
            ? sendJson("PUT", { revision: data?.revision, source: draft })
            : sendJson("POST", { revision: data?.revision }),
      );
      set(next);
      edit(next.source);
      ask(false);
      if (action !== "read") refresh();
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  return (
    <fieldset disabled={busy} className="min-w-0 space-y-2">
      <button className={ghostButton} onClick={() => void load("read")}>
        {data ? "重新加载 · v" + data.revision : "管理版本"}
      </button>
      {data && (
        <>
          <textarea
            aria-label="技能源码"
            className="block min-h-36 w-full rounded-xl bg-chip p-3 font-mono text-xs"
            maxLength={65536}
            value={draft}
            onChange={(e) => {
              edit(e.target.value);
              ask(false);
            }}
          />
          <button
            disabled={!draft || draft === data.source}
            className={ghostButton}
            onClick={() => void load("update")}
          >
            更新技能
          </button>
          {data.canRollback && (
            <button
              className={ghostButton}
              onClick={() => (confirm ? void load("rollback") : ask(true))}
            >
              {confirm ? "确认回退" : "回退上一版"}
            </button>
          )}
        </>
      )}
      {error && (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      )}
    </fieldset>
  );
}

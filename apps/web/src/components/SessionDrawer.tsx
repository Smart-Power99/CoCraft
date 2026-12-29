import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { request, sendJson, describeError } from "../api.ts";
import { ProjectPanel } from "./ProjectPanel.tsx";
import type { Session } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import {
  Folder,
  UsersRound,
  ArrowLeftToLine,
  MoreHorizontal,
  Pencil,
  Plus,
  MessageSquareText,
  PencilLine,
  Check,
  X,
  Trash2,
} from "lucide-react";
import { useState, useEffect, type FormEvent } from "react";
import { cx } from "../ui.tsx";
import { FilterField } from "./SettingsFilter.tsx";
import { SessionTime } from "./SessionTime.tsx";
import { groupSessions, matchesSession } from "../lib/session-list.ts";

const menuItem =
  "flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none select-none data-[highlighted]:bg-hover";

function SessionRow({
  session,
  summary,
  reload,
  active,
  onOpen,
  onRename,
  onDelete,
}: {
  session: Session;
  summary: string;
  reload: () => void;
  active: boolean;
  onOpen: () => void;
  onRename: (title: string) => Promise<void>;
  onDelete: () => Promise<void>;
}) {
  const [mode, setMode] = useState<"view" | "rename" | "confirm">("view");
  const [choices, setChoices] = useState<{ id: string; name: string }[]>();
  const [problem, fail] = useState("");
  async function assign(id?: string) {
    setBusy(true);
    fail("");
    try {
      if (!id) {
        setChoices(await request("/projects"));
        return;
      }
      await request("/projects/" + id + "/sessions", sendJson("POST", { sessionId: session.id }));
      setChoices(undefined);
      reload();
    } catch (e) {
      fail(describeError(e));
    } finally {
      setBusy(false);
    }
  }
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const title = session.title ?? "新对话";

  const Glyph = summary ? PencilLine : MessageSquareText;
  if (choices || (problem && mode === "view"))
    return (
      <fieldset disabled={busy} className="rounded-xl bg-hover p-2 text-sm">
        <p className="truncate p-1">{title}</p>
        {problem && <p className="text-danger">{problem}</p>}
        {choices?.length === 0 && <p className="text-muted">请先新建项目</p>}
        {choices?.map((p) => (
          <button
            className={menuItem + " w-full hover:bg-panel"}
            key={p.id}
            onClick={() => void assign(p.id)}
          >
            <Folder size={15} />
            <span className="truncate">{p.name}</span>
          </button>
        ))}
        <button
          className={menuItem}
          onClick={() => {
            setChoices(undefined);
            fail("");
          }}
        >
          取消
        </button>
      </fieldset>
    );

  const rename = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const value = draft.trim();
    if (!value || value === session.title) return setMode("view");
    setBusy(true);
    fail("");
    try {
      await onRename(value);
      setMode("view");
    } catch (error) {
      fail(describeError(error));
    } finally {
      setBusy(false);
    }
  };

  function cancel() {
    fail("");
    setMode("view");
  }
  if (mode === "rename")
    return (
      <form
        onSubmit={(event) => void rename(event)}
        className="py-1"
        onKeyDown={(event) => {
          if (event.key === "Escape" && !event.nativeEvent.isComposing) {
            event.stopPropagation();
            if (!busy) cancel();
          }
        }}
      >
        <fieldset
          disabled={busy}
          className="flex items-center rounded-xl bg-panel pl-3 pr-1 ring-1 ring-line focus-within:ring-accent"
        >
          <input
            autoFocus
            value={draft}
            maxLength={200}
            aria-label="对话名称"
            onChange={(event) => setDraft(event.target.value)}
            className="h-10 min-w-0 flex-1 text-sm outline-none! max-sm:text-base"
          />
          <button
            type="submit"
            disabled={!draft.trim()}
            aria-label="保存名称"
            title="保存名称"
            className="grid size-8 cursor-pointer place-items-center rounded-lg text-accent hover:bg-hover disabled:opacity-40"
          >
            <Check size={16} />
          </button>
          <button
            type="button"
            aria-label="取消重命名"
            title="取消"
            onClick={cancel}
            className="grid size-8 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover"
          >
            <X size={16} />
          </button>
        </fieldset>
        {problem && (
          <p role="alert" className="p-2 text-xs text-danger wrap-anywhere">
            {problem}
          </p>
        )}
      </form>
    );

  if (mode === "confirm")
    return (
      <>
        <div className="rise-in flex items-center gap-1 rounded-xl bg-danger-soft py-1.5 pr-1.5 pl-3 text-sm text-danger">
          <span title={title} className="min-w-0 flex-1 truncate">
            删除「{title}」？
          </span>
          <button
            type="button"
            disabled={busy}
            onClick={cancel}
            className="h-8 cursor-pointer rounded-lg px-2 text-fg hover:bg-hover"
          >
            取消
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              setBusy(true);
              fail("");
              void onDelete()
                .catch((error) => fail(describeError(error)))
                .finally(() => setBusy(false));
            }}
            className="h-8 cursor-pointer rounded-lg bg-danger px-3 font-medium text-white hover:opacity-90 disabled:opacity-50 dark:text-[#1c1b19]"
          >
            删除
          </button>
        </div>
        {problem && (
          <p role="alert" className="p-2 text-xs text-danger wrap-anywhere">
            {problem}
          </p>
        )}
      </>
    );
  return (
    <div
      className={cx(
        "relative flex items-center rounded-xl transition-colors",
        active ? "bg-accent-soft text-fg" : "hover:bg-hover",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "page" : undefined}
        title={[session.projectName, title].filter(Boolean).join(" / ")}
        className="flex min-h-11 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl py-2 pl-2.5 text-left text-sm"
      >
        <Glyph
          aria-hidden="true"
          size={16}
          className={cx("shrink-0", active || summary ? "text-accent" : "text-muted")}
        />
        <span className="min-w-0 flex-1">
          <span className="block truncate">{title}</span>
          {(summary || session.projectName) && (
            <span className="mt-0.5 block truncate text-xs text-muted">
              {summary ? (
                <>
                  <span className="mr-1 text-accent">草稿</span>
                  {summary.slice(0, 120)}
                </>
              ) : (
                session.projectName
              )}
            </span>
          )}
        </span>
        <SessionTime session={session} />
      </button>
      <Menu.Root>
        <Menu.Trigger
          aria-label={`${title} 的更多操作`}
          className="mx-0.5 grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted transition-colors hover:bg-panel hover:text-fg data-[popup-open]:bg-panel"
        >
          <MoreHorizontal className="size-4" aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner side="bottom" align="end" sideOffset={4} className="z-[70]">
            <Menu.Popup className="genie-popup w-36 rounded-xl bg-panel p-1 shadow-lift ring-1 ring-line">
              <Menu.Item
                className={menuItem}
                onClick={() => {
                  setDraft(session.title ?? "");
                  setMode("rename");
                }}
              >
                <Pencil className="size-4 text-muted" aria-hidden="true" />
                重命名
              </Menu.Item>
              {!session.projectId && (
                <Menu.Item className={menuItem} onClick={() => void assign()}>
                  <Folder size={16} />
                  加入项目
                </Menu.Item>
              )}
              <Menu.Item
                disabled={session.running}
                title={session.running ? "请先停止生成" : undefined}
                className={cx(menuItem, "text-danger data-disabled:opacity-40")}
                onClick={() => setMode("confirm")}
              >
                <Trash2 className="size-4" aria-hidden="true" />
                删除
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}

function RoomHistory({ needle }: { needle: string }) {
  const [list, set] = useState<{ id: string; name: string; sessionTitle?: string | null }[]>();
  const [error, fail] = useState("");
  const [attempt, retry] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    fail("");
    request<NonNullable<typeof list>>("/rooms", { signal: controller.signal })
      .then(set)
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [attempt]);
  if (error)
    return (
      <p role="alert" className="px-3 text-sm text-danger">
        {error} <button onClick={() => retry(attempt + 1)}>重试</button>
      </p>
    );
  if (!list)
    return (
      <p role="status" className="px-3 text-sm text-muted">
        正在读取房间…
      </p>
    );
  const matches = list.filter((r) =>
    [r.name, r.sessionTitle].some((v) => v?.toLowerCase().includes(needle)),
  );
  return (
    <>
      <ul>
        {matches.map((r) => (
          <li key={r.id}>
            <a
              className="flex items-center gap-3 rounded-xl p-3 text-sm hover:bg-hover"
              href={"/workbench/#rooms/" + r.id}
              target="_blank"
              rel="noopener"
            >
              <UsersRound size={17} className="shrink-0 text-muted" />
              <span className="min-w-0">
                <span className="block truncate">{r.name}</span>
                {r.sessionTitle && (
                  <span className="block truncate text-xs text-muted">{r.sessionTitle}</span>
                )}
              </span>
            </a>
          </li>
        ))}
      </ul>
      {!matches.length && (
        <p className="p-4 text-center text-sm text-muted">
          {needle ? "没有匹配的房间" : "还没有加入房间"}
        </p>
      )}
      <a
        className="block p-3 text-center text-sm text-muted hover:text-fg"
        href="/workbench/#rooms"
        target="_blank"
        rel="noopener"
      >
        打开共创房间
      </a>
    </>
  );
}
export function SessionDrawer({
  initialView,
  open,
  reload,
  onOpenChange,
  sessions,
  loadError,
  retry,
  loading,
  onMore,
  activeId,
  draftSummary,
  onOpen,
  onNewChat,
  onRename,
  onDelete,
}: {
  initialView: "recent" | "projects";
  open: boolean;
  reload: () => void;
  onOpenChange: (open: boolean) => void;
  sessions: Session[] | null;
  loadError: string | null;
  retry: () => void;
  loading: boolean;
  onMore?: () => void;
  activeId: string | null;
  draftSummary: (id: string | null) => string;
  onOpen: (id: string) => void;
  onNewChat: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [view, select] = useState<"recent" | "rooms" | "projects" | "drafts">("recent");
  useEffect(() => {
    if (open) select(initialView);
  }, [open, initialView]);
  const needle = query.trim().toLowerCase();
  const home = open ? draftSummary(null) : "";
  const summaries = new Map<string, string>();
  if (open)
    for (const session of sessions ?? []) {
      const summary = draftSummary(session.id);
      if (summary) summaries.set(session.id, summary);
    }
  const showHome =
    home &&
    view !== "projects" &&
    (view === "drafts" || !!needle) &&
    matchesSession({ title: "新对话" }, home, needle);
  const matches = open
    ? sessions?.filter((session) => {
        const draft = summaries.get(session.id) ?? "";
        return (view !== "drafts" || draft) && matchesSession(session, draft, needle);
      })
    : undefined;
  const groups = matches && view !== "projects" ? groupSessions(matches) : [];
  const row = (session: Session) => (
    <SessionRow
      summary={summaries.get(session.id) ?? ""}
      reload={reload}
      session={session}
      active={session.id === activeId}
      onOpen={() => onOpen(session.id)}
      onRename={(title) => onRename(session.id, title)}
      onDelete={() => onDelete(session.id)}
    />
  );
  return (
    <Dialog.Root
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(visible) => {
        if (!visible) {
          setQuery("");
          select("recent");
        }
      }}
    >
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#1c1b19]/20 transition-opacity duration-300 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 dark:bg-black/50" />
        <Dialog.Popup className="fixed inset-y-0 left-0 z-50 flex w-[348px] max-w-[94vw] flex-col bg-sidebar shadow-lift transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] outline-none data-[ending-style]:-translate-x-full data-[starting-style]:-translate-x-full">
          <div className="flex shrink-0 items-center gap-2 px-3 pt-3 pb-3">
            <Dialog.Close
              aria-label="收起历史会话"
              className="grid size-9 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg"
            >
              <ArrowLeftToLine size={18} />
            </Dialog.Close>
            <Dialog.Title className="mr-auto text-base font-semibold">历史会话</Dialog.Title>
            <button
              type="button"
              onClick={onNewChat}
              className="flex h-9 cursor-pointer items-center gap-1.5 rounded-xl bg-panel px-3 text-[13px] font-medium shadow-soft ring-1 ring-line hover:text-accent"
            >
              {home ? <PencilLine size={15} /> : <Plus size={16} />}
              {home ? "继续新对话草稿" : "新对话"}
            </button>
          </div>
          <div className="flex shrink-0 flex-col gap-2.5 px-4 pb-3">
            <FilterField
              label="搜索对话"
              placeholder={view === "rooms" ? "搜索房间或对话标题" : "搜索标题、项目或草稿"}
              query={query}
              search={setQuery}
            />
            <ChoiceStrip
              className="panel-filter"
              label="筛选对话"
              value={view}
              onSelect={select}
              items={[
                { id: "recent", label: "最近" },
                { id: "rooms", label: "房间" },
                { id: "projects", label: "项目" },
                {
                  id: "drafts",
                  label: "草稿",
                  count: summaries.size + Number(!!home) || undefined,
                },
              ]}
            />
          </div>
          <nav
            aria-label={view === "rooms" ? "房间会话" : "最近对话"}
            className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-3 pb-4"
          >
            {view === "rooms" ? (
              <RoomHistory needle={needle} />
            ) : (
              <>
                {loadError && (
                  <p role="alert" className="px-3 py-2 text-sm text-danger wrap-anywhere">
                    {loadError}{" "}
                    <button className="cursor-pointer underline" onClick={retry}>
                      重试
                    </button>
                  </p>
                )}
                {open && (
                  <div hidden={view !== "projects"}>
                    <ProjectPanel
                      active={activeId}
                      needle={needle}
                      sessions={view === "projects" ? (matches ?? []) : []}
                      renderSession={(session) => row({ ...session, projectName: "" })}
                      onOpen={onOpen}
                      reload={reload}
                    />
                  </div>
                )}
                {view === "drafts" && (
                  <p className="px-2.5 py-2 text-xs text-muted">
                    草稿仅在当前页面保留，刷新后会清空。
                  </p>
                )}
                {showHome && (
                  <button
                    onClick={onNewChat}
                    className="flex min-h-11 w-full cursor-pointer items-center gap-2.5 rounded-xl p-2.5 text-left text-sm hover:bg-hover"
                  >
                    <PencilLine size={16} className="shrink-0 text-accent" />
                    <span className="min-w-0">
                      新对话
                      <span className="block truncate text-xs text-muted">
                        {home.slice(0, 120)}
                      </span>
                    </span>
                  </button>
                )}
                {view !== "projects" && !loadError && matches?.length === 0 && !showHome && (
                  <div role="status" className="px-3 py-8 text-center text-sm text-muted">
                    {needle
                      ? onMore
                        ? "已加载的对话中没有匹配结果"
                        : "没有匹配的对话"
                      : view === "drafts"
                        ? "还没有未发送的草稿"
                        : "还没有对话"}
                    {needle && (
                      <button
                        className="mx-auto mt-2 block cursor-pointer text-accent"
                        onClick={() => setQuery("")}
                      >
                        清空搜索
                      </button>
                    )}
                  </div>
                )}
                {!sessions && !loadError && (
                  <div className="space-y-2 px-1 pt-2" aria-hidden="true">
                    {[72, 56, 64].map((width) => (
                      <div
                        key={width}
                        className="h-9 animate-pulse rounded-full bg-hover"
                        style={{ width: `${width}%` }}
                      />
                    ))}
                  </div>
                )}
                {groups.map((group) => (
                  <section key={group.label} className="mt-3 first:mt-0">
                    <h2 className="px-2.5 pt-1 pb-1 text-xs font-medium text-faint">
                      {group.label}
                    </h2>
                    <ul className="space-y-0.5">
                      {group.items.map((session) => (
                        <li key={session.id}>{row(session)}</li>
                      ))}
                    </ul>
                  </section>
                ))}
                {onMore && !loadError && (
                  <button
                    className="mt-2 flex min-h-10 w-full cursor-pointer items-center justify-center rounded-xl text-[13px] text-muted hover:bg-hover hover:text-fg disabled:cursor-default"
                    disabled={loading}
                    onClick={onMore}
                  >
                    {loading ? "正在读取…" : needle ? "在更早的对话中继续搜索" : "加载更早的对话"}
                  </button>
                )}
              </>
            )}
          </nav>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

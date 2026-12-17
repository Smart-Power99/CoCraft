import { request, sendJson, describeError } from "../api.ts";
import { ProjectPanel } from "./ProjectPanel.tsx";
import type { Session } from "@cocraft/protocol";
import { Dialog } from "@base-ui/react/dialog";
import { Menu } from "@base-ui/react/menu";
import {
  Folder,
  ArrowLeftToLine,
  MoreHorizontal,
  Pencil,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useState, type FormEvent } from "react";
import { cx } from "../ui.tsx";
import { Seek } from "./bencho/Seek.tsx";
import { Wordmark } from "./Header.tsx";

const DAY = 86_400_000;

function groupSessions(sessions: Session[]): { label: string; items: Session[] }[] {
  const startOfToday = new Date().setHours(0, 0, 0, 0);
  const groups = [
    { label: "今天", items: [] as Session[] },
    { label: "昨天", items: [] as Session[] },
    { label: "最近 7 天", items: [] as Session[] },
    { label: "更早", items: [] as Session[] },
  ];
  for (const session of sessions) {
    const at = Date.parse(session.updatedAt);
    const group =
      at >= startOfToday ? 0 : at >= startOfToday - DAY ? 1 : at >= startOfToday - 6 * DAY ? 2 : 3;
    groups[group]!.items.push(session);
  }
  return groups.filter((group) => group.items.length > 0);
}

const menuItem =
  "flex h-9 cursor-pointer items-center gap-2.5 rounded-lg px-2.5 text-sm outline-none select-none data-[highlighted]:bg-hover";

function SessionRow({
  session,
  reload,
  active,
  onOpen,
  onRename,
  onDelete,
}: {
  session: Session;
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

  if (choices || problem)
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
    const value = draft.trim();
    if (!value || value === session.title) return setMode("view");
    setBusy(true);
    try {
      await onRename(value);
      setMode("view");
    } finally {
      setBusy(false);
    }
  };

  if (mode === "rename") {
    return (
      <form onSubmit={(event) => void rename(event)} className="px-1">
        <input
          autoFocus
          value={draft}
          maxLength={200}
          disabled={busy}
          aria-label="对话名称"
          onChange={(event) => setDraft(event.target.value)}
          onBlur={(event) => void rename(event)}
          onKeyDown={(event) =>
            event.key === "Escape" && (event.stopPropagation(), setMode("view"))
          }
          className="h-10 w-full rounded-full bg-panel px-3.5 text-sm text-fg ring-2 ring-accent outline-none"
        />
      </form>
    );
  }

  if (mode === "confirm") {
    return (
      <div className="rise-in flex items-center gap-2 rounded-2xl bg-danger-soft py-1.5 pr-1.5 pl-3.5 text-sm text-danger">
        <span className="min-w-0 flex-1 truncate">删除「{title}」？</span>
        <button
          type="button"
          onClick={() => setMode("view")}
          className="h-8 cursor-pointer rounded-full px-3 text-fg transition-colors hover:bg-hover"
        >
          取消
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => {
            setBusy(true);
            void onDelete().finally(() => setBusy(false));
          }}
          className="h-8 cursor-pointer rounded-full bg-danger px-3 font-medium text-white transition-opacity hover:opacity-90 disabled:opacity-50 dark:text-[#1c1b19]"
        >
          删除
        </button>
      </div>
    );
  }

  return (
    <div
      className={cx(
        "group relative flex items-center rounded-full transition-colors",
        active ? "bg-accent-soft text-fg" : "hover:bg-hover",
      )}
    >
      <button
        type="button"
        onClick={onOpen}
        aria-current={active ? "page" : undefined}
        className="h-10 min-w-0 flex-1 cursor-pointer truncate rounded-full pr-10 pl-4 text-left text-sm"
      >
        {session.projectName ? session.projectName + " / " : ""}
        {title}
      </button>
      <Menu.Root>
        <Menu.Trigger
          aria-label={`${title} 的更多操作`}
          className="absolute right-1 flex size-8 cursor-pointer items-center justify-center rounded-full text-muted opacity-0 transition-[opacity,background-color] group-focus-within:opacity-100 group-hover:opacity-100 hover:bg-hover data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100"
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
              <Menu.Item className={cx(menuItem, "text-danger")} onClick={() => setMode("confirm")}>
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

export function SessionDrawer({
  open,
  reload,
  onOpenChange,
  sessions,
  loadError,
  activeId,
  onOpen,
  onNewChat,
  onRename,
  onDelete,
}: {
  open: boolean;
  reload: () => void;
  onOpenChange: (open: boolean) => void;
  sessions: Session[] | null;
  loadError: string | null;
  activeId: string | null;
  onOpen: (id: string) => void;
  onNewChat: () => void;
  onRename: (id: string, title: string) => Promise<void>;
  onDelete: (id: string) => Promise<void>;
}) {
  const [query, setQuery] = useState("");
  const [searching, setSearching] = useState(false);
  const needle = query.trim().toLowerCase();
  const matches = sessions?.filter((session) =>
    needle
      ? [session.title ?? "新对话", session.projectName].join(" ").toLowerCase().includes(needle)
      : !session.projectId,
  );
  const groups = matches ? groupSessions(matches) : [];
  return (
    <Dialog.Root open={open} onOpenChange={onOpenChange}>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-[#1c1b19]/20 transition-opacity duration-300 data-[ending-style]:opacity-0 data-[starting-style]:opacity-0 dark:bg-black/50" />
        <Dialog.Popup className="fixed inset-y-0 left-0 z-50 flex w-[300px] max-w-[86vw] flex-col bg-sidebar shadow-lift transition-transform duration-300 ease-[cubic-bezier(0.2,0,0,1)] outline-none data-[ending-style]:-translate-x-full data-[starting-style]:-translate-x-full">
          <div className="flex h-16 shrink-0 items-center justify-between pr-2 pl-4">
            <Dialog.Title className="text-[24px] leading-none text-fg">
              <Wordmark />
              <span className="sr-only">历史会话</span>
            </Dialog.Title>
            <Dialog.Close
              aria-label="收起历史会话"
              className="inline-flex size-10 cursor-pointer items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 hover:bg-hover hover:text-fg active:scale-95"
            >
              <ArrowLeftToLine className="size-[18px]" aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div className="flex items-center gap-2 px-3 pb-3">
            <button
              type="button"
              onClick={onNewChat}
              aria-label="新对话"
              className={cx(
                "flex h-10 shrink-0 cursor-pointer items-center gap-2.5 overflow-hidden rounded-full bg-panel text-sm font-medium whitespace-nowrap text-fg shadow-soft ring-1 ring-line transition-[transform,box-shadow] duration-150 hover:-translate-y-px hover:shadow-lift active:translate-y-0 active:scale-[0.98]",
                searching ? "w-10 justify-center" : "flex-1 px-4",
              )}
            >
              <Plus className="size-[18px] shrink-0 text-accent" aria-hidden="true" />
              {!searching && "新对话"}
            </button>
            <Seek
              className={searching ? "min-w-0 flex-1" : "w-10"}
              label="搜索对话"
              icon={<Search aria-hidden="true" />}
              width={320}
              value={query}
              onValue={setQuery}
              placeholder="按标题搜索"
              onOpenChange={setSearching}
            />
          </div>
          <nav aria-label="最近对话" className="min-h-0 flex-1 overflow-y-auto px-3 pb-4">
            {open && !needle && (
              <ProjectPanel
                active={activeId}
                sessions={sessions ?? []}
                renderSession={(session) => (
                  <SessionRow
                    reload={reload}
                    session={{ ...session, projectName: "" }}
                    active={session.id === activeId}
                    onOpen={() => onOpen(session.id)}
                    onRename={(title) => onRename(session.id, title)}
                    onDelete={() => onDelete(session.id)}
                  />
                )}
                onOpen={onOpen}
                reload={reload}
              />
            )}
            {loadError && <p className="px-3 py-2 text-sm text-danger">{loadError}</p>}
            {needle && matches?.length === 0 && (
              <p className="px-3 py-6 text-center text-sm text-faint">
                没有标题包含「{query.trim()}」的对话。
              </p>
            )}
            {sessions && sessions.length === 0 && (
              <p className="px-3 py-6 text-center text-sm leading-6 text-faint">
                还没有对话。
                <br />
                发出第一条消息后会出现在这里。
              </p>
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
                <h2 className="px-4 pt-1 pb-1.5 text-xs font-medium text-faint">{group.label}</h2>
                <ul className="space-y-0.5">
                  {group.items.map((session) => (
                    <li key={session.id}>
                      <SessionRow
                        reload={reload}
                        session={session}
                        active={session.id === activeId}
                        onOpen={() => onOpen(session.id)}
                        onRename={(title) => onRename(session.id, title)}
                        onDelete={() => onDelete(session.id)}
                      />
                    </li>
                  ))}
                </ul>
              </section>
            ))}
          </nav>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

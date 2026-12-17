import { useEffect, useState } from "react";
import { Menu } from "@base-ui/react/menu";
import {
  Folder,
  FolderOpen,
  FolderPlus,
  ChevronDown,
  SquarePen,
  MoreHorizontal,
  X,
  Check,
  RotateCw,
  Pencil,
  Trash2,
} from "lucide-react";
import type { Session, Workspace, Project } from "@cocraft/protocol";
import { describeError, request, sendJson } from "../api.ts";

const field = "min-w-0 w-full rounded-xl border border-line bg-panel px-3 py-2 text-sm";
const action =
  "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-hover disabled:opacity-50";
export function ProjectPanel({
  active,
  sessions,
  renderSession,
  onOpen,
  reload,
}: {
  active: string | null;
  sessions: Session[];
  renderSession: (s: Session) => React.ReactNode;
  onOpen: (id: string) => void;
  reload: () => void;
}) {
  const [mode, change] = useState<{ id: string; action: "delete" | "rename" }>();
  const [draft, type] = useState("");
  const [shown, show] = useState(true);
  const [collapsed, collapse] = useState<string[]>([]);
  const [expanded, expand] = useState<string[]>([]);
  const [list, setList] = useState<Pick<Project, "id" | "name">[]>([]);
  const [adding, add] = useState(false);
  const [name, rename] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [version, bump] = useState(0);
  useEffect(() => {
    let alive = true;
    fail("");
    request<Pick<Project, "id" | "name">[]>("/projects")
      .then((items) => {
        if (alive) setList(items);
      })
      .catch((e) => {
        if (alive) fail(describeError(e));
      });
    return () => {
      alive = false;
    };
  }, [version]);
  async function run(job: () => Promise<void>) {
    lock(true);
    fail("");

    try {
      await job();
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  function attach(id: string) {
    void run(async () => {
      const row = await request<{ id: string }>(
        "/projects/" + id + "/sessions",
        sendJson("POST", {}),
      );
      reload();
      onOpen(row.id);
    });
  }

  function update(id: string, remove: boolean) {
    void run(async () => {
      const row = await request<Pick<Project, "id" | "name">>(
        "/projects/" + id,
        remove ? { method: "DELETE" } : sendJson("PATCH", { name: draft.trim() }),
      );
      setList((old) =>
        remove ? old.filter((p) => p.id !== id) : old.map((p) => (p.id === id ? row : p)),
      );
      change(undefined);
      reload();
    });
  }
  return (
    <fieldset disabled={busy} className="mb-3 min-w-0 text-sm">
      <div className="flex items-center justify-between text-faint">
        <button
          aria-expanded={shown}
          className={action + " font-medium hover:text-fg"}
          onClick={() => show(!shown)}
        >
          项目
          <ChevronDown size={14} className={shown ? "" : "-rotate-90"} />
        </button>
        <button
          title="新建项目"
          aria-label="新建项目"
          className={action + " hover:text-fg"}
          onClick={() => {
            show(true);
            add(!adding);
          }}
        >
          <FolderPlus size={16} />
        </button>
      </div>
      {shown && (
        <>
          {adding && (
            <form
              className="my-1 flex items-center rounded-xl bg-panel px-2 shadow-soft ring-1 ring-line focus-within:ring-muted"
              onKeyDown={(e) => {
                if (e.key === "Escape") {
                  e.stopPropagation();
                  add(false);
                }
              }}
              onSubmit={(e) => {
                e.preventDefault();
                if (!name.trim() || busy) return;
                void run(async () => {
                  const row = await request<Project>(
                    "/projects",
                    sendJson("POST", { name: name.trim() }),
                  );
                  setList((old) => [row, ...old]);
                  rename("");
                  add(false);
                });
              }}
            >
              <Folder size={16} className="text-muted" />
              <input
                autoFocus
                aria-label="项目名称"
                placeholder="项目名称"
                maxLength={80}
                value={name}
                onChange={(e) => rename(e.target.value)}
                className="h-9 min-w-0 flex-1 bg-transparent px-2 outline-none!"
              />
              <button className={action} aria-label="创建" title="创建" disabled={!name.trim()}>
                <Check size={16} />
              </button>
              <button className={action} type="button" aria-label="取消" onClick={() => add(false)}>
                <X size={15} />
              </button>
            </form>
          )}
          {list.map(({ id, name }) => {
            const chats = sessions.filter((s) => s.projectId === id);
            const open = !collapsed.includes(id),
              all = expanded.includes(id);
            const Icon = open ? FolderOpen : Folder;
            const visible = all ? chats : chats.filter((s, i) => i < 4 || s.id === active);
            if (mode?.id === id)
              return mode.action === "rename" ? (
                <form
                  key={id}
                  className="flex items-center rounded-xl bg-panel px-2 ring-1 ring-line focus-within:ring-muted"
                  onSubmit={(e) => {
                    e.preventDefault();
                    if (draft.trim() && !busy) update(id, false);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === "Escape") {
                      e.stopPropagation();
                      change(undefined);
                    }
                  }}
                >
                  <input
                    autoFocus
                    onFocus={(e) => e.target.select()}
                    aria-label="项目新名称"
                    className="h-9 min-w-0 flex-1 bg-transparent px-1 outline-none!"
                    maxLength={80}
                    value={draft}
                    onChange={(e) => type(e.target.value)}
                  />
                  <button className={action} disabled={!draft.trim()} aria-label="保存名称">
                    <Check size={16} />
                  </button>
                  <button
                    type="button"
                    aria-label="取消"
                    className={action}
                    onClick={() => change(undefined)}
                  >
                    <X size={16} />
                  </button>
                </form>
              ) : (
                <div key={id} className="rounded-xl bg-hover p-3">
                  <p className="wrap-anywhere">删除「{name}」及其项目记忆？</p>
                  <p className="mt-1 text-xs text-muted">对话和附件会保留在历史记录中。</p>
                  <div className="mt-2 flex justify-end">
                    <button className={action} onClick={() => change(undefined)}>
                      取消
                    </button>
                    <button className={action + " text-danger"} onClick={() => update(id, true)}>
                      确认删除
                    </button>
                  </div>
                </div>
              );
            return (
              <section key={id}>
                <div className="group/folder flex items-center rounded-xl hover:bg-hover">
                  <button
                    aria-expanded={open}
                    onClick={() =>
                      collapse(open ? [...collapsed, id] : collapsed.filter((k) => k !== id))
                    }
                    className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-xl px-2 text-left"
                  >
                    <Icon size={16} className="shrink-0 text-muted" />
                    <span className="truncate">{name}</span>
                  </button>
                  <div className="flex text-muted group-focus-within/folder:opacity-100 group-hover/folder:opacity-100 [@media(hover:hover)]:opacity-0">
                    <Menu.Root>
                      <Menu.Trigger aria-label={name + " 的项目操作"} className={action}>
                        <MoreHorizontal size={16} />
                      </Menu.Trigger>
                      <Menu.Portal>
                        <Menu.Positioner
                          side="bottom"
                          align="end"
                          sideOffset={4}
                          className="z-[70]"
                        >
                          <Menu.Popup className="genie-popup w-36 rounded-xl bg-panel p-1 shadow-lift ring-1 ring-line">
                            <Menu.Item
                              className={action + " data-[highlighted]:bg-hover"}
                              onClick={() => {
                                type(name);
                                change({ id, action: "rename" });
                              }}
                            >
                              <Pencil size={15} />
                              重命名
                            </Menu.Item>
                            <Menu.Item
                              className={action + " text-danger data-[highlighted]:bg-hover"}
                              onClick={() => change({ id, action: "delete" })}
                            >
                              <Trash2 size={15} />
                              删除
                            </Menu.Item>
                          </Menu.Popup>
                        </Menu.Positioner>
                      </Menu.Portal>
                    </Menu.Root>
                    <button
                      className={action}
                      title="新建对话"
                      aria-label={name + " 新建对话"}
                      onClick={() => attach(id)}
                    >
                      <SquarePen size={15} />
                    </button>
                  </div>
                </div>
                {open && (
                  <div className="ml-[18px]">
                    {visible.map((s) => (
                      <div key={s.id}>{renderSession(s)}</div>
                    ))}
                    {chats.length > 4 && (all || visible.length < chats.length) && (
                      <button
                        className={action + " ml-2 text-faint"}
                        onClick={() =>
                          expand(all ? expanded.filter((k) => k !== id) : [...expanded, id])
                        }
                      >
                        {all ? "收起" : "展开显示"}
                      </button>
                    )}
                    {!chats.length && (
                      <button className={action + " ml-2 text-muted"} onClick={() => attach(id)}>
                        新建对话
                      </button>
                    )}
                  </div>
                )}
              </section>
            );
          })}
        </>
      )}
      {error && (
        <p role="alert" className="text-danger">
          {error} <button onClick={() => bump((v) => v + 1)}>刷新</button>
        </p>
      )}
    </fieldset>
  );
}
export function ProjectContext({
  selected,
  onContinue,
  onOpen,
  canContinue,
}: {
  selected: string;
  onContinue: (id: string) => void;
  onOpen: (id: string) => void;
  canContinue: boolean;
}) {
  const [enabled, enable] = useState(true);
  const [clear, forget] = useState(false);
  const [project, set] = useState<Workspace>();
  const [notes, edit] = useState("");
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  const [notice, say] = useState("");
  const [version, bump] = useState(0);
  const path = "/projects/" + selected;
  useEffect(() => {
    let alive = true;
    set(undefined);
    fail("");
    say("");
    request<Workspace>(path)
      .then((data) => {
        if (!alive) return;
        set(data);
        edit(data.notes);
        enable(data.autoEnabled);
        forget(false);
      })
      .catch((e) => {
        if (alive) fail(describeError(e));
      });
    return () => {
      alive = false;
    };
  }, [selected, path, version]);
  async function run(job: () => Promise<void>) {
    lock(true);
    fail("");
    say("");
    try {
      await job();
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  return (
    <section className="mt-6 space-y-3 border-t border-line pt-4 text-sm">
      {project && (
        <fieldset disabled={busy} className="min-w-0 space-y-3">
          <h3 className="truncate font-medium">{project.name}</h3>{" "}
          <label className="flex items-center gap-2">
            <input type="checkbox" checked={enabled} onChange={(e) => enable(e.target.checked)} />
            自动整理与使用项目记忆
          </label>
          <p className="text-xs text-muted">仅保留明确的长期约定，最多六条。手写备注优先。</p>
          {!clear &&
            project.autoNotes.map((item) => (
              <p key={item} className="wrap-anywhere">
                {item}
              </p>
            ))}
          {project.autoNotes.length > 0 && (
            <button className={action} onClick={() => forget(!clear)}>
              {clear ? "撤销清空" : "清空自动记忆"}
            </button>
          )}
          <label className="block">手写备注</label>
          <textarea
            aria-label="项目记忆"
            value={notes}
            onChange={(e) => edit(e.target.value)}
            maxLength={24000}
            rows={6}
            className={field}
          />
          <button
            className={action}
            disabled={project.notes === notes && enabled === project.autoEnabled && !clear}
            onClick={() =>
              void run(async () => {
                const saved = await request<Project>(
                  path,
                  sendJson("PUT", {
                    notes,
                    autoEnabled: enabled,
                    clearAuto: clear,
                    name: project.name,
                    revision: project.revision,
                  }),
                );
                set({ ...project, ...saved });
                forget(false);
                say("项目记忆已保存");
              })
            }
          >
            保存项目记忆
          </button>
          {project.checkpoints.map((c) => (
            <div key={c.runId} className="my-1 rounded-xl bg-panel p-2 wrap-anywhere">
              <button
                className="cursor-pointer text-left font-medium"
                onClick={() => onOpen(c.sessionId)}
              >
                {c.goal}
              </button>
              <p className="my-1 text-xs text-muted">
                {c.recoveryStatus === "cancelled"
                  ? "已取消 · "
                  : c.recoveryStatus
                    ? "运行中断 · "
                    : ""}
                {c.remaining.join(" · ")}
              </p>
              {c.uncertain?.length ? (
                <p className="my-1 text-xs text-accent">结果待核实 · {c.uncertain.join("、")}</p>
              ) : null}
              {c.files?.length ? (
                <p className="my-1 text-xs text-muted break-all">
                  续做时核验并带入 {c.files.join("、")}
                </p>
              ) : null}

              <button
                disabled={!canContinue}
                className={action}
                onClick={() => onContinue(c.runId)}
              >
                <RotateCw size={13} />
                在当前对话续做
              </button>
            </div>
          ))}
          {project.checkpoints.length > 0 && !canContinue && (
            <p className="text-xs text-muted">请打开项目对话并清空草稿后续做。</p>
          )}
        </fieldset>
      )}{" "}
      {notice && (
        <p role="status" className="px-2 text-xs text-muted">
          {notice}
        </p>
      )}
      {error && (
        <p role="alert" className="px-2 text-xs text-danger">
          {error} <button onClick={() => bump((v) => v + 1)}>刷新</button>
        </p>
      )}
    </section>
  );
}

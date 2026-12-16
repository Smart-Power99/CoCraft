import { useEffect, useState } from "react";
import { Folder, Plus, FilePlus2, RotateCw } from "lucide-react";
import type { Workspace, Project } from "@cocraft/protocol";
import { describeError, request, sendJson } from "../api.ts";

const field = "min-w-0 w-full rounded-xl border border-line bg-panel px-3 py-2 text-sm";
const action =
  "flex cursor-pointer items-center gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-hover disabled:opacity-50";
export function ProjectPanel({
  active,
  selected,
  select,
  onOpen,
  reload,
  onContinue,
  canContinue,
}: {
  active: string | null;
  selected: string;
  select: (id: string) => void;
  onOpen: (id: string) => void;
  reload: () => void;
  onContinue: (id: string) => void;
  canContinue: boolean;
}) {
  const [list, setList] = useState<Pick<Project, "id" | "name">[]>([]);
  const [project, set] = useState<Workspace>();
  const [adding, add] = useState(false);
  const [name, rename] = useState("");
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
    Promise.all([
      request<Pick<Project, "id" | "name">[]>("/projects"),
      selected ? request<Workspace>(path) : undefined,
    ])
      .then(([items, data]) => {
        if (!alive) return;
        setList(items);
        set(data);
        edit(data?.notes ?? "");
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
  function attach(sessionId?: string) {
    void run(async () => {
      const row = await request<{ id: string }>(
        path + "/sessions",
        sendJson("POST", { sessionId }),
      );
      reload();
      if (sessionId) bump((v) => v + 1);
      else onOpen(row.id);
    });
  }
  const inside = !!active && project?.sessions.some((s) => s.id === active);
  return (
    <fieldset disabled={busy} className="mb-3 min-w-0 space-y-2 border-b border-line pb-3 text-sm">
      <div className="flex items-center gap-1">
        <Folder size={16} className="ml-2 shrink-0 text-muted" />
        <select
          aria-label="选择项目"
          className="min-w-0 flex-1 cursor-pointer truncate bg-transparent p-2 font-medium"
          value={selected}
          onChange={(e) => select(e.target.value)}
        >
          <option value="">全部项目与对话</option>
          {list.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <button
          aria-label="新建项目"
          title="新建项目"
          className={action}
          onClick={() => add(!adding)}
        >
          <Plus size={16} />
        </button>
      </div>
      {adding && (
        <form
          className="flex gap-1"
          onSubmit={(e) => {
            e.preventDefault();
            void run(async () => {
              const row = await request<Project>(
                "/projects",
                sendJson("POST", { name: name.trim() }),
              );
              rename("");
              add(false);
              select(row.id);
            });
          }}
        >
          <input
            autoFocus
            aria-label="项目名称"
            className={field}
            value={name}
            onChange={(e) => rename(e.target.value)}
            maxLength={80}
            placeholder="项目名称"
          />
          <button disabled={!name.trim()} className="shrink-0 cursor-pointer px-2 text-accent">
            创建
          </button>
        </form>
      )}
      {project && (
        <>
          <button className={action} onClick={() => attach()}>
            <Plus size={15} />
            在项目中新建对话
          </button>
          {active && !inside && (
            <button className={action} onClick={() => attach(active)}>
              将当前对话加入项目
            </button>
          )}
          <details>
            <summary className="cursor-pointer p-2">项目记忆</summary>
            <p className="mb-2 px-2 text-xs leading-5 text-muted">
              每行一条，按相关性取前 5 条发送给模型。以 * 开头优先。请勿填写密钥。
            </p>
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
              disabled={project.notes === notes}
              onClick={() =>
                void run(async () => {
                  const saved = await request<Project>(
                    path,
                    sendJson("PUT", { notes, name: project.name, revision: project.revision }),
                  );
                  set({ ...project, ...saved });
                  say("项目记忆已保存");
                })
              }
            >
              保存项目记忆
            </button>
          </details>
          <details>
            <summary className="cursor-pointer p-2">项目文件 · {project.files.length}</summary>
            {!inside && <p className="px-2 text-xs text-muted">进入项目中的对话后可导入副本。</p>}
            {project.files.length === 0 && (
              <p className="px-2 text-xs text-muted">项目对话中的附件和成果会出现在这里。</p>
            )}
            {project.files.map((f) => (
              <div key={f.sessionId + f.id} className="flex items-center py-1 pl-2">
                <button
                  className="min-w-0 flex-1 cursor-pointer text-left"
                  onClick={() => onOpen(f.sessionId)}
                >
                  <span className="block truncate">{f.name}</span>
                  <span className="block truncate text-xs text-muted">
                    {project.sessions.find((s) => s.id === f.sessionId)?.title || "新对话"}
                  </span>
                </button>
                {inside && active !== f.sessionId && (
                  <button
                    className={action + " shrink-0"}
                    title="复制到当前对话"
                    onClick={() =>
                      void run(async () => {
                        await request(
                          path + "/copy",
                          sendJson("POST", { from: f.sessionId, to: active, fileId: f.id }),
                        );
                        reload();
                        say("已复制到当前对话");
                      })
                    }
                  >
                    <FilePlus2 size={14} />
                    导入
                  </button>
                )}
              </div>
            ))}
          </details>
          {project.checkpoints.length > 0 && (
            <details>
              <summary className="cursor-pointer p-2">
                未完成任务 · {project.checkpoints.length}
              </summary>
              {project.checkpoints.map((c) => (
                <div key={c.runId} className="my-1 rounded-xl bg-panel p-2 wrap-anywhere">
                  <button
                    className="cursor-pointer text-left font-medium"
                    onClick={() => onOpen(c.sessionId)}
                  >
                    {c.goal}
                  </button>
                  <p className="my-1 text-xs text-muted">{c.remaining.join(" · ")}</p>
                  <button
                    disabled={!inside || !canContinue}
                    className={action}
                    onClick={() => onContinue(c.runId)}
                  >
                    <RotateCw size={13} />
                    在当前对话续做
                  </button>
                </div>
              ))}
              {(!inside || !canContinue) && (
                <p className="text-xs text-muted">请打开项目对话并清空草稿后续做。</p>
              )}
            </details>
          )}
        </>
      )}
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
    </fieldset>
  );
}

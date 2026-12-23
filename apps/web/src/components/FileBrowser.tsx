import { useEffect, useState } from "react";
import { ChevronRight, File, Search, Download, FilePlus2, X } from "lucide-react";
import { projectPictures } from "./LinkedPreview.tsx";
import type { Workspace, SessionFile } from "@cocraft/protocol";
import { describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import type { Preview } from "./preview.ts";

const icon =
  "grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg";
export function FileBrowser({
  sessionId,
  files,
  projectId,
  onPreview,
  selected,
  close,
  refresh,
  useFile,
}: {
  sessionId: string;
  files: SessionFile[];
  projectId?: string;
  onPreview: (p: Preview) => void;
  selected?: string;
  close: () => void;
  useFile: (file: SessionFile) => void;
  refresh: () => void;
}) {
  const [query, search] = useState("");
  const [workspace, set] = useState<Workspace>();
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);

  const [collapsed, toggle] = useState<string[]>([]);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    request<Workspace>("/projects/" + projectId)
      .then((row) => {
        if (live) set(row);
      })
      .catch((e) => {
        if (live) fail(describeError(e));
      });
    return () => {
      live = false;
    };
  }, [projectId]);
  async function copy(from: string, fileId: string, name: string) {
    lock(true);
    fail("");

    try {
      const images = await projectPictures(from, fileId, name);
      const file = await request<SessionFile>(
        "/projects/" + projectId + "/copy",
        sendJson("POST", { from, to: sessionId, fileId, images }),
      );
      refresh();
      useFile(file);
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  const current = files;
  const groups = [
    { id: sessionId, title: "当前对话", files: [...files].reverse() },
    ...(workspace?.sessions ?? [])
      .filter((s) => s.id !== sessionId)
      .map((s) => ({ ...s, files: workspace!.files.filter((f) => f.sessionId === s.id) })),
  ]
    .map((g) => ({
      ...g,
      files: g.files.filter((f) => f.name.toLowerCase().includes(query.trim().toLowerCase())),
    }))
    .filter((g) => g.files.length);
  return (
    <aside
      aria-label="文件浏览器"
      className="flex w-64 shrink-0 flex-col overflow-y-auto border-l border-line bg-panel px-2 py-3 text-sm max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:w-full"
    >
      <div className="mb-2 flex items-center gap-1">
        <label className="flex min-w-0 flex-1 items-center gap-2 rounded-full border border-line px-3 text-muted focus-within:ring-1 focus-within:ring-muted">
          <Search size={14} />
          <input
            type="search"
            aria-label="筛选文件"
            placeholder="筛选文件…"
            value={query}
            onChange={(e) => search(e.target.value)}
            className="h-8 min-w-0 flex-1 bg-transparent outline-none!"
          />
        </label>
        <button className={icon} aria-label="关闭文件列表" onClick={close}>
          <X size={16} />
        </button>
      </div>
      {error && (
        <p role="alert" className="p-2 text-danger">
          {error}
        </p>
      )}
      {!groups.length && (
        <p className="p-2 text-muted">
          {query ? "没有匹配的文件" : projectId && !workspace && !error ? "正在读取…" : "暂无文件"}
        </p>
      )}
      {groups.map(({ id, title, files }) => {
        const open = !collapsed.includes(id);
        return (
          <section key={id}>
            <button
              aria-expanded={open}
              onClick={() => toggle(open ? [...collapsed, id] : collapsed.filter((k) => k !== id))}
              className="flex h-9 w-full cursor-pointer items-center gap-1 rounded-lg px-1 text-muted hover:bg-hover"
            >
              <ChevronRight size={14} className={open ? "rotate-90" : ""} />
              <span className="truncate">{title || "新对话"}</span>
            </button>
            {open &&
              files.map((f) => {
                const url = sessionFileUrl(id, f.id);
                const group =
                  id === sessionId
                    ? current
                    : (workspace?.files.filter((file) => file.sessionId === id) ?? []);
                const superseded = group.some((item) => item.parentId === f.id);
                const sameName = group.filter((item) => item.name === f.name).length > 1;

                return (
                  <div
                    key={url}
                    className={
                      "group flex items-center rounded-lg pl-2 hover:bg-hover " +
                      (selected === url ? "bg-hover" : "")
                    }
                  >
                    <button
                      title={f.name}
                      className="flex h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                      onClick={() => {
                        onPreview({ name: f.name, url });
                        if (matchMedia("(max-width:1023px)").matches) close();
                      }}
                    >
                      <File size={15} className="shrink-0 text-muted" />
                      <span className="truncate">{f.name}</span>
                      {(superseded || sameName) && (
                        <span className="shrink-0 text-xs text-muted">
                          {superseded ? "旧版" : f.parentId ? "最新" : f.id.slice(0, 5)}
                        </span>
                      )}
                    </button>
                    {id !== sessionId && (
                      <button
                        className={icon}
                        title="引用到当前对话"
                        aria-label={"引用 " + f.name}
                        disabled={busy}
                        onClick={() => void copy(id, f.id, f.name)}
                      >
                        <FilePlus2 size={14} />
                      </button>
                    )}
                    <a className={icon} href={url} download={f.name} aria-label={"下载 " + f.name}>
                      <Download size={14} />
                    </a>
                  </div>
                );
              })}
          </section>
        );
      })}
    </aside>
  );
}

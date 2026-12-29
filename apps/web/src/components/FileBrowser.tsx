import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { fileIndex } from "./fileSeries.ts";
import { FilterField } from "./SettingsFilter.tsx";
import { FileMark, roomFile } from "../rooms/RoomFile.tsx";
import { sessionFileKind } from "@cocraft/protocol";
import { useEffect, useState, useRef } from "react";
import { Folder, FolderOpen, ChevronRight, Download, FilePlus2, X } from "lucide-react";
import { projectPictures } from "./LinkedPreview.tsx";
import type { Workspace, SessionFile } from "@cocraft/protocol";
import { describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import type { Preview } from "./preview.ts";

const icon =
  "grid size-8 shrink-0 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover hover:text-fg";
export function FileBrowser({
  sessionId,
  files,
  loadError,
  projectId,
  onPreview,
  selected,
  close,
  refresh,
  useFile,
}: {
  sessionId: string;
  files?: SessionFile[];
  loadError?: string;
  projectId?: string;
  onPreview: (p: Preview) => void;
  selected?: string;
  close: () => void;
  useFile: (file: SessionFile) => void;
  refresh: () => void;
}) {
  const dismiss = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const frame = requestAnimationFrame(() => dismiss.current?.focus({ preventScroll: true }));
    return () => cancelAnimationFrame(frame);
  }, []);
  const [query, search] = useState("");
  const [workspace, set] = useState<Workspace>();
  const [error, fail] = useState("");
  const [busy, lock] = useState(false);

  const [view, select] = useState<"latest" | "all">("latest");
  const [projectError, projectFail] = useState("");
  const [attempt, retry] = useState(0);
  const needle = query.trim().toLowerCase();
  const [collapsed, toggle] = useState<string[]>([]);
  useEffect(() => {
    if (!projectId) return;
    let live = true;
    request<Workspace>("/projects/" + projectId)
      .then((row) => {
        if (live) set(row);
      })
      .catch((e) => {
        if (live) projectFail(describeError(e));
      });
    return () => {
      live = false;
    };
  }, [projectId, attempt]);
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

  const sessions = [
    { id: sessionId, title: "当前对话", files: [...(files ?? [])].reverse() },
    ...(workspace?.sessions ?? [])
      .filter((s) => s.id !== sessionId)
      .map((s) => ({ ...s, files: workspace!.files.filter((f) => f.sessionId === s.id) })),
  ];
  const lists = sessions.map(({ id, title, files }) => ({
    id,
    title,
    items: fileIndex<SessionFile | Workspace["files"][number]>(files),
  }));
  const hasHistory = lists.some((g) => g.items.some((item) => item.old));
  const results = lists.map((g) => ({
    ...g,
    items: g.items.filter(({ file }) => file.name.toLowerCase().includes(needle)),
  }));
  const hidden =
    needle && view === "latest"
      ? results.reduce((count, g) => count + g.items.filter((i) => i.old).length, 0)
      : 0;
  const groups = results
    .map((g) => ({ ...g, items: g.items.filter((item) => view === "all" || !item.old) }))
    .filter((g) => g.items.length);
  const loading = (!files && !loadError) || (projectId && !workspace && !projectError);
  return (
    <aside
      aria-label="文件浏览器"
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          e.preventDefault();
          if (query) search("");
          else close();
        }
      }}
      className="work-files flex w-[clamp(16rem,22vw,20rem)] shrink-0 flex-col border-l border-line bg-panel text-sm max-lg:fixed max-lg:inset-0 max-lg:z-40 max-lg:w-full"
    >
      <div className="flex flex-col gap-2.5 px-3 pt-3 pb-2">
        <div className="flex items-center justify-between pl-1">
          <h2 className="text-[15px] font-semibold">{projectId ? "项目文件" : "对话文件"}</h2>
          <button ref={dismiss} className={icon} aria-label="关闭文件列表" onClick={close}>
            <X size={16} />
          </button>
        </div>
        <FilterField label="筛选文件" placeholder="按文件名搜索" query={query} search={search} />
        {hasHistory && (
          <ChoiceStrip
            className="panel-filter"
            label="文件版本"
            value={view}
            onSelect={select}
            items={[
              { id: "latest", label: "最新版" },
              { id: "all", label: "全部版本" },
            ]}
          />
        )}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-4">
        {error && (
          <p role="alert" className="p-2 text-danger wrap-anywhere">
            {error}
          </p>
        )}
        {loadError && (
          <p role="alert" className="p-2 text-danger wrap-anywhere">
            对话文件读取失败，{loadError}{" "}
            <button className="cursor-pointer underline" onClick={refresh}>
              重试
            </button>
          </p>
        )}
        {projectError && (
          <p role="alert" className="p-2 text-danger wrap-anywhere">
            项目文件读取失败，{projectError}{" "}
            <button
              className="cursor-pointer underline"
              onClick={() => {
                projectFail("");
                retry((v) => v + 1);
              }}
            >
              重试
            </button>
          </p>
        )}
        {loading && (
          <p role="status" className="p-2 text-muted">
            正在读取文件…
          </p>
        )}
        {!loading && !loadError && !projectError && !groups.length && !hidden && (
          <div role="status" className="py-8 text-center text-muted">
            {needle ? "没有匹配的文件" : "暂无文件"}
            {needle && (
              <button
                className="mx-auto mt-2 block cursor-pointer text-accent"
                onClick={() => search("")}
              >
                清空搜索
              </button>
            )}
          </div>
        )}
        {!!hidden && (
          <button
            className="my-1 w-full cursor-pointer rounded-lg p-2 text-[13px] text-accent hover:bg-hover"
            onClick={() => select("all")}
          >
            查看匹配的 {hidden} 个历史版本
          </button>
        )}
        {groups.map(({ id, title, items }) => {
          const open = !!needle || !collapsed.includes(id);
          return (
            <section key={id} className="mb-2">
              <button
                aria-expanded={open}
                disabled={!!needle}
                onClick={() =>
                  toggle(open ? [...collapsed, id] : collapsed.filter((k) => k !== id))
                }
                className="flex h-9 w-full cursor-pointer items-center gap-1 rounded-lg px-1.5 text-xs font-medium text-muted enabled:hover:bg-hover disabled:cursor-default"
              >
                <ChevronRight size={14} className={open ? "rotate-90" : undefined} />
                {open ? (
                  <FolderOpen size={16} className="treeFolder" />
                ) : (
                  <Folder size={16} className="treeFolder" />
                )}
                <span className="truncate">{title || "新对话"}</span>
                <span className="ml-auto pr-1 tabular-nums">{items.length}</span>
              </button>
              {open &&
                items.map(({ file: f, old, version, duplicate }) => {
                  const url = sessionFileUrl(id, f.id);
                  const kind = "kind" in f ? f.kind : (sessionFileKind(f.name) ?? "text");
                  const detail = [
                    roomFile(kind, f.name).label,
                    version && "第 " + version + " 版",
                    old ? "旧版" : version ? "最新" : undefined,
                    duplicate && !version ? f.id.slice(0, 5) : undefined,
                    !version && "size" in f && Math.ceil(f.size / 1024) + " KB",
                  ]
                    .filter(Boolean)
                    .join(" · ");
                  const label =
                    f.name +
                    (version ? " 第 " + version + " 版" : duplicate ? " " + f.id.slice(0, 5) : "");
                  return (
                    <div
                      key={url}
                      className={
                        "flex items-center rounded-xl pl-1.5 pr-0.5 " +
                        (selected === url ? "bg-accent-soft" : "hover:bg-hover")
                      }
                    >
                      <button
                        title={
                          f.name +
                          " · " +
                          detail +
                          (version && "size" in f ? " · " + Math.ceil(f.size / 1024) + " KB" : "")
                        }
                        aria-current={selected === url || undefined}
                        className="treeFile flex min-h-9 min-w-0 flex-1 cursor-pointer items-center gap-2 py-1 pr-1.5 text-left"
                        onClick={() => {
                          onPreview({ name: f.name, url });
                          if (matchMedia("(max-width:1023px)").matches) close();
                        }}
                      >
                        <FileMark kind={kind} title={f.name} />
                        <span className="min-w-0">
                          <span className="block truncate text-[13px] font-medium">{f.name}</span>
                          <span
                            className={
                              version || duplicate
                                ? "block truncate text-xs tabular-nums text-muted"
                                : "sr-only"
                            }
                          >
                            {detail}
                          </span>
                        </span>
                      </button>
                      <button
                        className={icon}
                        title={id === sessionId ? "引用到输入框" : "复制并引用到当前对话"}
                        aria-label={"引用 " + label}
                        disabled={busy}
                        onClick={() => {
                          if ("kind" in f && id === sessionId) useFile(f);
                          else void copy(id, f.id, f.name);
                        }}
                      >
                        <FilePlus2 size={15} />
                      </button>
                      <a
                        className={icon}
                        href={url}
                        download={f.name}
                        aria-label={"下载 " + label}
                        title="下载"
                      >
                        <Download size={15} />
                      </a>
                    </div>
                  );
                })}
            </section>
          );
        })}
      </div>
    </aside>
  );
}

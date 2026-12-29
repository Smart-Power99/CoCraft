import { FileMark } from "../rooms/RoomFile.tsx";
import { fileIndex } from "./fileSeries.ts";
import { Dialog } from "@base-ui/react/dialog";
import { Popover } from "@base-ui/react/popover";
import type { Preview } from "./preview.ts";
import { FolderOpen, Plus, Ellipsis, Pencil, X } from "lucide-react";
import { useState, useRef } from "react";
import { sessionFileKind, type SessionFile } from "@cocraft/protocol";
import { api, describeError, sessionFileUrl } from "../api.ts";
import { generateClientId } from "../lib/id.ts";

import { primaryButton, ghostButton } from "./ModelSettings.tsx";

export function SessionDocuments({
  sessionId,
  files,
  loadError,
  refresh,
  onSaved,
  onBrowse,
  browsing,
  toggleBrowser,
  onPreview,
  onFiles,
  onEditImage,
}: {
  sessionId: string;
  files?: SessionFile[];
  loadError?: string;
  refresh: () => void;
  onBrowse: () => void;
  browsing: boolean;
  toggleBrowser: () => void;
  onPreview: (item: Preview) => void;
  onEditImage?: (file: SessionFile) => void;
  onFiles: (files: File[]) => void;
  onSaved: (file: SessionFile) => void;
}) {
  const picker = useRef<HTMLInputElement>(null);
  const [expanded, expand] = useState("");
  const [shown, show] = useState(false);
  const [edit, setEdit] = useState<{ name: string; text: string }>();
  const [busy, lock] = useState(false);
  const [error, fail] = useState("");
  async function open(file: SessionFile) {
    lock(true);
    fail("");
    try {
      const response = await fetch(sessionFileUrl(sessionId, file.id));
      if (!response.ok) throw new Error("无法读取原文件。");
      setEdit({ name: "修订-" + file.name, text: await response.text() });
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  async function save() {
    if (!edit) return;
    lock(true);
    fail("");
    try {
      const kind = sessionFileKind(edit.name.trim());
      if (kind !== "text" && kind !== "html") throw new Error("请使用文本或 HTML 扩展名。");
      const item = await api.uploadFile(
        sessionId,
        generateClientId(),
        new window.File([edit.text], edit.name),
        true,
        true,
      );
      onSaved(item);
      setEdit(undefined);
    } catch (e) {
      fail(describeError(e));
    } finally {
      lock(false);
    }
  }
  const items = shown ? fileIndex(files ?? []).filter((item) => !item.old) : [];
  return (
    <>
      <input
        hidden
        type="file"
        multiple
        ref={picker}
        onChange={(e) => {
          onFiles(Array.from(e.target.files ?? []));
          e.target.value = "";
        }}
      />
      <div className="desk-file-actions">
        <button
          aria-label="文件列表"
          title="文件列表"
          aria-expanded={browsing}
          onClick={toggleBrowser}
          className="desk-files"
        >
          <FolderOpen size={17} />
          <span>文件</span>
        </button>
        <Popover.Root open={shown} onOpenChange={show}>
          <Popover.Trigger
            aria-label="对话文件"
            title={loadError ? "对话文件读取失败，点击重试" : "快速访问与添加文件"}
            aria-description={loadError}
            className="relative inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-hover data-[popup-open]:bg-hover"
          >
            <Ellipsis size={17} />
            {loadError && (
              <span
                className="absolute right-1 top-1 size-2 rounded-full bg-danger ring-2 ring-bg"
                aria-hidden="true"
              />
            )}
          </Popover.Trigger>
          <Popover.Portal>
            <Popover.Positioner align="end" sideOffset={8} className="z-40">
              <Popover.Popup className="work-files max-h-[75dvh] overflow-y-auto w-[min(90vw,310px)] rounded-2xl bg-panel px-3 py-2 text-sm text-fg shadow-lift ring-1 ring-line outline-none">
                {loadError && (
                  <p className="p-2 text-danger wrap-anywhere" role="alert">
                    文件读取失败，{loadError}{" "}
                    <button className="cursor-pointer underline" onClick={refresh}>
                      重试
                    </button>
                  </p>
                )}
                {!files && !loadError && (
                  <p className="p-2 text-muted" role="status">
                    正在读取文件…
                  </p>
                )}
                {[true, false].map((output) => {
                  const label = output ? "输出内容" : "来源";
                  const matching = items
                    .filter(({ file: f }) => !!(f.runId || f.authored) === output)
                    .reverse();
                  const group = expanded === label ? matching : matching.slice(0, 3);
                  function create() {
                    show(false);
                    if (output) setEdit({ name: "未命名.md", text: "" });
                    else picker.current?.click();
                  }
                  return (
                    <section
                      key={label}
                      className="py-1 first:border-b first:border-line first:pb-2"
                    >
                      <div className="flex items-center justify-between pl-2 text-xs text-muted">
                        {label}
                        <button
                          className="grid size-8 cursor-pointer place-items-center rounded-lg hover:bg-hover"
                          aria-label={"添加" + label}
                          onClick={create}
                        >
                          <Plus size={16} />
                        </button>
                      </div>
                      {!group.length && (
                        <button
                          className="cursor-pointer rounded-lg px-2 py-1 text-muted hover:bg-hover"
                          onClick={create}
                        >
                          {output ? "创建输出内容" : "添加附件"}
                        </button>
                      )}
                      {group.map(({ file, version, duplicate }) => (
                        <div key={file.id} className="flex items-center rounded-lg hover:bg-hover">
                          <button
                            className="flex h-10 min-w-0 flex-1 cursor-pointer items-center gap-2 px-2 text-[13px]"
                            title={file.name}
                            onClick={() => {
                              show(false);
                              onPreview({
                                name: file.name,
                                url: sessionFileUrl(sessionId, file.id),
                              });
                            }}
                          >
                            <FileMark kind={file.kind} title={file.name} />
                            <span className="truncate">{file.name}</span>
                            {(version || duplicate) && (
                              <span className="ml-auto shrink-0 text-xs text-muted">
                                {version ? "第 " + version + " 版" : file.id.slice(0, 5)}
                              </span>
                            )}
                          </button>
                          {onEditImage && ["png", "jpg", "webp"].includes(file.kind) && (
                            <button
                              className="grid size-8 cursor-pointer place-items-center text-muted hover:text-fg"
                              aria-label={"编辑图片 " + file.name}
                              title="编辑图片"
                              onClick={() => {
                                show(false);
                                onEditImage(file);
                              }}
                            >
                              <Pencil size={14} />
                            </button>
                          )}
                          {["text", "html"].includes(file.kind) && (
                            <button
                              className="grid size-8 cursor-pointer place-items-center text-muted"
                              aria-label={"编辑 " + file.name}
                              disabled={busy}
                              onClick={() => void open(file).then(() => show(false))}
                            >
                              <Pencil size={14} />
                            </button>
                          )}
                        </div>
                      ))}
                      {matching.length > 3 && (
                        <button
                          className="px-2 py-1 text-xs text-muted cursor-pointer"
                          onClick={() => expand(expanded === label ? "" : label)}
                        >
                          {expanded === label ? "收起" : "展开更多"}
                        </button>
                      )}
                    </section>
                  );
                })}
                <button
                  className="flex w-full cursor-pointer items-center gap-2 rounded-lg p-2 text-muted hover:bg-hover"
                  onClick={() => {
                    show(false);
                    onBrowse();
                  }}
                >
                  <FolderOpen size={15} />
                  查看全部{items.some((item) => item.version) ? "与历史版本" : ""}
                </button>
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </div>
      <Dialog.Root
        open={!!edit || !!error}
        onOpenChange={(v) => {
          if (!v) {
            setEdit(undefined);
            fail("");
          }
        }}
      >
        <Dialog.Portal>
          <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
          <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[min(92vw,42rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-panel p-4 text-fg shadow-lift sm:p-6">
            <div className="flex items-center justify-between">
              <Dialog.Title className="font-semibold">
                {edit
                  ? edit.name.startsWith("修订-")
                    ? "编辑文本副本"
                    : "创建输出内容"
                  : "对话文件"}
              </Dialog.Title>
              <Dialog.Close aria-label="关闭文件" className="cursor-pointer">
                <X className="size-5" />
              </Dialog.Close>
            </div>
            {error && (
              <p role="alert" className="text-sm text-danger">
                {error}
              </p>
            )}
            {edit ? (
              <>
                <input
                  className="rounded-xl border border-line px-3 py-2"
                  aria-label="副本文件名"
                  value={edit.name}
                  disabled={busy}
                  onChange={(e) => setEdit({ ...edit, name: e.target.value })}
                />
                <textarea
                  aria-label="文件正文"
                  className="h-[48dvh] min-h-24 rounded-xl border border-line bg-sidebar p-3 font-mono text-sm"
                  disabled={busy}
                  value={edit.text}
                  onChange={(e) => setEdit({ ...edit, text: e.target.value })}
                />
                <div className="flex justify-end gap-2">
                  <button
                    type="button"
                    className={ghostButton}
                    disabled={busy}
                    onClick={() => {
                      fail("");
                      setEdit(undefined);
                    }}
                  >
                    取消
                  </button>
                  <button
                    type="button"
                    className={primaryButton}
                    disabled={busy || !edit.name.trim() || !edit.text}
                    onClick={() => void save()}
                  >
                    保存副本
                  </button>
                </div>
              </>
            ) : null}
          </Dialog.Popup>
        </Dialog.Portal>
      </Dialog.Root>
    </>
  );
}

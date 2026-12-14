import { Dialog } from "@base-ui/react/dialog";
import { FolderOpen, Download, Pencil, X } from "lucide-react";
import { useState } from "react";
import { sessionFileKind, type SessionFile } from "@cocraft/protocol";
import { api, describeError, sessionFileUrl } from "../api.ts";
import { generateClientId } from "../lib/id.ts";
import { MessageAttachments } from "./MessageAttachments.tsx";
import { primaryButton, ghostButton } from "./ModelSettings.tsx";

export function SessionDocuments({
  sessionId,
  files,
  onSaved,
}: {
  sessionId: string;
  files: SessionFile[];
  onSaved: (file: SessionFile) => void;
}) {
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
        new File([edit.text], edit.name),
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
  return (
    <Dialog.Root>
      <Dialog.Trigger
        aria-label="对话文件"
        className="inline-flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full hover:bg-hover"
      >
        <FolderOpen className="size-[18px]" />
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/25 backdrop-blur-sm" />
        <Dialog.Popup className="fixed top-1/2 left-1/2 z-50 flex max-h-[90dvh] w-[min(92vw,42rem)] -translate-x-1/2 -translate-y-1/2 flex-col gap-4 rounded-2xl bg-panel p-4 text-fg shadow-lift sm:p-6">
          <div className="flex items-center justify-between">
            <Dialog.Title className="font-semibold">
              {edit ? "编辑文本副本" : "对话文件 · " + files.length}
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
          ) : (
            <>
              <p className="text-sm text-muted">
                文本与 HTML 可直接编辑。修改 Word、Excel 或 PDF 时，在对话中指定文件名和修改要求。
              </p>
              <ul className="min-h-0 divide-y divide-line overflow-y-auto">
                {files
                  .slice()
                  .reverse()
                  .map((file) => (
                    <li key={file.id} className="flex items-center gap-2 py-3">
                      <div className="min-w-0 flex-1">
                        <MessageAttachments
                          sessionId={sessionId}
                          files={[{ name: file.name, fileId: file.id }]}
                        />
                      </div>
                      {["text", "html"].includes(file.kind) && (
                        <button
                          type="button"
                          className="flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-lg hover:bg-hover"
                          aria-label={"编辑 " + file.name}
                          disabled={busy}
                          onClick={() => void open(file)}
                        >
                          <Pencil className="size-4" />
                        </button>
                      )}
                      <a
                        className="flex size-10 shrink-0 items-center justify-center rounded-lg hover:bg-hover"
                        aria-label={"下载 " + file.name}
                        href={sessionFileUrl(sessionId, file.id)}
                        download={file.name}
                      >
                        <Download className="size-4" />
                      </a>
                    </li>
                  ))}
              </ul>
            </>
          )}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

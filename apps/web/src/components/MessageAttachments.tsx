import { Dialog } from "@base-ui/react/dialog";
import { isSessionImage, sessionFileKind, type SessionFilePreview } from "@cocraft/protocol";
import { FileMark, roomFile } from "../rooms/RoomFile.tsx";
import { Pin, ChevronLeft, ChevronRight, Download, Image, X } from "lucide-react";
import { OpenPreview } from "./preview.ts";
import { useContext, useEffect, useRef, useState } from "react";
import { api, describeError, sessionFileUrl } from "../api.ts";
import type { Attachment } from "../conversation.ts";
import { cx, downloadText, IconButton } from "../ui.tsx";

export function MessageAttachments({
  files,
  sessionId,
  shareFile,
  alignEnd = false,
}: {
  files: Attachment[];
  sessionId?: string;
  shareFile?: (session: string, file: string) => void;
  alignEnd?: boolean;
}) {
  return (
    <ul
      className={cx(
        "flex max-w-full min-w-0 flex-wrap items-start gap-2",
        alignEnd && "justify-end",
      )}
    >
      {files.map((file, index) => (
        <li
          key={`${"fileId" in file ? file.fileId : file.name}-${index}`}
          className={cx(
            "flex min-w-0 max-w-[min(100%,21rem)] items-center gap-1",
            !isImageAttachment(file, sessionId) &&
              "work-files w-64 rounded-xl border border-line bg-panel p-1 transition-colors hover:border-muted",
          )}
        >
          <AttachmentTile file={file} sessionId={sessionId} />
          {shareFile && sessionId && "fileId" in file && (
            <IconButton
              size="sm"
              label={"添加到画布 · " + file.name}
              onClick={() => shareFile(sessionId, file.fileId)}
            >
              <Pin size={15} />
            </IconButton>
          )}
        </li>
      ))}
    </ul>
  );
}

function isImageAttachment(file: Attachment, sessionId?: string) {
  const kind = sessionFileKind(file.name);
  return !!sessionId && "fileId" in file && !!kind && isSessionImage(kind);
}

const tile =
  "inline-flex flex-1 min-h-11 min-w-0 max-w-full items-center gap-2.5 rounded-lg py-1 pl-1 pr-2 text-left text-sm text-fg transition-colors enabled:cursor-pointer enabled:hover:bg-hover";
const action =
  "inline-flex min-h-9 cursor-pointer shrink-0 items-center gap-1.5 rounded-lg px-2.5 text-sm text-muted hover:bg-hover";

function AttachmentTile({ file, sessionId }: { file: Attachment; sessionId?: string }) {
  const open = useContext(OpenPreview);
  const fileId = "fileId" in file ? file.fileId : undefined;
  const url = fileId && sessionId ? sessionFileUrl(sessionId, fileId) : undefined;
  const kind = sessionFileKind(file.name);
  const image = kind && isSessionImage(kind) && url;
  const [thumbnailError, setThumbnailError] = useState(false);
  const close = useRef<HTMLButtonElement>(null);
  const label = image ? "预览图片" : `预览 ${file.name}`;

  const format = kind ?? "text";
  const description = (
    <>
      <FileMark kind={format} title={file.name} />
      <span className="min-w-0">
        <span className="block truncate font-medium">{file.name}</span>
        <span className="block text-xs text-muted">
          {kind ? roomFile(format, file.name).label : "文件"}
        </span>
      </span>
    </>
  );

  if (fileId && !url) {
    return <span className={tile}>{description}</span>;
  }

  return (
    <Dialog.Root
      open={open ? false : undefined}
      onOpenChange={(visible) => {
        if (visible && open)
          open({ name: file.name, url, text: "content" in file ? file.content : undefined });
      }}
    >
      <Dialog.Trigger
        type="button"
        aria-label={label}
        title={image ? undefined : file.name}
        className={
          image
            ? "grid size-[76px] cursor-zoom-in place-items-center overflow-hidden rounded-xl border border-line bg-chip text-muted hover:border-muted sm:size-24"
            : tile
        }
      >
        {image ? (
          thumbnailError ? (
            <Image className="size-5" aria-hidden="true" />
          ) : (
            <img
              src={image + "/image?thumbnail=true"}
              alt=""
              loading="lazy"
              decoding="async"
              className="size-full object-cover"
              onError={() => setThumbnailError(true)}
            />
          )
        ) : (
          description
        )}
      </Dialog.Trigger>
      <Dialog.Portal>
        <Dialog.Backdrop className="fixed inset-0 z-40 bg-black/35" />
        <Dialog.Popup
          initialFocus={close}
          className="fixed top-1/2 left-1/2 z-50 flex max-h-[calc(100dvh-2rem)] w-[min(46rem,calc(100vw-2rem))] -translate-x-1/2 -translate-y-1/2 flex-col overflow-hidden rounded-2xl border border-line bg-panel shadow-lift outline-none"
        >
          <div className="flex min-w-0 shrink-0 items-center gap-2 border-b border-line px-3 py-2 sm:px-4">
            <Dialog.Title
              className="min-w-0 flex-1 truncate text-sm font-medium text-fg"
              title={image ? undefined : file.name}
            >
              {image ? "图片预览" : file.name}
            </Dialog.Title>
            {url ? (
              <a className={action} href={url} download={file.name}>
                <Download className="size-4" aria-hidden="true" />
                下载
              </a>
            ) : "content" in file ? (
              <button
                type="button"
                className={action}
                onClick={() => downloadText(file.name, file.content, "text/plain")}
              >
                <Download className="size-4" aria-hidden="true" />
                下载
              </button>
            ) : null}
            <Dialog.Close
              ref={close}
              aria-label="关闭预览"
              className="grid size-9 shrink-0 cursor-pointer place-items-center rounded-lg text-muted hover:bg-hover"
            >
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>
          {image ? (
            <ImageContent url={image + "/image"} />
          ) : "content" in file ? (
            <div className="min-h-24 min-w-0 overflow-auto p-3 sm:p-5">
              <PreviewText text={file.content} />
            </div>
          ) : url ? (
            <DocumentContent url={url} />
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

export function ImageContent({ url }: { url: string }) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <p role="alert" className="p-5 text-sm text-muted">
      图片暂时无法预览。
    </p>
  ) : (
    <div className="grid min-h-32 min-w-0 place-items-center overflow-auto bg-bg p-3 sm:p-4">
      <img
        src={url}
        alt="附件图片"
        className="max-h-[calc(100dvh-7rem)] max-w-full object-contain"
        onError={() => setFailed(true)}
      />
    </div>
  );
}

function PreviewText({ text }: { text: string }) {
  return (
    <pre className="m-0 break-words whitespace-pre-wrap font-mono text-[13px] leading-6 text-fg">
      {text || "这个页面没有可显示的文字。"}
    </pre>
  );
}

export function DocumentContent({ url, digest }: { url: string; digest?: string }) {
  const [page, setPage] = useState(1);
  const [data, setData] = useState<SessionFilePreview>();
  const [failure, setFailure] = useState<{ page: number; message: string }>();
  useEffect(() => {
    const controller = new AbortController();
    api
      .filePreview(url, page, controller.signal, digest)
      .then((result) => {
        if (!controller.signal.aborted) setData(result);
      })
      .catch((error: unknown) => {
        if (!controller.signal.aborted) setFailure({ page, message: describeError(error) });
      });
    return () => controller.abort();
  }, [page, url, digest]);

  const preview = data?.page === page ? data : undefined;
  const error = !preview && failure?.page === page ? failure.message : undefined;
  const pages = data?.pages ?? 1;

  return (
    <>
      <div className="min-h-24 min-w-0 overflow-auto p-3 sm:p-5" aria-busy={!preview && !error}>
        {error ? (
          <p role="alert" className="text-sm text-muted">
            {error}
          </p>
        ) : !preview ? (
          <p role="status" className="text-sm text-muted">
            正在读取预览…
          </p>
        ) : preview.kind === "page" ? (
          <img
            src={preview.src}
            alt={`PDF 第 ${page} 页`}
            className="mx-auto max-w-full bg-white"
          />
        ) : preview.kind === "sheet" ? (
          <div className="min-w-0">
            <p className="mb-2 text-sm font-medium">{preview.title}</p>
            {preview.rows.length ? (
              <table
                aria-label={preview.title}
                className="border-collapse text-left text-xs text-fg"
              >
                <tbody>
                  {preview.rows.map((row, i) => (
                    <tr key={i} className="even:bg-bg">
                      {row.map((cell, j) => (
                        <td
                          key={j}
                          className="min-w-16 max-w-52 border border-line px-2 py-1.5 break-words whitespace-pre-wrap"
                        >
                          {cell}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </table>
            ) : (
              <p className="text-sm text-muted">这张工作表为空。</p>
            )}
          </div>
        ) : (
          <PreviewText text={preview.text} />
        )}
        {preview && "truncated" in preview && preview.truncated && (
          <p className="mt-4 text-xs text-muted">预览只展示部分内容。</p>
        )}
      </div>
      {pages > 1 && (
        <div className="flex shrink-0 items-center justify-center gap-2 border-t border-line px-3 py-1.5">
          <IconButton
            size="sm"
            label="上一页"
            disabled={page <= 1}
            onClick={() => {
              setFailure(undefined);
              setPage(page - 1);
            }}
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </IconButton>
          <span className="min-w-12 text-center text-xs text-muted tabular-nums">
            {page} / {pages}
          </span>
          <IconButton
            size="sm"
            label="下一页"
            disabled={page >= pages}
            onClick={() => {
              setFailure(undefined);
              setPage(page + 1);
            }}
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </IconButton>
        </div>
      )}
    </>
  );
}

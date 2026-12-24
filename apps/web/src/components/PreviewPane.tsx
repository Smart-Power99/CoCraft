import { OfficeEditor } from "./OfficeEditor.tsx";
import LinkedPreview from "./LinkedPreview.tsx";
import { OfficePreview } from "./OfficePreview.tsx";
import { Popover } from "@base-ui/react/popover";
import {
  isSessionImage,
  sessionFileKind,
  type SessionFile,
  type FileSource,
} from "@cocraft/protocol";
import {
  Download,
  Ellipsis,
  ChevronDown,
  Check,
  Columns2,
  MessagesSquare,
  CornerUpLeft,
  Pencil,
  History,
  Images,
  X,
  Maximize2,
  Minimize2,
  Monitor,
  Smartphone,
  CodeXml,
  Eye,
  RotateCw,
  File,
} from "lucide-react";
import { useEffect, useState, useRef, type PointerEvent } from "react";
import { api, describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import { downloadText } from "../ui.tsx";
import { DocumentContent, ImageContent } from "./MessageAttachments.tsx";
import type { Preview } from "./preview.ts";

// Adapted from LeiBox elastic-panel-resize. Keep the actual iframe mounted while dragging.
function ResizeHandle({ size, setSize }: { size: number; setSize: (size: number) => void }) {
  const start = useRef<number | null>(null);
  function move(e: PointerEvent<HTMLDivElement>) {
    if (start.current === null) return;
    const panel = e.currentTarget.parentElement!;
    const bounds = panel.parentElement!.getBoundingClientRect();
    const raw = ((bounds.right - e.clientX) / bounds.width) * 100;
    const bounded = Math.max(32, Math.min(68, raw));
    const excess = ((raw - bounded) * bounds.width) / 100;
    const rubber = matchMedia("(prefers-reduced-motion: reduce)").matches
      ? 0
      : Math.sign(excess) * 15 * (1 - Math.exp(-Math.abs(excess) / 35));
    setSize(bounded + (rubber / bounds.width) * 100);
  }
  function end(e: PointerEvent<HTMLDivElement>) {
    if (start.current === null) return;
    const cancel = e.type === "pointercancel";
    setSize(cancel ? start.current : Math.max(32, Math.min(68, size)));
    start.current = null;
    e.currentTarget.parentElement!.removeAttribute("data-dragging");
  }
  return (
    <div
      role="separator"
      tabIndex={0}
      aria-label="调整预览宽度"
      aria-orientation="vertical"
      aria-valuemin={32}
      aria-valuemax={68}
      aria-valuenow={Math.round(Math.max(32, Math.min(68, size)))}
      className="studio-handle"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        start.current = size;
        e.currentTarget.setPointerCapture(e.pointerId);
        e.currentTarget.parentElement!.setAttribute("data-dragging", "");
      }}
      onPointerMove={move}
      onPointerUp={end}
      onPointerCancel={end}
      onLostPointerCapture={end}
      onDoubleClick={() => setSize(50)}
      onKeyDown={(e) => {
        if (["ArrowRight", "ArrowLeft", "Home", "End"].includes(e.key)) {
          e.preventDefault();
          setSize(
            e.key === "Home"
              ? 32
              : e.key === "End"
                ? 68
                : Math.max(32, Math.min(68, size + (e.key === "ArrowLeft" ? 2 : -2))),
          );
        }
      }}
    />
  );
}

type Versions = {
  assetCount?: number;
  sessionId: string;
  files: SessionFile[];
  selected: SessionFile;
  busy: boolean;
  open: (file: SessionFile) => void;
  refresh: () => void;
  revise: () => void;
  fork?: (images: FileSource["images"]) => Promise<void>;
  original?: () => void;
};
function VersionTitle({ versions: v, name }: { versions: Versions; name: string }) {
  const [open, show] = useState(false);
  const selected = v.files.findIndex((f) => f.id === v.selected.id);
  return (
    <Popover.Root open={open} onOpenChange={show}>
      <Popover.Trigger title={name} aria-label="版本历史" className="studio-file">
        <File size={16} />
        <span className="truncate">{name}</span>
        {selected !== v.files.length - 1 && (
          <span className="shrink-0 text-xs text-muted">第 {selected + 1} 版</span>
        )}
        <ChevronDown size={14} />
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Positioner className="z-[60]" align="start" sideOffset={6} collisionPadding={10}>
          <Popover.Popup className="preview-menu">
            <Popover.Title>版本历史</Popover.Title>
            {v.files
              .map((f, i) => (
                <button
                  key={f.id}
                  aria-pressed={f.id === v.selected.id}
                  onClick={() => {
                    show(false);
                    v.open(f);
                  }}
                >
                  <History size={15} />第 {i + 1} 版
                  <span className="text-xs text-muted">
                    {f.id === v.files.at(-1)?.id
                      ? "最新"
                      : f.restoredFrom
                        ? "恢复自第 " +
                          (v.files.findIndex((x) => x.id === f.restoredFrom) + 1) +
                          " 版"
                        : ""}
                  </span>
                  {f.id === v.selected.id && <Check className="ml-auto text-accent" size={15} />}
                </button>
              ))
              .reverse()}
          </Popover.Popup>
        </Popover.Positioner>
      </Popover.Portal>
    </Popover.Root>
  );
}

function VersionActions({
  versions: v,
  pictures,
  startCompare,
}: {
  versions: Versions;
  pictures?: FileSource["images"];
  startCompare: () => void;
}) {
  const [saving, save] = useState(false);
  const [error, fail] = useState("");
  const head = v.files.at(-1)!;
  const latest = head.id === v.selected.id;
  const controller = useRef<AbortController | null>(null);
  useEffect(() => () => controller.current?.abort(), []);
  async function restore() {
    save(true);
    fail("");
    const abort = (controller.current = new AbortController());
    try {
      const file = await request<SessionFile>(
        sessionFileUrl(v.sessionId, v.selected.id) + "/restore",
        { ...sendJson("POST", { headId: head.id }), signal: abort.signal },
      );
      if (!abort.signal.aborted) {
        v.refresh();
        v.open(file);
      }
    } catch (e) {
      if (!abort.signal.aborted) {
        fail(describeError(e));
        v.refresh();
      }
    } finally {
      if (!abort.signal.aborted) save(false);
    }
  }
  return (
    <>
      <button disabled={saving || v.busy} onClick={latest ? v.revise : restore}>
        {latest ? <Pencil size={16} /> : <History size={16} />}
        {latest ? "继续修改" : saving ? "正在恢复…" : "恢复为新版"}
      </button>
      {v.fork && (
        <button
          disabled={saving || v.busy}
          onClick={async () => {
            if (!pictures) {
              fail("请先在预览中确认配图已关联。");
              return;
            }
            save(true);
            fail("");
            try {
              await v.fork?.(pictures);
            } catch (e) {
              fail(describeError(e));
            } finally {
              save(false);
            }
          }}
        >
          <MessagesSquare size={16} />
          在新对话中继续
        </button>
      )}
      {v.original && (
        <button onClick={v.original}>
          <CornerUpLeft size={16} />
          查看来源 · 第 {v.files[0]?.source?.version} 版
        </button>
      )}
      {v.files.length > 1 && (
        <button disabled={saving} onClick={startCompare}>
          <Columns2 size={16} />
          {latest ? "对比上一版" : "对比最新版"}
        </button>
      )}
      {error && (
        <p role="alert" className="p-2 text-xs text-danger">
          {error}
        </p>
      )}
    </>
  );
}

function RenderedVersion({ file, url }: { file: SessionFile; url: string }) {
  const [text, set] = useState<string>();
  const [error, fail] = useState("");
  useEffect(() => {
    const abort = new AbortController();
    fetch(url, { signal: abort.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("无法读取这个版本。");
        const value = await response.text();
        if (!abort.signal.aborted) set(value);
      })
      .catch((e) => {
        if (!abort.signal.aborted) fail(describeError(e));
      });
    return () => abort.abort();
  }, [url]);
  if (error)
    return (
      <p role="alert" className="p-3 text-sm text-danger">
        {error}
      </p>
    );
  if (text === undefined)
    return <div className="preview-loading" role="status" aria-label="载入版本" />;
  return (
    <LinkedPreview
      name={file.name}
      url={url}
      text={text}
      markdown={file.kind !== "html"}
      revision={0}
      phone={false}
    />
  );
}
// Highlight the changed span of preview text, without splitting Unicode code points.
function changedSpan(before: string, after: string) {
  const a = Array.from(before),
    b = Array.from(after);
  const limit = Math.min(a.length, b.length);
  let start = 0,
    end = 0;
  while (start < limit && a[start] === b[start]) start++;
  while (end < limit - start && a.at(-1 - end) === b.at(-1 - end)) end++;
  return [a, b].map((chars) => ({
    prefix: chars.slice(0, start).join(""),
    change: chars.slice(start, chars.length - end).join(""),
    suffix: chars.slice(chars.length - end).join(""),
  }));
}
function Comparison({ versions: v }: { versions: Versions }) {
  const head = v.files.at(-1)!;
  const earlier = head.id === v.selected.id ? v.files.at(-2)! : v.selected;
  const [pair, setPair] = useState<{ spans: ReturnType<typeof changedSpan>; partial: boolean }>();
  const [error, fail] = useState("");
  const rendered = head.kind === "html" || /\.(md|markdown)$/i.test(head.name);
  const textual = !rendered && ["text", "docx"].includes(head.kind);
  useEffect(() => {
    if (!textual) return;
    const controller = new AbortController();
    Promise.all(
      [earlier, head].map((f) =>
        api.filePreview(sessionFileUrl(v.sessionId, f.id), 1, controller.signal),
      ),
    )
      .then(([a, b]) => {
        if (controller.signal.aborted) return;
        if (a?.kind !== "text" || b?.kind !== "text") throw new Error("无法比较正文。");
        setPair({ spans: changedSpan(a.text, b.text), partial: a.truncated || b.truncated });
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [earlier.id, head.id, textual, v.sessionId]);
  if (error)
    return (
      <p role="alert" className="p-4 text-sm text-danger">
        {error}
      </p>
    );
  if (textual && !pair)
    return (
      <p role="status" className="p-4 text-sm text-muted">
        正在对比…
      </p>
    );
  return (
    <div className="grid min-h-0 flex-1 grid-rows-2 divide-y divide-line @min-[640px]:grid-cols-2 @min-[640px]:grid-rows-1 @min-[640px]:divide-x @min-[640px]:divide-y-0">
      {[earlier, head].map((f, i) => (
        <section key={f.id} className="flex min-h-0 min-w-0 flex-col overflow-auto">
          <h3 className="flex shrink-0 items-center gap-2 border-b border-line bg-bg px-4 py-2 text-xs text-muted">
            <strong className="shrink-0 text-fg">第 {v.files.indexOf(f) + 1} 版</strong>
            {earlier.name !== head.name && (
              <span className="truncate" title={f.name}>
                {f.name}
              </span>
            )}
          </h3>
          {rendered ? (
            <RenderedVersion file={f} url={sessionFileUrl(v.sessionId, f.id)} />
          ) : f.kind === "xlsx" ? (
            <OfficePreview kind="xlsx" url={sessionFileUrl(v.sessionId, f.id)} />
          ) : pair ? (
            <div className="overflow-auto p-4 text-sm leading-6 whitespace-pre-wrap wrap-anywhere">
              {pair.spans[i]!.prefix}
              <mark className={i ? "bg-green-100 text-green-950" : "bg-orange-100 text-orange-950"}>
                {pair.spans[i]!.change}
              </mark>
              {pair.spans[i]!.suffix}
              {(pair.partial || pair.spans.every((s) => !s.change)) && (
                <p className="mt-3 text-xs text-muted">
                  {pair.partial ? "仅对比预览范围内的正文。" : "两版预览正文相同。"}
                </p>
              )}
            </div>
          ) : (
            <DocumentContent url={sessionFileUrl(v.sessionId, f.id)} />
          )}
        </section>
      ))}
    </div>
  );
}
export function PreviewPane({
  item,
  close,
  versions,
}: {
  item: Preview;
  close: () => void;
  versions?: Versions;
}) {
  const [menu, showMenu] = useState(false);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [officeActive, setOfficeActive] = useState(false);
  const [assets, showAssets] = useState(false);
  const [pictures, setPictures] = useState<FileSource["images"]>();
  const [assetCount, setAssetCount] = useState(0);
  const [compare, setCompare] = useState(false);
  const revision = versions?.assetCount ?? 0;
  const [wide, setWide] = useState(false);
  const [size, setSize] = useState(50);
  const [version, reload] = useState(0);
  const kind = sessionFileKind(item.name);
  const html = kind === "html" || item.name.endsWith(".svg");
  const markdown = /\.(md|markdown)$/i.test(item.name);
  const editable = html || item.text !== undefined || kind === "text";
  const [text, setText] = useState(item.text);
  const [error, fail] = useState("");
  const [large, setLarge] = useState(false);
  const [phone, setPhone] = useState(false);
  const [source, toggle] = useState(false);
  const [draft, edit] = useState<string>();
  useEffect(() => {
    if (!editable || !item.url) return;
    const controller = new AbortController();
    fetch(item.url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("文件读取失败");
        if (Number(response.headers.get("content-length")) > 50 * 1024 * 1024) {
          await response.body?.cancel();
          if (!controller.signal.aborted) setLarge(true);
          return;
        }
        const value = await response.text();
        if (!controller.signal.aborted) setText(value);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [item, editable]);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (
        !officeActive &&
        !e.defaultPrevented &&
        e.key === "Escape" &&
        !document.querySelector('[role="dialog"],[role="listbox"]')
      ) {
        if (compare) setCompare(false);
        else if (assets) showAssets(false);
        else close();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close, compare, assets, officeActive]);
  const ready = (html || markdown) && text !== undefined;
  const filename = item.name;
  const canExport =
    html &&
    draft === undefined &&
    text?.includes("<!--cocraft-project-v1:") &&
    text.endsWith("-->");
  async function exportProject() {
    if (!text) return;
    try {
      const encoded = text.slice(
        text.lastIndexOf("<!--cocraft-project-v1:") + "<!--cocraft-project-v1:".length,
        -3,
      );
      const data = JSON.parse(
        new TextDecoder().decode(Uint8Array.from(atob(encoded), (c) => c.charCodeAt(0))),
      );
      const Zip = (await import("jszip")).default;
      const zip = new Zip();
      if (typeof data.index !== "string" || !Array.isArray(data.files) || data.files.length > 32)
        throw Error();
      zip.file("index.html", data.index);
      for (const f of data.files) {
        if (
          typeof f.content !== "string" ||
          typeof f.path !== "string" ||
          !/^(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+(?:[.][a-zA-Z0-9_-]+)*[.](?:css|js|ts|json)$/.test(
            f.path,
          )
        )
          throw Error();
        zip.file(f.path, f.content);
      }
      zip.file("preview.html", text);
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await zip.generateAsync({ type: "blob" }));
      link.download = filename.replace(/\.html?$/i, "") + ".zip";
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch {
      fail("项目源码格式无效，无法导出。");
    }
  }
  return (
    <aside
      aria-label="内容预览"
      className="studio-pane"
      data-wide={wide}
      style={{ width: size + "%" }}
    >
      <ResizeHandle size={size} setSize={setSize} />
      <header className="studio-header" data-office={officeActive}>
        {versions && versions.files.length > 1 && draft === undefined ? (
          <VersionTitle versions={versions} name={filename} />
        ) : (
          <div className="studio-file" title={filename}>
            <File size={16} />
            <span className="truncate">{filename}</span>
            {draft !== undefined && <i title="本地修改，关闭前请下载" aria-label="未保存" />}
          </div>
        )}
        <div className="office-controls empty:hidden" ref={setSlot} />
        {compare ? (
          <button className="exit-compare" onClick={() => setCompare(false)}>
            退出对比
          </button>
        ) : (
          <>
            {item.url && draft === undefined ? (
              <a href={item.url} download={filename} aria-label="下载原件" title="下载原件">
                <Download size={16} />
              </a>
            ) : (
              <button
                title={draft === undefined ? "下载" : "下载修改版"}
                aria-label={draft === undefined ? "下载" : "下载修改版"}
                onClick={() => downloadText(filename, draft ?? text ?? "", "text/plain")}
              >
                <Download size={16} />
              </button>
            )}
            <button
              className="studio-max"
              aria-label={wide ? "退出全屏视图" : "全屏视图"}
              title={wide ? "退出全屏视图" : "全屏视图"}
              onClick={() => setWide(!wide)}
            >
              {wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
              {wide && <span>退出全屏视图</span>}
            </button>
          </>
        )}
        {!compare && (versions || ready) && (
          <Popover.Root open={menu} onOpenChange={showMenu}>
            <Popover.Trigger title="更多操作" aria-label="更多操作">
              <Ellipsis size={19} />
            </Popover.Trigger>
            <Popover.Portal>
              <Popover.Positioner
                align="end"
                sideOffset={6}
                collisionPadding={10}
                className="z-[60]"
              >
                <Popover.Popup aria-label="预览操作" className="preview-menu">
                  {canExport && (
                    <button
                      onClick={() => {
                        showMenu(false);
                        void exportProject();
                      }}
                    >
                      <Download size={16} />
                      下载项目源码
                    </button>
                  )}
                  {versions && draft === undefined && (
                    <VersionActions
                      versions={versions}
                      pictures={html || markdown ? pictures : []}
                      startCompare={() => {
                        showMenu(false);
                        showAssets(false);
                        setCompare(true);
                      }}
                    />
                  )}
                  {ready && !source && assetCount > 0 && (
                    <button
                      onClick={() => {
                        showMenu(false);
                        showAssets(!assets);
                      }}
                    >
                      <Images size={16} />
                      {assets ? "收起配图" : "查看配图"}
                      <span className="ml-auto text-xs text-muted">{assetCount}</span>
                    </button>
                  )}
                  {ready && html && !source && (
                    <>
                      <button
                        onClick={() => {
                          showMenu(false);
                          setPhone(!phone);
                        }}
                      >
                        {phone ? <Monitor size={16} /> : <Smartphone size={16} />}
                        {phone ? "自适应宽度" : "手机预览"}
                      </button>
                      <button
                        onClick={() => {
                          showMenu(false);
                          reload(version + 1);
                        }}
                      >
                        <RotateCw size={16} />
                        重新运行
                      </button>
                    </>
                  )}
                  {ready && (
                    <button
                      onClick={() => {
                        showMenu(false);
                        showAssets(false);
                        toggle(!source);
                      }}
                    >
                      {source ? <Eye size={16} /> : <CodeXml size={16} />}
                      {source ? "查看预览" : "查看源码"}
                    </button>
                  )}
                </Popover.Popup>
              </Popover.Positioner>
            </Popover.Portal>
          </Popover.Root>
        )}
        <button aria-label="关闭预览" title="关闭预览" onClick={close}>
          <X size={17} />
        </button>
      </header>

      {compare && versions && versions.files.length > 1 ? (
        <Comparison key={versions.files.at(-1)?.id} versions={versions} />
      ) : item.url && kind && isSessionImage(kind) ? (
        <ImageContent url={item.url + "/image"} />
      ) : item.url && (kind === "docx" || kind === "xlsx") ? (
        <OfficeEditor
          key={item.url}
          url={item.url}
          kind={kind}
          controls={slot}
          active={setOfficeActive}
          versions={versions}
        />
      ) : (!editable || large) && item.url ? (
        <DocumentContent url={item.url} />
      ) : error ? (
        <p role="alert" className="p-4">
          {error}
        </p>
      ) : text === undefined ? (
        <div role="status" className="preview-loading" aria-label="正在打开文件" />
      ) : (html || markdown) && !source ? (
        <LinkedPreview
          key={version}
          name={item.name}
          url={item.url}
          text={draft ?? text}
          markdown={markdown}
          revision={revision}
          shown={assets}
          show={showAssets}
          onPictures={setPictures}
          onCount={setAssetCount}
          phone={phone}
        />
      ) : (
        <textarea
          aria-label="编辑源码副本"
          spellCheck={false}
          className="studio-editor"
          value={draft ?? text}
          onChange={(e) => edit(e.target.value)}
        />
      )}
    </aside>
  );
}

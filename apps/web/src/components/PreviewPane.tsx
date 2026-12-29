import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { Artifact, compileArtifact } from "./Artifact.tsx";
import { OfficeEditor } from "./OfficeEditor.tsx";
import LinkedPreview from "./LinkedPreview.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";
import { Comparison, SourceDiff, versionOptions } from "./VersionCompare.tsx";
import { Popover } from "@base-ui/react/popover";
import {
  isSessionImage,
  sessionFileKind,
  type SessionFile,
  type FileSource,
} from "@cocraft/protocol";
import {
  Download,
  Pin,
  Ellipsis,
  Copy,
  Undo2,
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
import type { SourceDrafts } from "../lib/chat-drafts.ts";
import { useEffect, useState, useRef, useCallback, useSyncExternalStore } from "react";
import { describeError, request, sendJson, sessionFileUrl } from "../api.ts";
import { downloadText, copyText, toast } from "../ui.tsx";
import { DocumentContent, ImageContent } from "./MessageAttachments.tsx";
import { workOptions, previewKey, type Preview } from "./preview.ts";

import { ResizeHandle } from "./ResizeHandle.tsx";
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
function VersionActions({
  versions: v,
  pictures,
}: {
  versions: Versions;
  pictures?: FileSource["images"];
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
      {error && (
        <p role="alert" className="p-2 text-xs text-danger">
          {error}
        </p>
      )}
    </>
  );
}

type PaneProps = {
  item: Preview;
  works: Preview[];
  drafts: SourceDrafts;
  onShare?: (draft?: string) => void;
  open: (item: Preview) => void;
  close: () => void;
  versions?: Versions;
};
export function PreviewPane(props: PaneProps) {
  const [wide, setWide] = useState(false);
  const [size, setSize] = useState(62);
  return (
    <aside
      aria-label="内容预览"
      className="studio-pane"
      data-wide={wide}
      style={{ width: size + "%" }}
    >
      <ResizeHandle size={size} setSize={setSize} />
      <PreviewContent key={previewKey(props.item)} {...props} wide={wide} setWide={setWide} />
    </aside>
  );
}
function PreviewContent({
  item,
  works,
  drafts,
  onShare,
  open,
  close,
  versions,
  wide,
  setWide,
}: PaneProps & { wide: boolean; setWide: (value: boolean) => void }) {
  const [menu, showMenu] = useState(false);
  const [slot, setSlot] = useState<HTMLDivElement | null>(null);
  const [officeActive, setOfficeActive] = useState(false);
  const [assets, showAssets] = useState(false);
  const [pictures, setPictures] = useState<FileSource["images"]>();
  const [assetCount, setAssetCount] = useState(0);
  const [compare, setCompare] = useState(false);
  const revision = versions?.assetCount ?? 0;

  const [version, reload] = useState(0);
  const kind = sessionFileKind(item.name);
  const html = kind === "html" || item.name.endsWith(".svg");
  const markdown = /\.(md|markdown)$/i.test(item.name);
  const diagram = /\.(mermaid|mmd)$/i.test(item.name);
  const component = /\.(jsx|tsx|react)$/i.test(item.name);
  const artifact = diagram || component;
  const editable = artifact || html || item.text !== undefined || kind === "text";
  const [text, setText] = useState(item.text);
  const [error, fail] = useState("");
  const [large, setLarge] = useState(false);
  const [phone, setPhone] = useState(false);
  const [source, toggle] = useState(false);
  const cursor = useRef({ start: 0, end: 0, top: 0, left: 0 });
  const attachEditor = useCallback((editor: HTMLTextAreaElement | null) => {
    if (!editor) return;
    const { start, end, top, left } = cursor.current;
    editor.setSelectionRange(start, end);
    editor.scrollTo(left, top);
    return () => {
      cursor.current = {
        start: editor.selectionStart,
        end: editor.selectionEnd,
        top: editor.scrollTop,
        left: editor.scrollLeft,
      };
    };
  }, []);
  const key = previewKey(item);
  const draft = useSyncExternalStore(drafts.subscribe, () => drafts.get(key));
  const head = versions?.files.at(-1);
  const latestUrl = head && versions ? sessionFileUrl(versions.sessionId, head.id) : undefined;
  const choices = new Map(
    works.map((work) =>
      work.url && work.url === latestUrl ? [key, item] : [previewKey(work), work],
    ),
  );
  choices.set(key, item);
  const options = workOptions(choices, drafts);
  function edit(value: string | undefined) {
    drafts.set(key, value === text ? undefined : value);
  }
  const [exporting, setExporting] = useState(false);
  async function exportHtml() {
    if (text === undefined) return;
    setExporting(true);
    try {
      downloadText(
        item.name.replace(/\.[^.]+$/, "") + ".html",
        await compileArtifact(draft ?? text, diagram),
        "text/html",
      );
    } catch (e) {
      toast("error", "导出失败，" + String(e));
    } finally {
      setExporting(false);
    }
  }
  const changed = draft !== undefined;
  const hasHistory = versions && versions.files.length > 1;
  function runPreview() {
    showAssets(false);
    toggle(false);
    reload((v) => v + 1);
  }
  function compareNow() {
    showMenu(false);
    showAssets(false);
    setCompare(true);
  }
  function resetDraft() {
    if (window.confirm("放弃当前作品的本地修改？")) {
      edit(undefined);
      setCompare(false);
    }
  }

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
        !document.querySelector('dialog[open],[role="dialog"],[role="listbox"]')
      ) {
        if (compare) setCompare(false);
        else if (assets) showAssets(false);
        else close();
      }
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close, compare, assets, officeActive]);
  const ready = (artifact || html || markdown) && text !== undefined;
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
      toast("error", "项目源码格式无效，无法导出。");
    }
  }
  return (
    <>
      <header className="studio-header" data-office={officeActive}>
        {!compare && !officeActive && choices.size > 1 ? (
          <div className="compact-select min-w-0 mr-auto">
            <GenieSelect
              label="切换作品"
              options={options}
              value={key}
              onChange={(id) => {
                const next = choices.get(id);
                if (next) open(next);
              }}
            />
          </div>
        ) : (
          <div className="studio-file" title={filename}>
            <File size={16} />
            <span className="truncate">
              {compare && !changed
                ? "版本对比"
                : (options.find((option) => option.value === key)?.label ?? filename)}
            </span>
            {changed && <i title="本地修改" aria-label="未保存" />}
          </div>
        )}
        {!compare && !officeActive && (hasHistory || changed || ready || text !== undefined) && (
          <div className="viewer-tools studio-tools" data-history={hasHistory}>
            {ready && (
              <ChoiceStrip
                label="查看方式"
                className="artifact-tabs"
                value={source ? "source" : "preview"}
                items={[
                  {
                    id: "preview",
                    label: "预览",
                    icon: <Eye size={15} />,
                    title: "预览 (⌘/Ctrl + Enter)",
                  },
                  { id: "source", label: "编辑源码", icon: <CodeXml size={15} /> },
                ]}
                onSelect={(mode) => {
                  if (mode === "source") showAssets(false);
                  toggle(mode === "source");
                }}
              />
            )}
            {hasHistory && (
              <div className="compact-select min-w-0">
                <GenieSelect
                  label="版本历史"
                  value={versions.selected.id}
                  options={versionOptions(versions.files).map((option) =>
                    drafts.has(sessionFileUrl(versions.sessionId, option.value))
                      ? { ...option, detail: "含本地修改" }
                      : option,
                  )}
                  onChange={(id) => {
                    const file = versions.files.find((f) => f.id === id);
                    if (file) versions.open(file);
                  }}
                />
              </div>
            )}
            {hasHistory && !changed && (
              <button title="版本对比" onClick={compareNow}>
                <Columns2 size={15} />
                对比
              </button>
            )}
            {text !== undefined && (!ready || source) && (
              <button
                className="ml-auto"
                title="复制源码"
                aria-label="复制源码"
                onClick={async () => {
                  const copied = await copyText(draft ?? text);
                  toast(copied ? "success" : "error", copied ? "已复制源码" : "复制失败");
                }}
              >
                <Copy size={15} />
                <span>复制源码</span>
              </button>
            )}
            {ready && !source && (
              <button
                className="ml-auto"
                onClick={runPreview}
                aria-label="刷新预览"
                title="刷新预览"
              >
                <RotateCw size={15} />
                <span>刷新预览</span>
              </button>
            )}
          </div>
        )}
        <div className="office-controls empty:hidden" ref={setSlot} />
        {compare ? (
          <button className="exit-compare" onClick={() => setCompare(false)}>
            退出对比
          </button>
        ) : (
          <>
            {onShare && !officeActive && (
              <button
                type="button"
                className="studio-share"
                title="共享到画布"
                aria-label="共享到画布"
                onClick={() => onShare(draft)}
              >
                <Pin size={16} />
                <span>共享到画布</span>
              </button>
            )}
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
                {changed && <span className="studio-download-label">下载修改版</span>}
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
        {!compare &&
          ((versions && !changed) ||
            (ready && (artifact || canExport || (!source && (html || assetCount > 0))))) && (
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
                    {artifact && ready && (
                      <button
                        disabled={exporting}
                        onClick={() => {
                          showMenu(false);
                          void exportHtml();
                        }}
                      >
                        <Download size={16} />
                        导出独立 HTML
                      </button>
                    )}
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
                    {ready && (html || component) && !source && (
                      <button
                        onClick={() => {
                          showMenu(false);
                          setPhone(!phone);
                        }}
                      >
                        {phone ? <Monitor size={16} /> : <Smartphone size={16} />}
                        {phone ? "自适应宽度" : "手机预览"}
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

      {!compare && changed && text !== undefined && (
        <div className="viewer-tools studio-draft">
          <span className="mr-auto text-xs">仅本页保留，刷新前请下载</span>
          <button onClick={compareNow}>
            <Columns2 size={14} />
            对比原文
          </button>
          <button onClick={resetDraft} title="撤销本地修改" aria-label="撤销本地修改">
            <Undo2 size={14} />
            还原
          </button>
        </div>
      )}
      {compare && changed && text !== undefined ? (
        <>
          <div className="viewer-tools">原文 → 本地修改</div>
          <SourceDiff before={text} after={draft} />
        </>
      ) : compare && versions && versions.files.length > 1 ? (
        <Comparison versions={versions} />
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
      ) : artifact && !source ? (
        <Artifact
          key={version}
          source={draft ?? text}
          diagram={diagram}
          name={item.name}
          phone={phone}
        />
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
          ref={attachEditor}
          aria-label="编辑源码副本"
          spellCheck={false}
          className="studio-editor"
          value={draft ?? text}
          onChange={(e) => edit(e.target.value)}
          onKeyDown={(e) => {
            if (e.nativeEvent.isComposing || (!e.ctrlKey && !e.metaKey)) return;
            if (e.key === "Enter" && ready) {
              e.preventDefault();
              runPreview();
            }
            if (e.key.toLowerCase() === "s") {
              e.preventDefault();
              downloadText(filename, draft ?? text, "text/plain");
            }
          }}
        />
      )}
    </>
  );
}

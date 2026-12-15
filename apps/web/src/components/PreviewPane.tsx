import { isSessionImage, sessionFileKind } from "@cocraft/protocol";
import {
  Download,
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
import { describeError } from "../api.ts";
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

export function PreviewPane({ item, close }: { item: Preview; close: () => void }) {
  const [wide, setWide] = useState(false);
  const [size, setSize] = useState(50);
  const [version, reload] = useState(0);
  const kind = sessionFileKind(item.name);
  const html = kind === "html" || item.name.endsWith(".svg");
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
        if (Number(response.headers.get("content-length")) > 2 * 1024 * 1024) {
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
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  const ready = html && text !== undefined;
  const filename = item.name;
  return (
    <aside
      aria-label="内容预览"
      className="studio-pane"
      data-wide={wide}
      style={{ width: size + "%" }}
    >
      <ResizeHandle size={size} setSize={setSize} />
      <header className="studio-header">
        <div className="studio-file" title={filename}>
          {editable ? <CodeXml size={16} /> : <File size={16} />}
          <span className="truncate">{filename}</span>
          {draft !== undefined && <i title="本地修改，关闭前请下载" aria-label="未保存" />}
        </div>
        {ready && (
          <button
            aria-label={source ? "查看预览" : "查看源码"}
            title={source ? "查看预览" : "查看源码"}
            onClick={() => toggle(!source)}
          >
            {source ? <Eye size={16} /> : <CodeXml size={16} />}
          </button>
        )}
        {ready && !source && (
          <>
            <button
              className="studio-device"
              aria-label={phone ? "自适应宽度" : "手机宽度"}
              title={phone ? "自适应宽度" : "手机宽度"}
              onClick={() => setPhone(!phone)}
            >
              {phone ? <Monitor size={16} /> : <Smartphone size={16} />}
            </button>
            <button aria-label="重新运行" title="重新运行" onClick={() => reload(version + 1)}>
              <RotateCw size={15} />
            </button>
          </>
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
        <button aria-label="关闭预览" title="关闭预览" onClick={close}>
          <X size={17} />
        </button>
      </header>
      {item.url && kind && isSessionImage(kind) ? (
        <ImageContent url={item.url + "/image"} />
      ) : (!editable || large) && item.url ? (
        <DocumentContent url={item.url} />
      ) : error ? (
        <p role="alert" className="p-4">
          {error}
        </p>
      ) : text === undefined ? (
        <p role="status" className="p-4">
          正在读取文件…
        </p>
      ) : html && !source ? (
        <div className="studio-stage" data-phone={phone}>
          <iframe
            key={version}
            title={item.name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
            srcDoc={
              `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'unsafe-inline'; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">` +
              (draft ?? text)
            }
          />
        </div>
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

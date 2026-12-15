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
  File,
} from "lucide-react";
import { useEffect, useState } from "react";
import { describeError } from "../api.ts";
import { downloadText, IconButton } from "../ui.tsx";
import { DocumentContent, ImageContent } from "./MessageAttachments.tsx";
import type { Preview } from "./preview.ts";

function Source({ item, html }: { item: Preview; html: boolean }) {
  const [text, setText] = useState(item.text);
  const [error, fail] = useState("");
  const [large, setLarge] = useState(false);
  const [phone, setPhone] = useState(false);
  const [source, toggle] = useState(false);
  const [draft, edit] = useState<string>();
  useEffect(() => {
    if (!item.url) return;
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
  }, [item]);
  if (large && item.url)
    return (
      <>
        <p className="p-3 text-xs text-muted">文件超过 2 MB，仅显示内容摘要。</p>
        <DocumentContent url={item.url} />
      </>
    );
  if (error)
    return (
      <p role="alert" className="p-4">
        {error}
      </p>
    );
  if (text === undefined)
    return (
      <p role="status" className="p-4">
        正在读取文件…
      </p>
    );
  return (
    <>
      <div className="studio-tools">
        {html ? (
          <div className="studio-segment" role="group" aria-label="视图">
            <button aria-pressed={!source} onClick={() => toggle(false)}>
              <Eye size={14} />
              预览
            </button>
            <button aria-pressed={source} onClick={() => toggle(true)}>
              <CodeXml size={14} />
              源码
            </button>
          </div>
        ) : (
          <span className="inline-flex items-center gap-2">
            <CodeXml size={15} />
            编辑副本
          </span>
        )}
        {html && !source && (
          <div className="studio-devices" role="group" aria-label="预览宽度">
            <button
              aria-label="自适应宽度"
              title="自适应宽度"
              aria-pressed={!phone}
              onClick={() => setPhone(false)}
            >
              <Monitor size={15} />
            </button>
            <button
              aria-label="手机宽度"
              title="手机宽度"
              aria-pressed={phone}
              onClick={() => setPhone(true)}
            >
              <Smartphone size={15} />
            </button>
          </div>
        )}
        {draft !== undefined && (
          <button
            className="ml-auto hover:underline"
            onClick={() => downloadText(item.name, draft, "text/plain")}
          >
            下载修改版
          </button>
        )}
      </div>
      {html && !source ? (
        <div className="studio-stage" data-phone={phone}>
          <iframe
            className="bg-white"
            title={item.name}
            sandbox=""
            referrerPolicy="no-referrer"
            srcDoc={
              `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><meta name="referrer" content="no-referrer">` +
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
          onChange={(event) => edit(event.target.value)}
        />
      )}
      <footer className="studio-foot">
        <i />
        {draft !== undefined
          ? "本地草稿 · 关闭即丢弃"
          : html
            ? "静态预览 · 脚本已禁用"
            : "文本副本"}
        <span className="ml-auto font-mono">{(draft ?? text).split("\n").length} 行</span>
      </footer>
    </>
  );
}
export function PreviewPane({ item, close }: { item: Preview; close: () => void }) {
  const [wide, setWide] = useState(false);
  const kind = sessionFileKind(item.name);
  useEffect(() => {
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape" && !document.querySelector('[role="dialog"]')) close();
    };
    window.addEventListener("keydown", escape);
    return () => window.removeEventListener("keydown", escape);
  }, [close]);
  return (
    <aside aria-label="内容预览" className="studio-pane" data-wide={wide}>
      <header className="studio-header">
        <File size={16} className="shrink-0 text-[var(--studio-accent)]" />
        <h2 className="flex-1 truncate text-sm font-medium" title={item.name}>
          {item.name}
        </h2>
        {item.url ? (
          <a
            className="p-2 hover:bg-hover rounded-lg"
            href={item.url}
            download={item.name}
            aria-label="下载原件"
          >
            <Download size={16} />
          </a>
        ) : (
          <IconButton
            label="下载"
            onClick={() => downloadText(item.name, item.text ?? "", "text/plain")}
          >
            <Download size={16} />
          </IconButton>
        )}
        <div className="max-lg:hidden">
          <IconButton label={wide ? "恢复分栏" : "放大预览"} onClick={() => setWide(!wide)}>
            {wide ? <Minimize2 size={16} /> : <Maximize2 size={16} />}
          </IconButton>
        </div>
        <IconButton label="关闭预览" onClick={close}>
          <X size={17} />
        </IconButton>
      </header>
      {item.url && kind && isSessionImage(kind) ? (
        <ImageContent url={item.url + "/image"} />
      ) : item.text !== undefined || kind === "html" || kind === "text" ? (
        <Source item={item} html={kind === "html" || item.name.endsWith(".svg")} />
      ) : item.url ? (
        <DocumentContent url={item.url} />
      ) : null}
    </aside>
  );
}

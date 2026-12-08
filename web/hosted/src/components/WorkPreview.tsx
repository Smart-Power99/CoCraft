import { useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";

export function ResultText({ text, notes = false, preview = false }: { text: string; notes?: boolean; preview?: boolean }) {
  return <div className="md-body">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={["img"]}
      components={{
        table: ({ children }) => <div className="md-table-wrap"><table>{children}</table></div>,
        ...(preview ? { a: ({ children }) => <span>{children}</span> } : {}),
        ...(notes ? { h2: ({ children }) => <h3>{children}</h3> } : {}),
      }}>
      {text}
    </Markdown>
  </div>;
}

export function getWorkArtwork(text: string) {
  const content = text.trim().replace(/^#[ \t]+[^\r\n]+\r?\n+/, "").trim();
  const block = /^```html[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content);
  if (block) return { kind: "html" as const, html: block[1]! };
  if (/^(?:<!doctype\s+html\s*>|<html(?:\s|>))/i.test(content)) return { kind: "html" as const, html: content };
  const localImage = /^!\[[^\]]*\]\((\/api\/image-assets\/[a-f0-9-]{36})\)$/.exec(content);
  if (localImage) return { kind: "image" as const, url: localImage[1]!, label: "生成图片" };
  const reference = /^(!?)\[([^\]]*)\]\((https:\/\/[^\s)]+)\)$/.exec(content);
  const address = reference?.[3] ?? (/^https:\/\/\S+$/.test(content) ? content : "");
  if (!address) return null;
  try {
    const url = new URL(address);
    if (url.username || url.password) return null;
    const label = reference?.[2];
    if (reference?.[1] || /\.(avif|gif|jpe?g|png|webp)$/i.test(url.pathname)) {
      return { kind: "image" as const, url: url.href, label: label || "图片" };
    }
    if (/\.(mp4|webm|ogv|ogg)$/i.test(url.pathname)) return { kind: "video" as const, url: url.href, label: label || "视频" };
  } catch { /* An invalid media reference is ordinary text. */ }
  return null;
}

function isolatedPage(html: string) {
  const template = document.createElement("template");
  template.innerHTML = html;
  template.content.querySelectorAll("meta,base,link,script,frame,iframe,object,embed").forEach(element => element.remove());
  template.content.querySelectorAll("a,area").forEach(element => element.removeAttribute("href"));
  const rule = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; form-action 'none'; base-uri 'none'";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${rule}"></head><body>${template.innerHTML}</body></html>`;
}

export function WorkPreview({ text, compact = false }: { text: string; compact?: boolean }) {
  const asset = useMemo(() => getWorkArtwork(text), [text]);
  const page = useMemo(() => asset?.kind === "html" && !compact ? isolatedPage(asset.html) : undefined, [asset, compact]);
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");
  if (!asset) return <ResultText text={text} preview={compact} />;
  if (asset.kind === "html") return page
    ? <iframe className="work-frame" sandbox="" title="HTML 页面预览" srcDoc={page} />
    : <div className="work-media" aria-label="HTML 页面">HTML 页面</div>;
  const type = asset.kind === "image" ? "图片" : "视频";
  return <div className="work-media">
    {loaded !== asset.url ? <button type="button" className="btn btn--secondary btn--compact"
      onClick={() => { setLoaded(asset.url); setFailed(""); }}>加载{type}</button>
      : failed === asset.url ? <p role="alert">无法加载{type}。<a href={asset.url} target="_blank" rel="noreferrer">打开原链接</a></p>
      : asset.kind === "image" ? <img src={asset.url} alt={asset.label} referrerPolicy="no-referrer" onError={() => setFailed(asset.url)} />
        : <video src={asset.url} controls playsInline preload="metadata" aria-label={asset.label} onError={() => setFailed(asset.url)} />}
  </div>;
}

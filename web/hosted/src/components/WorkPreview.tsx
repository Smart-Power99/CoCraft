import { useMemo, useState } from "react";
import Markdown from "react-markdown";
import remarkGfm from "remark-gfm";
import type { GeneratedImage } from "../api/types";

export function ResultText({ text, notes = false, preview = false, dialogue = false }: {
  text: string; notes?: boolean; preview?: boolean; dialogue?: boolean;
}) {
  return <div className="md-body">
    <Markdown remarkPlugins={[remarkGfm]} skipHtml disallowedElements={dialogue ? undefined : ["img"]}
      components={{
        table: ({ children }) => <div className="md-table-wrap"><table>{children}</table></div>,
        ...(preview ? { a: ({ children }) => <span>{children}</span> } : {}),
        ...(dialogue ? {
          a: ({ children, href }) => <a href={href} target="_blank" rel="noreferrer">{children}</a>,
          img: ({ alt }) => <span className="md-img-alt">{alt || "[图片]"}</span>,
        } : {}),
        ...(notes ? { h2: ({ children }) => <h3>{children}</h3> } : {}),
      }}>
      {text}
    </Markdown>
  </div>;
}

export function getWorkArtwork(text: string, mimeType?: string) {
  const content = text.trim().replace(/^#[ \t]+[^\r\n]+\r?\n+/, "").trim();
  const block = /^```html[ \t]*\r?\n([\s\S]*?)\r?\n```$/i.exec(content);
  if (block) return { kind: "html" as const, html: block[1]! };
  if (mimeType?.startsWith("text/html")) return { kind: "html" as const, html: content };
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
  template.content.querySelectorAll("meta,base,link,script,frame,iframe,object,embed,form,template").forEach(element => element.remove());
  template.content.querySelectorAll("*").forEach(element => {
    for (const attribute of [...element.attributes]) {
      if (/^on/i.test(attribute.name) || ["srcdoc", "autofocus", "formaction", "target", "download", "ping", "srcset"].includes(attribute.name)) {
        element.removeAttribute(attribute.name);
      }
    }
    for (const name of ["src", "poster", "href", "xlink:href"]) {
      const value = element.getAttribute(name);
      if (value && !/^data:image\/(?:png|jpeg|webp|gif);base64,/i.test(value)) element.removeAttribute(name);
    }
  });
  template.content.querySelectorAll("a,area").forEach(element => element.removeAttribute("href"));
  const rule = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; media-src data:; form-action 'none'; base-uri 'none'";
  return `<!doctype html><html><head><meta http-equiv="Content-Security-Policy" content="${rule}"></head><body>${template.innerHTML}</body></html>`;
}

type ResultContent = { text: string; mimeType?: string } | { image: GeneratedImage };

export function ArtifactRenderer({ artifact, compact = false, dialogue = false }: {
  artifact: ResultContent; compact?: boolean; dialogue?: boolean;
}) {
  return "image" in artifact ? <PersistedImage image={artifact.image} />
    : <TextArtifact {...artifact} compact={compact} dialogue={dialogue} />;
}

export function WorkPreview({ text, compact, mimeType }: {
  text: string; compact?: boolean; mimeType?: string;
}) {
  return <ArtifactRenderer artifact={{ text, mimeType }} compact={compact} />;
}

function PersistedImage({ image }: { image: GeneratedImage }) {
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  return failed ? <p role="alert">图片未能加载。<button type="button" className="btn-link" onClick={() => {
    setFailed(false); setAttempt(value => value + 1);
  }}>重新加载图片</button></p> : <img key={attempt} src={`${image.url}?attempt=${attempt}`} alt="生成结果"
    width={image.width} height={image.height} loading="lazy" onError={() => setFailed(true)} />;
}

function TextArtifact({ text, compact, dialogue, mimeType }: {
  text: string; compact: boolean; dialogue: boolean; mimeType?: string;
}) {
  const unfinished = (/^```html\b/i.test(text.trim().replace(/^#[ \t]+[^\r\n]+\r?\n+/, "").trim())
    && !/\r?\n```\s*$/.test(text));
  const asset = useMemo(() => unfinished ? null : getWorkArtwork(text, mimeType), [text, mimeType, unfinished]);
  const page = useMemo(() => asset?.kind === "html" && !compact ? isolatedPage(asset.html) : undefined, [asset, compact]);
  const [loaded, setLoaded] = useState("");
  const [failed, setFailed] = useState("");
  if (unfinished) return <div className="md-body work-source"><p role="status">内容尚未完成，暂以源码显示。</p><pre><code>{text}</code></pre></div>;
  if (!asset) return <ResultText text={text} preview={compact} dialogue={dialogue} />;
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

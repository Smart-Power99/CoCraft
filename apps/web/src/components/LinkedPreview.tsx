import { useEffect, useMemo, useRef, useState } from "react";
import { fileHistory, isSessionImage, type SessionFile, type FileSource } from "@cocraft/protocol";
import { X, LocateFixed, Download } from "lucide-react";
import { api, sessionFileUrl, describeError } from "../api.ts";
import { Markdown } from "./Markdown.tsx";
import { GenieSelect } from "./leibox/GenieSelect.tsx";

function filename(ref: string) {
  try {
    const path = decodeURIComponent(ref.split(/[?#]/)[0] ?? "").replace(/^\.\//, "");
    return !path || /[:\\]/.test(path) || path.startsWith("/") || path.split("/").includes("..")
      ? ""
      : path.split("/").at(-1)!;
  } catch {
    return "";
  }
}
function localNames(text: string, md: boolean) {
  const names = new Set<string>();
  const add = (ref: string) => {
    const name = filename(ref);
    if (name) names.add(name);
  };
  if (md) {
    for (const m of text.matchAll(
      /(?:!\[[^\]]*\]\(|^\s*\[[^\]]+\]:\s*)<?([^)>\n]+?)(?:\s+["'][^"']*["'])?>?(?:\)|$)/gm,
    ))
      add(m[1]!);
  } else {
    const t = document.createElement("template");
    t.innerHTML = text;
    t.content
      .querySelectorAll("img[src],image[href],video[poster]")
      .forEach((el) =>
        add(el.getAttribute("src") ?? el.getAttribute("href") ?? el.getAttribute("poster") ?? ""),
      );
    for (const m of text.matchAll(/url\(\s*["']?([^"')]+)["']?\s*\)/gi)) add(m[1]!);
  }
  return [...names];
}
const policy =
  "default-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; worker-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'; ";
export function htmlSource(
  text: string,
  urls: Map<string, string>,
  nonce: string,
  interactive = true,
) {
  const linked = urls.size > 0;
  const scripts = !interactive ? "'nonce-" + nonce + "'" : "'unsafe-inline'";
  const head =
    '<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="' +
    policy +
    "script-src " +
    scripts +
    '"><meta name="referrer" content="no-referrer">';
  if (!linked) return head + text;
  // Preserve body attributes, styles and inline handlers. This detached document
  // is serialized only into the opaque-origin sandbox, never into the host DOM.
  const template = document.implementation.createHTMLDocument("");
  template.documentElement.innerHTML = text;
  const replaceCss = (css: string) =>
    css.replace(/url\(\s*["']?([^"')]+)["']?\s*\)/gi, (whole, ref: string) => {
      const src = urls.get(filename(ref));
      return src ? 'url("' + src + '")' : whole;
    });
  template
    .querySelectorAll("style")
    .forEach((el) => (el.textContent = replaceCss(el.textContent ?? "")));
  template
    .querySelectorAll("[style]")
    .forEach((el) => el.setAttribute("style", replaceCss(el.getAttribute("style")!)));
  template.querySelectorAll("img[src],image[href],video[poster]").forEach((el) => {
    const attr = el.hasAttribute("src") ? "src" : el.hasAttribute("poster") ? "poster" : "href";
    const name = filename(el.getAttribute(attr)!);
    if (!name) return;
    el.setAttribute("data-asset", name);
    const url = urls.get(name);
    if (url) {
      el.setAttribute(attr, url);
      el.removeAttribute("srcset");
      el.removeAttribute("loading");
    }
  });
  return (
    head +
    '<script nonce="' +
    nonce +
    '">addEventListener("message",e=>{if(e.source!==parent)return;const el=Array.from(document.querySelectorAll("[data-asset]")).find(n=>n.getAttribute("data-asset")===e.data);if(el){el.scrollIntoView({block:"center"});el.animate([{outline:"4px solid #e8551c"},{outline:"4px solid transparent"}],1800)}})</script>' +
    template.documentElement.outerHTML
  );
}
async function dataUrl(url: string, signal: AbortSignal) {
  const response = await fetch(url, { signal });
  if (!response.ok) throw new Error("无法读取关联的图片。");
  const blob = await response.blob();
  return new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result));
    r.onerror = () => reject(new Error("图片加载失败"));
    r.readAsDataURL(blob);
  });
}
export function resolvePictures(
  files: SessionFile[],
  id: string,
  refs: string[],
  choices: Record<string, string> = {},
) {
  const run = files.find((f) => f.id === id)?.runId;
  const pinned = fileHistory(files, id)[0]?.source?.images;
  const images = files.filter((f) => isSessionImage(f.kind));
  return refs.map((ref) => {
    const matches = images.filter((f) => f.name === ref);
    const own = matches.filter((f) => run && f.runId === run);
    const choice = choices[ref] ?? pinned?.find((p) => p.ref === ref)?.id;
    const file = choice
      ? images.find((f) => f.id === choice)
      : own.length === 1
        ? own[0]
        : matches.length === 1
          ? matches[0]
          : undefined;
    return { ref, file };
  });
}
export async function projectPictures(from: string, id: string, name: string) {
  if (!/\.(html?|md|markdown)$/i.test(name)) return [];
  const response = await fetch(sessionFileUrl(from, id));
  if (!response.ok) throw new Error("无法读取来源文件");
  const refs = localNames(await response.text(), /\.(md|markdown)$/i.test(name));
  if (!refs.length) return [];
  const { files } = await api.sessionFiles(from);
  return resolvePictures(files, id, refs).map(({ ref, file }) => {
    if (!file) throw new Error("请在原对话中关联配图后，从预览菜单在新对话中继续。");
    return { ref, id: file.id };
  });
}
export default function LinkedPreview({
  url,
  text,
  markdown,
  phone,
  name,
  revision,
  shown = false,
  show,
  onCount,
  onPictures,
}: {
  shown?: boolean;
  show?: (value: boolean) => void;
  onPictures?: (pics: FileSource["images"] | undefined) => void;
  onCount?: (value: number) => void;
  url?: string;
  text: string;
  markdown: boolean;
  phone: boolean;
  name: string;
  revision: number;
}) {
  const session = url?.match(/^\/sessions\/([^/]+)\/files\//)?.[1];
  const refs = useMemo(() => localNames(text, markdown), [text, markdown]);
  const [files, list] = useState<SessionFile[]>([]);
  const [loading, load] = useState(Boolean(session && refs.length));
  const [choices, pick] = useState<Record<string, string>>({});
  useEffect(() => onCount?.(refs.length), [refs, onCount]);
  const [error, fail] = useState("");
  const [urls, setUrls] = useState(new Map<string, string>());
  const [nonce] = useState(() => Array.from(crypto.getRandomValues(new Uint32Array(4))).join(""));
  const frame = useRef<HTMLIFrameElement>(null);
  const paper = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!session || !refs.length) return;
    let live = true;
    api
      .sessionFiles(session)
      .then((r) => {
        if (live) {
          list(r.files);
          load(false);
        }
      })
      .catch((e) => {
        if (live) {
          load(false);
          fail(describeError(e));
        }
      });
    return () => {
      live = false;
    };
  }, [session, refs, revision]);
  const images = useMemo(() => files.filter((f) => isSessionImage(f.kind)), [files]);
  const resolved = useMemo(
    () =>
      resolvePictures(files, url?.split("/").at(-1) ?? "", refs, choices).map(({ ref, file }) => ({
        ref,
        file,
        src: file && session ? sessionFileUrl(session, file.id) + "/image" : undefined,
      })),
    [files, url, refs, choices, session],
  );
  useEffect(() => {
    onPictures?.(
      loading || error || resolved.some((r) => !r.file)
        ? undefined
        : resolved.map((r) => ({ ref: r.ref, id: r.file!.id })),
    );
  }, [loading, error, resolved, onPictures]);
  const missing = resolved.filter((r) => !r.file).length;
  useEffect(() => {
    if (!session) return;
    const controller = new AbortController();
    const entries = new Map<string, string>();
    setUrls(new Map());
    (async () => {
      const queue = resolved.values();
      const worker = async () => {
        for (const { ref, src } of queue) {
          if (controller.signal.aborted) return;
          if (!src) continue;
          try {
            entries.set(ref, await dataUrl(src, controller.signal));
          } catch (e) {
            if (controller.signal.aborted) return;
            fail(describeError(e));
          }
        }
      };
      await Promise.all([worker(), worker(), worker()]);
      if (!controller.signal.aborted) setUrls(entries);
    })();
    return () => controller.abort();
  }, [resolved, markdown, session]);
  const html = useMemo(
    () => (markdown ? "" : htmlSource(text, urls, nonce)),
    [text, urls, nonce, markdown],
  );
  const ready = urls.size === refs.length - missing;
  function locate(ref: string) {
    show?.(false);
    if (markdown)
      Array.from(paper.current?.querySelectorAll("img") ?? [])
        .find((i) => i.dataset.asset === ref)
        ?.scrollIntoView({ block: "center" });
    else frame.current?.contentWindow?.postMessage(ref, "*");
  }
  function save() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob([htmlSource(text, urls, nonce, false)], { type: "text/html;charset=utf-8" }),
    );
    link.download = name;
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 30000);
  }
  if (loading || (!ready && !error))
    return <div className="preview-loading" role="status" aria-label="载入配图" />;
  return (
    <>
      {shown && refs.length > 0 && (
        <div className="viewer-tools">
          <span>{missing ? missing + " 张图片待关联" : "配图 · " + refs.length}</span>
          {!markdown && ready && !missing && (
            <button className="ml-auto" onClick={save} title="下载含配图的静态 HTML">
              <Download size={14} />
              下载含图静态版
            </button>
          )}
          <button aria-label="收起配图" onClick={() => show?.(false)}>
            <X size={16} />
          </button>
        </div>
      )}
      {shown && (
        <div className="max-h-[40%] shrink-0 overflow-auto border-b border-line p-2">
          {resolved.map(({ ref, src, file }) => (
            <div key={ref} className="flex flex-wrap items-center gap-2 p-1.5 text-xs">
              {src && (
                <a href={src} target="_blank" rel="noreferrer" title="打开原图">
                  <img
                    src={urls.get(ref) ?? src}
                    alt={ref}
                    className="size-10 rounded-lg object-cover"
                  />
                </a>
              )}
              <span className="min-w-16 flex-1 wrap-anywhere">{ref}</span>
              {images.length ? (
                <div className="compact-select max-w-[50%]">
                  <GenieSelect
                    label={"关联 " + ref}
                    value={file?.id ?? null}
                    placeholder="选择图片"
                    options={images.map((i) => ({
                      value: i.id,
                      label: i.name,
                      detail:
                        images.filter((x) => x.name === i.name).length > 1
                          ? i.id.slice(0, 8)
                          : undefined,
                    }))}
                    onChange={(id) => {
                      fail("");
                      pick({ ...choices, [ref]: id });
                    }}
                  />
                </div>
              ) : (
                <span>当前会话中没有可用图片</span>
              )}
              {src && (
                <button
                  title="定位图片"
                  aria-label={"定位 " + ref}
                  className="cursor-pointer p-2 hover:bg-chip"
                  onClick={() => locate(ref)}
                >
                  <LocateFixed size={15} />
                </button>
              )}
            </div>
          ))}
        </div>
      )}
      {error && (
        <p role="alert" className="p-2 text-sm text-danger">
          {error}
        </p>
      )}
      {markdown ? (
        <div className="reader-paper" ref={paper}>
          <Markdown
            text={text}
            image={(src) => {
              const ref = filename(src);
              return { ref, url: urls.get(ref) };
            }}
          />
        </div>
      ) : (
        <div className="studio-stage" data-phone={phone}>
          <iframe
            ref={frame}
            title={name}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
            srcDoc={html}
          />
        </div>
      )}
    </>
  );
}

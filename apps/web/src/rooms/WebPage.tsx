import { createPortal } from "react-dom";
import { locateText, type TextEdit } from "./edit-text.ts";
import { htmlSource } from "../components/LinkedPreview.tsx";
import {
  Play,
  Square,
  RotateCw,
  Smartphone,
  Monitor,
  MousePointer2,
  Code2,
  StickyNote,
  MessageSquarePlus,
} from "lucide-react";
import { Icon } from "./glass.tsx";
import { useEffect, useState, useRef, useMemo } from "react";
import { describeError } from "../api.ts";

// Parse in inert template content. The isolated preview never needs scripts or network access.
function snapshot(html: string, inspect = false) {
  const template = document.createElement("template");
  template.innerHTML = html;
  if (inspect)
    template.content
      .querySelectorAll("*")
      .forEach((el, i) => el.setAttribute("data-cc-index", String(i)));
  template.content
    .querySelectorAll("script,meta,base,link,iframe,embed,object,frame,portal")
    .forEach((node) => node.remove());
  template.content.querySelectorAll("a,area").forEach((node) => {
    node.removeAttribute("href");
    node.removeAttribute("xlink:href");
  });
  return (
    `<!doctype html><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'"><style>html{scrollbar-width:none}body{pointer-events:none}</style>` +
    template.innerHTML
  );
}
export function WebPage({
  tools,
  url,
  interactive = false,
  inlineRun = false,
  name,
  reuse,
  note,
  quick,
  start = false,
}: {
  url: string;
  name?: string;
  reuse?: (text: string, source: File) => void;
  note?: (text: string) => void;
  quick?: (edit: TextEdit) => void;
  interactive?: boolean;
  tools?: HTMLDivElement | null;
  inlineRun?: boolean;
  start?: boolean;
}) {
  const [mode, change] = useState(start ? "run" : "design"),
    [generation, restart] = useState(0),
    [mobile, phone] = useState(false);
  const [doc, set] = useState<string>(),
    [error, fail] = useState("");
  useEffect(() => {
    const controller = new AbortController();
    fetch(url, { signal: controller.signal })
      .then(async (response) => {
        if (!response.ok) throw new Error("网页预览加载失败");
        const html = await response.text();
        if (!controller.signal.aborted) set(html);
      })
      .catch((e) => {
        if (!controller.signal.aborted) fail(describeError(e));
      });
    return () => controller.abort();
  }, [url]);
  const source = useMemo(
    () =>
      interactive && doc && name
        ? new File([doc], /\.html?$/i.test(name) ? name : name + ".html", { type: "text/html" })
        : null,
    [interactive, doc, name],
  );
  if (!doc?.trim())
    return (
      <p className="rfNotice" role={error ? "alert" : "status"}>
        {error || (doc === undefined ? "正在预览…" : "网页内容为空")}
      </p>
    );
  if (inlineRun) return <RunningPage doc={doc} />;
  if (!interactive) return <StaticPage html={doc} />;
  const running = mode === "run";
  const target = "《" + name + "》";
  return (
    <div className="ccRuntime">
      {tools &&
        createPortal(
          <div className="ccRunBar">
            <div role="group" aria-label="网页视图" className="designModes">
              <button aria-pressed={mode === "design"} onClick={() => change("design")}>
                <MousePointer2 />
                设计
              </button>
              <button aria-pressed={mode === "source"} onClick={() => change("source")}>
                <Code2 />
                源码
              </button>
              <button aria-pressed={running} onClick={() => change(running ? "design" : "run")}>
                {running ? (
                  <>
                    <Square />
                    停止
                  </>
                ) : (
                  <>
                    <Play />
                    运行
                  </>
                )}
              </button>
            </div>
            {running && (
              <Icon label="重新运行" act={() => restart((n) => n + 1)}>
                <RotateCw />
              </Icon>
            )}
            {mode !== "source" && (
              <Icon label={mobile ? "桌面宽度" : "手机宽度"} act={() => phone(!mobile)}>
                {mobile ? <Monitor /> : <Smartphone />}
              </Icon>
            )}
          </div>,
          tools,
        )}
      {mode === "source" ? (
        <pre className="designSource" tabIndex={0}>
          {doc}
        </pre>
      ) : running ? (
        <div className="ccViewport" data-phone={mobile}>
          <RunningPage key={generation} doc={doc} />
        </div>
      ) : (
        <DesignFrame
          html={doc}
          mobile={mobile}
          target={target}
          reuse={(text) => {
            if (source) reuse?.(text, source);
          }}
          note={note}
          quick={quick}
        />
      )}
    </div>
  );
}

// Only the selection bridge may run. Never interpolate user markup into its script.
function inspectDocument(html: string) {
  const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(18))));
  const page = snapshot(html, true).replace(
    "default-src 'none';",
    "default-src 'none'; script-src 'nonce-" + nonce + "';",
  );
  return page.replace(
    "</style>",
    `</style>
 <style>body,body *{pointer-events:auto!important;cursor:crosshair!important}body *:hover:not(:has(:hover)){outline:2px dashed #f26128!important;outline-offset:-2px}body [data-cc-selection][data-cc-selection]{outline:2px solid #1875ed!important;outline-offset:2px}</style>
 <script nonce="${nonce}">
 addEventListener('click',e=>{
   e.preventDefault();
   const el=e.target;
   document.querySelector('[data-cc-selection]')?.removeAttribute('data-cc-selection');
   if(!el.closest('body') || el===document.body){parent.postMessage({selection:''},'*');return}
   el.setAttribute('data-cc-selection','');
   const path=[];
   for(let node=el; node && node!==document.body; node=node.parentElement){
     if(node.id){path.unshift('#'+CSS.escape(node.id));break}
     path.unshift(node.localName+':nth-child('+(Array.prototype.indexOf.call(node.parentElement.children,node)+1)+')')
   }
   const text=(el.getAttribute('alt')||el.getAttribute('aria-label')||el.textContent||'').trim().replace(/\\s+/g,' ').slice(0,64);
   parent.postMessage({index:el.getAttribute("data-cc-index"),selection:el.localName+' '+text,path:path.join(' > ').slice(0,512)},'*')
 },true)
 </script>`,
  );
}
function DesignFrame({
  html,
  mobile,
  target,
  reuse,
  note,
  quick,
}: {
  html: string;
  mobile: boolean;
  target: string;
  reuse?: (text: string) => void;
  note?: (text: string) => void;
  quick?: (edit: TextEdit) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const src = useMemo(() => inspectDocument(html), [html]);
  const [picked, pick] = useState<{ selection: string; path: string; index: number }>();
  useEffect(() => {
    function handle(event: MessageEvent) {
      if (!frame.current || event.source !== frame.current.contentWindow || event.origin !== "null")
        return;
      const { selection, path } = event.data ?? {};
      if (selection === "") pick(undefined);
      else if (typeof selection === "string" && typeof path === "string")
        pick({
          index: Number(event.data.index ?? -1),
          selection: selection.slice(0, 100),
          path: path.slice(0, 512),
        });
    }
    window.addEventListener("message", handle);
    return () => window.removeEventListener("message", handle);
  }, []);
  const editable = useMemo(() => picked && locateText(html, picked.index), [html, picked]);
  const context = target + (picked ? " · " + picked.selection + "\n元素位置 " + picked.path : "");
  return (
    <>
      <div className="ccViewport" data-phone={mobile}>
        <iframe
          ref={frame}
          title="设计选取"
          className="ccPage"
          sandbox="allow-scripts"
          referrerPolicy="no-referrer"
          srcDoc={src}
        />
      </div>
      <div className="designTools">
        <span aria-live="polite" title={context}>
          {picked?.selection || "点选元素，或修改整页"}
        </span>
        {quick && editable && (
          <button className="quickText" onClick={() => quick(editable)}>
            改文字
          </button>
        )}
        <button
          title="保留原版，将源文件带入 AI 草稿"
          onClick={() =>
            reuse?.(
              "请基于附件" +
                context +
                "另做一版，保留原件，使用新的文件名。沿用必要内容，重新组织视觉层级与交互，用手机和桌面尺寸验证。\n新方向：",
            )
          }
        >
          另做一版
        </button>
        <button onClick={() => note?.("设计备注 " + context + "\n")}>
          <StickyNote />
          留备注
        </button>
        <button
          title="将当前 HTML 文件和修改要求放入对话草稿"
          onClick={() => reuse?.("请修改附件" + context + "\n修改要求：")}
        >
          <MessageSquarePlus />让 AI 改
        </button>
      </div>
    </>
  );
}
export function StaticPage({ html }: { html: string }) {
  return (
    <iframe
      className="ccPage"
      title="网页静态预览"
      sandbox=""
      referrerPolicy="no-referrer"
      srcDoc={snapshot(html)}
    />
  );
}

function RunningPage({ doc }: { doc: string }) {
  return (
    <iframe
      title="运行网页"
      className="ccPage"
      sandbox="allow-scripts"
      referrerPolicy="no-referrer"
      allow="camera 'none'; microphone 'none'; geolocation 'none'; clipboard-read 'none'; clipboard-write 'none'"
      srcDoc={htmlSource(doc, new Map(), "")}
    />
  );
}

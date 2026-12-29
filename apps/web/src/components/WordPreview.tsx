import { ChoiceStrip } from "./ChoiceStrip.tsx";
import { useEffect, useRef, useState } from "react";
import zip from "../../node_modules/jszip/dist/jszip.min.js?raw";
import renderer from "../../node_modules/docx-preview/dist/docx-preview.min.js?raw";

// Keep untrusted document styles and relationships out of the workbench DOM.
const html = `<!doctype html><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; script-src 'nonce-RENDER'; style-src 'unsafe-inline'; img-src data: blob:; font-src data: blob:; form-action 'none'; base-uri 'none'">
<style>body{margin:0;background:#efede6;font:15px/1.65 system-ui}#status{padding:1rem}#paper .docx-wrapper{background:none;padding:16px 0}#paper section.docx{box-shadow:0 1px 6px #3b35251a;margin:0 auto 16px}#paper img{max-width:100%}#paper table{border-collapse:collapse}#paper td{border:1px solid #deded9;padding:5px}#paper section.docx{padding:clamp(18px,5vw,52px);box-sizing:border-box}#paper.read section.docx{width:calc(100% - 24px)!important;max-width:820px;min-height:calc(100vh - 34px)!important;padding:clamp(18px,5vw,50px)!important;overflow:auto}#paper.read article{width:100%!important}#paper.read p{line-height:1.65;overflow-wrap:anywhere}#paper.read img{height:auto!important}#paper.read table{max-width:100%!important}</style>
<div id="status">正在排版…</div><div id="paper"></div>
<script nonce="RENDER">${zip}
</script><script nonce="RENDER">${renderer}
</script><script nonce="RENDER">
const paper=document.getElementById('paper');
let scale=0,index=-1;
function fit(){paper.classList.toggle('read',!scale);paper.style.zoom=scale||1}
addEventListener('resize',fit);
addEventListener('click',e=>{if(e.target.closest('a'))e.preventDefault()},true);
addEventListener('message',async e=>{
 if(e.source!==parent)return;
 if(e.data==='image'){const images=paper.querySelectorAll('img');const img=images[++index%images.length];if(img){img.scrollIntoView({block:'center'});img.animate([{outline:'3px solid #e8551c'},{outline:'3px solid transparent'}],1500)}return}
 if(typeof e.data?.zoom==='number'){scale=e.data.zoom;fit();return}
 if(!(e.data instanceof ArrayBuffer))return;
 try{
 await docx.renderAsync(e.data,paper,null,{renderAltChunks:false,ignoreLastRenderedPageBreak:false,useBase64URL:true});
 document.getElementById('status').remove();fit();parent.postMessage({images:paper.querySelectorAll('img').length},'*');
 }catch{parent.postMessage('word-error','*')}
});
</script>`;
export default function WordPreview({
  bytes,
  fail,
}: {
  bytes: ArrayBuffer;
  fail: (value: boolean) => void;
}) {
  const frame = useRef<HTMLIFrameElement>(null);
  const sent = useRef(false);
  const [count, setCount] = useState(0);
  const [zoom, setZoom] = useState(0);
  const [src] = useState(() =>
    html.replaceAll("RENDER", Array.from(crypto.getRandomValues(new Uint32Array(4))).join("")),
  );
  useEffect(() => {
    const listen = (e: MessageEvent) => {
      if (e.source !== frame.current?.contentWindow) return;
      if (e.data === "word-error") fail(true);
      if (Number.isInteger(e.data?.images)) setCount(e.data.images);
    };
    window.addEventListener("message", listen);
    return () => window.removeEventListener("message", listen);
  }, [fail]);
  return (
    <>
      <iframe
        className="min-h-0 w-full flex-1 border-0"
        title="Word 文档"
        ref={frame}
        sandbox="allow-scripts"
        referrerPolicy="no-referrer"
        srcDoc={src}
        onLoad={(e) => {
          if (!sent.current) {
            sent.current = true;
            e.currentTarget.contentWindow?.postMessage(bytes, "*");
          }
        }}
      />
      <div className="viewer-tools justify-center">
        {count > 0 && (
          <button onClick={() => frame.current?.contentWindow?.postMessage("image", "*")}>
            定位图片 · {count}
          </button>
        )}
        <ChoiceStrip
          label="文档缩放"
          value={zoom}
          className="document-scale"
          items={[0, 1, 1.25, 1.5].map((n) => ({ id: n, label: n ? n * 100 + "%" : "适合宽度" }))}
          onSelect={(value) => {
            setZoom(value);
            frame.current?.contentWindow?.postMessage({ zoom: value }, "*");
          }}
        />
      </div>
    </>
  );
}

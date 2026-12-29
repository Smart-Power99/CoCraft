import { useState } from "react";
import { ArrowUpRight, Check, MessageSquarePlus } from "lucide-react";
import { Modal, Button } from "./glass.tsx";
import { StaticPage } from "./WebPage.tsx";
import type { CanvasSource } from "./canvas-share.ts";

const samples = [
  {
    title: "山间慢行",
    kind: "杂志专题",
    brief: "米色纸张、墨绿宋体、满幅叠色山景。标题与导语左对齐，使用细分隔线和小号期号组织长文。",
    css: `
 body{background:#f5f2e7;color:#163f31;font-family:Georgia,'Songti SC',serif}
 h1{font-weight:500;letter-spacing:.06em;margin:8vw 0 2vw}
 svg{width:100%;display:block}article{max-width:62ch;margin:auto;padding:5vw 0}p{line-height:1.9}
 `,
    body: `<header><b>FIELD NOTES</b><span>旅行札记 / 01</span></header>
 <h1>山间慢行</h1><p>沿着清晨的雾，去寻找一条安静的山径。</p>
 <svg viewBox="0 0 800 330" aria-hidden="true"><circle cx="595" cy="92" r="66" fill="#eb713e"/>
 <path fill="#b3c1a6" d="M0 160L135 81 190 103 320 40 438 105 464 96 682 210 800 86V330H0Z"/>
 <path fill="#618576" d="M0 120L150 201 245 149 331 180 390 171 494 209 680 122 800 150V330H0Z"/>
 <path fill="#184838" d="M0 216Q194 168 389 270L800 181V330H0Z"/>
 <path fill="#f5f2e7" d="M390 330Q230 290 455 255Q345 292 491 330"/></svg>
 <article><h2>从松林出发</h2><p>天刚亮，石阶上还留着夜雨。绕过第一片松林，山谷里的风带来溪水的声音。</p></article>`,
  },
  {
    title: "日落影院",
    kind: "活动邀请",
    brief: "薰衣草紫底、黑色粗标题、亮黄放射图形，用票根式虚线区分时间地点与活动内容。",
    css: `
 body{background:#cec0ff;color:#20182d}
 main{position:relative}h1{font-size:13vw;line-height:1.06;letter-spacing:-.08em;margin:10vw 0 8vw;max-width:2.2em}
 svg{position:absolute;width:39%;top:19vw;right:-1%;transform:rotate(-12deg)}
 section{display:flex;justify-content:space-between;align-items:center;border-top:2px dashed;padding:4vw 0}
 details{background:#241c31;color:white;border-radius:2vw;padding:3vw}summary{list-style:none;cursor:pointer;display:flex;justify-content:space-between}summary:after{content:'↗'}summary::-webkit-details-marker{display:none}
 `,
    body: `<header><b>AFTERGLOW ✳</b><span>露天影院 / 08</span></header>
 <h1>日落影院</h1>
 <svg viewBox="0 0 200 200" aria-hidden="true">${Array.from({ length: 12 }, (_, i) => '<ellipse cx="100" cy="100" rx="23" ry="99" fill="#ffea52" transform="rotate(' + i * 15 + ' 100 100)"/>').join("")}<g fill="#211931"><ellipse cx="80" cy="85" rx="7" ry="16"/><ellipse cx="120" cy="85" rx="7" ry="16"/></g><path d="M66 115Q100 160 134 115" fill="none" stroke="#211931" stroke-width="7" stroke-linecap="round"/></svg>
 <section><b>周六 18:30</b><span>河畔公园 · 南草坪</span></section>
 <details><summary>查看入场指南</summary><p>提前半小时入场，请带上野餐垫和薄外套。</p></details>`,
  },
  {
    title: "声场实验室",
    kind: "产品发布",
    brief: "近黑背景、青绿色信号线、紧凑无衬线标题。聚焦一项产品价值，以单幅参数化波形为主视觉。",
    css: `
 body{background:#10151a;color:#e7f7f4}header{color:#64efd0}h1{letter-spacing:-.035em;margin:9vw 0 1vw;font-size:10vw}
 svg{width:100%;display:block;margin:5vw 0}p{color:#b6c3c7}section{border-top:1px solid #405252;padding:4vw 0;display:flex;justify-content:space-between}b{color:#64efd0}
 `,
    body: `<header><b>◖))) WAVEFORM</b><span>STUDIO / 01</span></header>
 <h1>声场实验室</h1><p>捕捉每一次细微的振动。</p>
 <svg viewBox="0 0 720 260" aria-hidden="true">${Array.from({ length: 100 }, (_, i) => {
   const a = 6 + 114 * Math.sin(i * 0.032) ** 2 * (0.5 + 0.5 * Math.cos(i * 0.24));
   return (
     '<path stroke="#64efd0" stroke-width="3" d="M' +
     (i * 7.2 + 3) +
     " " +
     (130 - a) +
     "v" +
     a * 2 +
     '"/>'
   );
 }).join("")}</svg>
 <section><b>01 空间采样</b><span>保留声音的方位与距离</span></section><section><b>02 环境降噪</b><span>让人声保持清晰</span></section>`,
  },
];
function page(s: (typeof samples)[number]) {
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${s.title}</title><style>
 *{box-sizing:border-box}body{margin:0;font:clamp(15px,2.6vw,24px)/1.5 system-ui,sans-serif}main{width:86%;max-width:1100px;margin:auto;padding:5vw 0;overflow-wrap:anywhere}header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid;padding-bottom:3vw;font-size:clamp(12px,2vw,18px);letter-spacing:.04em}h1{font-size:11vw;line-height:1.1}
 ${s.css}</style></head><body><main>${s.body}</main></body></html>`;
}
export function DesignGallery({
  close,
  share,
  draft,
}: {
  close: () => void;
  share: (source: CanvasSource) => void;
  draft: (text: string, file: File) => void;
}) {
  const [current, select] = useState(0);
  const sample = samples[current]!;
  const text = page(sample),
    name = sample.title + ".html";
  return (
    <Modal title="从设计样稿开始" close={close}>
      <div className="sampleGrid">
        {samples.map((s, i) => (
          <button key={s.title} aria-pressed={current === i} onClick={() => select(i)}>
            <div inert className="sampleArt">
              <StaticPage html={page(s)} />
            </div>
            <div>
              <strong>{s.title}</strong>
              {current === i && <Check size={16} />}
            </div>
            <small>{s.kind}</small>
          </button>
        ))}
      </div>
      <p>{sample.brief}</p>
      <div className="sampleActions">
        <Button
          size="sm"
          onClick={() => {
            close();
            draft(
              "参考附件的视觉风格，制作一份独立 HTML 网页。" +
                sample.brief +
                "请围绕主题重新组织内容和主视觉，替换样稿文案，保留可单独修改的文字。检查手机与桌面的排版、文字对比度和交互。\n我的主题和受众：",
              new File([text], name, { type: "text/html" }),
            );
          }}
        >
          <MessageSquarePlus />用 AI 改编
        </Button>
        <Button
          size="sm"
          material="tinted"
          className="ccInvite bg-fg text-panel"
          onClick={() => {
            close();
            share({ inline: true, name, text });
          }}
        >
          使用样稿
          <ArrowUpRight />
        </Button>
      </div>
    </Modal>
  );
}

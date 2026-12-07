/// <reference types="vite/client" />
import { WorkPreview } from '../components/WorkPreview';
import map from './river-walk.png?inline';
import type { Piece } from './model';

const escape = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
export function Preview({ piece }: { piece: Piece }) {
  if (piece.kind === '图片') return <figure><img src={map} alt="北岸步行路线，依次经过旧码头、石桥和河口花园" /><figcaption>{piece.notes.join(' · ')}</figcaption></figure>;
  if (piece.kind === '手记') return <WorkPreview text={piece.notes.join('\n\n')} />;
  const html = `<!doctype html><style>*{box-sizing:border-box}body{margin:0;color:#283d37;background:#fffdf6;font:15px/1.55 -apple-system,sans-serif;overflow-wrap:anywhere}header,section{padding:16px 6%}h1{font:600 clamp(24px,5vw,44px)/1.2 Georgia,serif;margin:4px 0 12px}p{margin:8px 0}img{display:block;width:100%;height:auto}summary{cursor:pointer;padding:8px 0}details+details{border-top:1px solid #d8d8cc}</style>
    <header>旧码头 → 石桥 → 河口花园</header><img src="${map}" alt="沿北岸的三个停靠点"><section>
    ${['旧码头｜从渡口出发','石桥｜在桥荫下歇脚','河口花园｜沿步道看日落'].map((stop, i) => `<details><summary>${i + 1}. ${stop.split('｜')[0]}</summary>${stop.split('｜')[1]}</details>`).join('')}
    ${piece.notes.map(note => `<p>${escape(note)}</p>`).join('')}</section>`;
  return <WorkPreview text={html} />;
}

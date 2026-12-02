/**
 * 把 Looseleaf 的手绘素材烘焙成静态文件，供线上 H5 使用。
 *
 *   node web/hosted/looseleaf/generate.ts          生成（覆盖 src/looseleaf/materials/）
 *   node web/hosted/looseleaf/generate.ts --check  只校验已提交的素材是否最新
 *
 * 约定：
 * - 颜色从 ../src/styles/tokens.css 的 `--ll-*` 读取并写死，所以改调色板后要重新生成。
 * - 墨线不依赖页面里的共享蒙版：细线直接去掉颗粒，印章和纸面道具把用到的颗粒蒙版内嵌进文件。
 * - 所有随机都来自固定 seed，重复生成的结果逐字节一致。
 * - 只依赖 Node 自带的类型擦除（Node >= 24.11），不需要安装依赖。
 */
import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

import { drawSkeleton } from "./upstream/lib/ink/art-draw.ts";
import { doodles } from "./upstream/lib/ink/art/doodles/index.ts";
import { icons, resolveIconName } from "./upstream/lib/ink/art/icons/index.ts";
import { mascot } from "./upstream/lib/ink/art/mascots/index.ts";
import { drawMascot } from "./upstream/lib/ink/art/mascot-draw.ts";
import { stamp } from "./upstream/lib/ink/art/rubber-stamp.ts";
import type { ArtDef } from "./upstream/lib/ink/art/types.ts";
import { Ink } from "./upstream/lib/ink/builder.ts";
import { inkFrame } from "./upstream/lib/ink/frame/cache.ts";
import { binderClip, tape } from "./upstream/lib/ink/paper/props.ts";
import { alertRecipe } from "./upstream/lib/ink/recipes/alert-ink.ts";
import { avatarRingRecipe } from "./upstream/lib/ink/recipes/avatar-ink.ts";
import { badgeRecipe } from "./upstream/lib/ink/recipes/badge-ink.ts";
import { bubbleRecipe } from "./upstream/lib/ink/recipes/bubble-ink.ts";
import { buttonRecipe } from "./upstream/lib/ink/recipes/button-ink.ts";
import { checkboxRecipe } from "./upstream/lib/ink/recipes/checkbox-ink.ts";
import { highlightRecipe } from "./upstream/lib/ink/recipes/highlight-ink.ts";
import { inputRecipe } from "./upstream/lib/ink/recipes/input-ink.ts";
import { strikeRecipe } from "./upstream/lib/ink/recipes/strike-ink.ts";
import { textareaRecipe } from "./upstream/lib/ink/recipes/textarea-ink.ts";
import { DEFAULT_KNOBS, INK_LAYER_ORDER, type InkLayerName, type Recipe } from "./upstream/lib/ink/recipes/index.ts";
import { toggleGroupRecipe } from "./upstream/lib/ink/recipes/toggle-group-ink.ts";
import { toggleRecipe } from "./upstream/lib/ink/recipes/toggle-ink.ts";
import { underlineRecipe } from "./upstream/lib/ink/recipes/underline-ink.ts";
import { RULER } from "./upstream/lib/ink/shapes.ts";
import { svgMaskDefs } from "./upstream/lib/ink/textures.ts";
import { GRAIN_TILES, type GrainMaskKind } from "./upstream/lib/ink/textures.generated.ts";
import {
  PAPER_CLOUD, PAPER_FIBRE, PAPER_LINEN, PAPER_RELIEF, PAPER_SLIP, type PaperTile,
} from "./upstream/lib/ink/textures-paper.generated.ts";
import { TYPOGRAPHY_QUOTE_BAR, TYPOGRAPHY_TABLE_HEAD, TYPOGRAPHY_TABLE_RULE } from "./upstream/lib/ink/typography-tiles.generated.ts";

interface Drawn {
  svg: string;
  w: number;
  h: number;
  pad: number;
}

interface InlineArt {
  viewBox: string;
  body: string;
}

const here = fileURLToPath(new URL(".", import.meta.url));
const outDir = join(here, "../src/looseleaf/materials");
const checkOnly = process.argv.includes("--check");

/* ---------------------------------- 令牌 ---------------------------------- */

function readTokens(): Record<string, string> {
  const css = readFileSync(join(here, "../src/styles/tokens.css"), "utf8");
  const start = css.indexOf(":root {");
  if (start < 0) throw new Error("tokens.css 里找不到 :root");
  const block = css.slice(start, css.indexOf("\n}", start));
  const found: Record<string, string> = {};
  for (const m of block.matchAll(/--ll-([a-z0-9-]+):\s*([^;]+);/g)) found[m[1]!] = m[2]!.trim();
  return found;
}
const tokens = readTokens();

/** 把 `var(--ll-*)` 换成固定取值，让素材不依赖页面。 */
function resolveVars(markup: string): string {
  const resolved = markup.replace(/var\(--ll-([a-z0-9-]+)\)/g, (_all, name: string) => {
    if (name === "blend") return "multiply";
    if (name === "shade") return tokens.shade!;
    const value = tokens[name];
    if (value === undefined) throw new Error(`tokens.css 缺少 --ll-${name}`);
    if (value.includes("var(") || value.includes("url(")) throw new Error(`--ll-${name} 不是固定取值，无法烘焙`);
    return value;
  });
  if (resolved.includes("var(--ll-")) throw new Error(`仍有未解析的变量：${resolved.match(/var\(--ll-[a-z-]+\)/)?.[0]}`);
  return resolved;
}

/* --------------------------------- 输出工具 -------------------------------- */

const written = new Set<string>();

function write(rel: string, data: string | Uint8Array): void {
  const file = join(outDir, rel);
  const next = Buffer.from(data);
  if (checkOnly) {
    const current = exists(file) ? readFileSync(file) : null;
    if (!current || !current.equals(next)) {
      throw new Error(`素材过期：${relative(outDir, file)}，请运行 node web/hosted/looseleaf/generate.ts`);
    }
    return;
  }
  mkdirSync(file.slice(0, file.lastIndexOf("/")), { recursive: true });
  writeFileSync(file, next);
  written.add(rel);
}

const exists = (file: string) => statSync(file, { throwIfNoEntry: false })?.isFile() === true;

/** 删除不再由本脚本产出的旧素材。 */
function prune(): void {
  const walk = (dir: string, base = "") => {
    if (!statSync(dir, { throwIfNoEntry: false })) return;
    for (const entry of readdirSync(dir)) {
      const rel = base ? `${base}/${entry}` : entry;
      const full = join(dir, entry);
      if (statSync(full).isDirectory()) {
        walk(full, rel);
        if (readdirSync(full).length === 0) rmSync(full, { recursive: true });
      } else if (!written.has(rel)) {
        rmSync(full);
      }
    }
  };
  walk(outDir);
}

const stripGrain = (markup: string) => markup.replace(/ mask="url\(#[^)]+\)"/g, "");

/** 把这段图形用到的颗粒蒙版连同贴图一起放进文件。 */
function embedGrain(markup: string, w: number, h: number, pad: number): string {
  const kinds = [...new Set([...markup.matchAll(/url\(#ll-(felt|marker|graphite|waxy|stamp)(?:-\d)?\)/g)].map((m) => m[1]!))] as GrainMaskKind[];
  if (!kinds.length) return markup;
  const margin = 32;
  const defs = svgMaskDefs({ kinds, region: { x: -pad - margin, y: -pad - margin, width: w + 2 * pad + 2 * margin, height: h + 2 * pad + 2 * margin } });
  return `<defs>${defs}</defs>${markup}`;
}

function doc(w: number, h: number, pad: number, inner: string): string {
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${w + 2 * pad}" height="${h + 2 * pad}" viewBox="${-pad} ${-pad} ${w + 2 * pad} ${h + 2 * pad}">${inner}</svg>\n`;
}

/** 固定尺寸的图形：写成独立文件。 */
function sheet(name: string, result: Drawn, o: { grain?: boolean; post?: (markup: string) => string } = {}): void {
  let inner = result.svg;
  if (o.post) inner = o.post(inner);
  inner = o.grain ? embedGrain(inner, result.w, result.h, result.pad) : stripGrain(inner);
  write(`${name}.svg`, doc(result.w, result.h, result.pad, resolveVars(inner)));
}

/** 内联到页面里的图形：只导出路径，颜色跟随 currentColor。 */
function inline(result: Drawn): InlineArt {
  return {
    viewBox: `${-result.pad} ${-result.pad} ${result.w + 2 * result.pad} ${result.h + 2 * result.pad}`,
    body: resolveVars(stripGrain(result.svg)),
  };
}

/** 删除带某个 data-part 的组（连同嵌套的子组）。 */
function removeGroup(markup: string, part: string): string {
  const at = markup.indexOf(`<g data-part="${part}"`);
  if (at < 0) return markup;
  let depth = 0;
  let i = at;
  for (;;) {
    const open = markup.indexOf("<g", i);
    const close = markup.indexOf("</g>", i);
    if (close < 0) return markup;
    if (open >= 0 && open < close) {
      depth++;
      i = open + 2;
    } else {
      depth--;
      i = close + 4;
      if (depth === 0) return markup.slice(0, at) + markup.slice(i);
    }
  }
}

/* --------------------------------- 墨线框 ---------------------------------- */

interface FrameSpec<P> {
  name: string;
  recipe: Recipe<P>;
  params: P;
  /** 画的时候的盒子尺寸；页面按九宫格或三段伸缩到实际大小。 */
  box: [number, number];
  /** 同一规格用几个 seed 各出一份，供页面轮换。 */
  seeds?: number;
  /** 图形四周留白，默认取配方自带值。 */
  pad?: number;
  /** 状态名 → 该状态叠放的图层（按 rest → focus 的顺序合成）。 */
  states: Record<string, readonly InkLayerName[]>;
  post?: (markup: string) => string;
}

function bake<P>(spec: FrameSpec<P>): void {
  const seeds = spec.seeds ?? 1;
  const pad = spec.pad ?? (typeof spec.recipe.pad === "number" ? spec.recipe.pad : 12);
  for (let i = 0; i < seeds; i++) {
    const frame = inkFrame(spec.recipe, {
      box: { w: spec.box[0], h: spec.box[1] },
      params: spec.params,
      seed: `${spec.name}:${i}`,
      tier: "lo",
      density: "comfortable",
      dir: "ltr",
      knobs: DEFAULT_KNOBS,
      pad,
      lazy: spec.recipe.lazy,
    });
    for (const [state, layers] of Object.entries(spec.states)) {
      const inner = INK_LAYER_ORDER.filter((layer) => layers.includes(layer)).map((layer) => frame.parts[layer] ?? "").join("");
      sheet(`frame/${spec.name}${seeds > 1 ? `-${i + 1}` : ""}-${state}`, {
        svg: spec.post ? spec.post(inner) : inner, w: spec.box[0], h: spec.box[1], pad,
      });
    }
  }
}

/* --------------------------------- 文字标记 -------------------------------- */

/** 一行文字上的标记贴图：26px 高，笔迹落在正中，页面按字号把它对到基线。 */
const MARK: [number, number] = [160, 26];
const markMetrics = (base: number) => ({ fs: 16, ch: 26, xh: 9, cap: 11, desc: 4, base, first: true, last: true, n: 1, animate: false });

// 参数形状由各个标记配方各自约束，这里只需要把它们原样交给配方。
// eslint-disable-next-line @typescript-eslint/no-explicit-any
function markTile(name: string, recipe: Recipe<any>, params: Record<string, unknown>, base: number): void {
  const frame = inkFrame(recipe, {
    box: { w: MARK[0], h: MARK[1] }, params: { ...markMetrics(base), ...params }, seed: name,
    tier: "lo", density: "comfortable", dir: "ltr", knobs: DEFAULT_KNOBS, pad: 6,
  });
  sheet(`mark/${name}`, { svg: frame.parts.rest ?? "", w: MARK[0], h: MARK[1], pad: 6 });
}

/* ---------------------------------- 图标 ---------------------------------- */

/** 只出样式里用到的图标。要新图标时先在这里加上，再重新生成。 */
const ICON_NAMES = ["arrow-left", "check", "chevron-down", "circle-check", "x"] as const;

/** 图标连同它的盒子尺寸（图形四周留了 pad 给笔画）。 */
function icon(name: string, px: number): { art: InlineArt; box: number; pad: number } {
  const id = resolveIconName(name);
  const def = (icons as Record<string, ArtDef>)[id];
  if (!def) throw new Error(`Looseleaf 没有图标 ${name}`);
  // 与上游 Icon 一致：20px 及以下的界面图标把笔尖加粗 12%。
  const nib = Math.min(3.4, Math.max(1.45, px * (def.nibK ?? 0.068)));
  const drawn = drawSkeleton(def, px, id, { tone: "ui", kind: "icon", nib: nib * 1.12 });
  return { art: inline(drawn), box: Math.round(drawn.w + 2 * drawn.pad), pad: drawn.pad };
}

/* --------------------------------- 主流程 ---------------------------------- */

function frames(): void {
  /* 对话气泡：他人用黑墨，自己用蓝墨。 */
  bake({ name: "bubble-other", recipe: bubbleRecipe, box: [160, 44], pad: 16, seeds: 4, params: { variant: "muted", tail: "start", pen: "ink" }, states: { rest: ["rest"] } });
  bake({ name: "bubble-self", recipe: bubbleRecipe, box: [160, 44], pad: 16, seeds: 4, params: { variant: "outline", tail: "end", pen: "you" }, states: { rest: ["rest"] } });

  /* 按钮：高度固定 44px，只横向伸展。焦点环单独一张，叠在任意按钮上。 */
  const button: [number, number] = [140, 44];
  const buttonStates = { rest: ["rest"], hover: ["rest", "hover"], pressed: ["rest", "pressed"] } as const;
  for (const variant of ["default", "outline", "destructive", "ghost"] as const) {
    const states = variant === "ghost" ? { rest: ["rest"], hover: ["rest", "hover"] } as const : buttonStates;
    bake({ name: `btn-${variant}`, recipe: buttonRecipe, box: button, params: { variant, size: "default" }, states });
    bake({ name: `btn-${variant}`, recipe: buttonRecipe, box: button, params: { variant, size: "default", disabled: true }, states: { disabled: ["disabled"] } });
  }
  // 「问 AI」的发送键用蓝墨：同一支笔，只换墨水。
  const you = tokens["ink-you"]!;
  bake({
    name: "btn-you", recipe: buttonRecipe, box: button, params: { variant: "default", size: "default" }, states: buttonStates,
    post: (markup) => markup.replaceAll(tokens.marker!, you),
  });
  bake({ name: "btn-focus", recipe: buttonRecipe, box: button, params: { variant: "outline", size: "default" }, states: { focus: ["focus"] } });

  /* 输入框与多行输入。 */
  bake({ name: "input", recipe: inputRecipe, box: [200, 44], params: {}, states: { rest: ["rest"], hover: ["rest", "hover"], focus: ["focus"] } });
  bake({ name: "input", recipe: inputRecipe, box: [200, 44], params: { disabled: true }, states: { disabled: ["disabled"] } });
  bake({ name: "textarea", recipe: textareaRecipe, box: [320, 88], params: {}, states: { rest: ["rest"], focus: ["focus"] } });

  /* 开关与技能标签：没打开时是一道墨线框，打开后被荧光笔擦过。 */
  bake({ name: "toggle", recipe: toggleRecipe, box: [96, 40], params: { variant: "outline" }, states: { rest: ["rest"], hover: ["rest", "hover"], pressed: ["rest", "pressed"] } });
  bake({ name: "toggle-on", recipe: toggleRecipe, box: [96, 40], seeds: 2, params: { variant: "default" }, states: { checked: ["checked"] } });
  // 分段控件里选中的那一段是连体的一员：只有荧光底，不再另描一圈墨线（外框已经有了）。
  bake({ name: "segment-on", recipe: toggleRecipe, box: [96, 40], params: { variant: "default", joined: true }, states: { checked: ["checked"] } });
  bake({ name: "toggle-chip", recipe: toggleRecipe, box: [72, 32], seeds: 3, params: { variant: "outline" }, states: { rest: ["rest"], hover: ["rest", "hover"], checked: ["checked"] } });
  bake({ name: "group", recipe: toggleGroupRecipe, box: [200, 40], params: { joined: true }, states: { rest: ["rest"] } });

  /* 小标签。 */
  bake({ name: "badge-outline", recipe: badgeRecipe, box: [56, 20], params: { variant: "outline", size: "sm" }, states: { rest: ["rest"] } });
  bake({ name: "badge-hi", recipe: badgeRecipe, box: [56, 20], params: { variant: "secondary", size: "sm" }, states: { rest: ["rest"] } });

  /* 提示条：去掉左上角的图标圈，CoCraft 的提示条不带图标。 */
  for (const tone of ["default", "destructive", "warning", "success"] as const) {
    bake({ name: `alert-${tone}`, recipe: alertRecipe, box: [240, 48], params: { tone }, states: { rest: ["rest"] }, post: (m) => removeGroup(m, "icon-mark") });
  }

  /* 头像的墨线圆环、勾选框。 */
  bake({ name: "avatar-ring", recipe: avatarRingRecipe, box: [32, 32], pad: 8, params: { ring: "ink" }, states: { rest: ["rest"] } });
  bake({ name: "check", recipe: checkboxRecipe, box: [18, 18], params: {}, states: { rest: ["rest"], checked: ["rest", "checked"] } });
}

function marks(): void {
  // 划掉：红铅笔。三个 seed 轮换，避免每条划线一模一样。
  for (const seed of [1, 2, 3]) markTile(`strike-red-${seed}`, strikeRecipe, { kind: "single", tone: "red", weight: "regular" }, 18);
  markTile("underline-blue", underlineRecipe, { kind: "single", tone: "blue", weight: "regular" }, 10);
  markTile("highlight-yellow", highlightRecipe, { tone: "yellow" }, 16);
}

function props(): void {
  sheet("prop/tape-masking", tape("cocraft:tape:masking", { kind: "masking", length: 64, height: 20 }), { grain: true });
  sheet("prop/tape-washi-stripes", tape("cocraft:tape:stripes", { kind: "washi-stripes", length: 64, height: 20 }), { grain: true });
  sheet("prop/tape-washi-dots", tape("cocraft:tape:dots", { kind: "washi-dots", length: 64, height: 20, color: "sky" }), { grain: true });
  sheet("prop/clip-binder", binderClip("cocraft:clip:binder", { width: 52 }), { grain: true });
}

function stamps(): void {
  // 章面只画框；中文由页面上的文字层叠在中间（引擎的铅字只有拉丁字形）。
  // 磨损的颗粒不内嵌：每个章面文件都带一份贴图会有 40KB，页面用一份共享的贴图
  // 同时遮罩章面和文字（见 common.css 的 .ll-stamp）。
  // 偶尔一张「重影」：像章没有压实，和上游 StampSurface 一样大约五次里出现一次。
  const one = (name: string, ink: "red" | "ink-you" | "green", seed: number, ghost = false) =>
    sheet(`prop/${name}`, stamp("", "rect", { ink, w: 160, h: 56, tilt: 0, ghost, seed }));
  one("stamp-red-1", "red", 11);
  one("stamp-red-2", "red", 23);
  one("stamp-red-3", "red", 37);
  one("stamp-red-ghost", "red", 41, true);
  one("stamp-green-1", "green", 53);
  one("stamp-green-2", "green", 67);
  one("stamp-green-ghost", "green", 71, true);
  one("stamp-blue-1", "ink-you", 83);
  one("stamp-blue-2", "ink-you", 97);
}

function iconSheets(): void {
  /* 图标不进脚本包：每个图标是一张黑色剪影，页面用 mask-image 取形状、background-color 取颜色。 */
  // URL 直接写在 mask-image 里而不是自定义属性里：自定义属性里的相对地址不保证相对于本文件解析。
  const css: string[] = ["/* 由 web/hosted/looseleaf/generate.ts 生成，不要手改。 */", ""];
  for (const name of ICON_NAMES) {
    const vars: string[] = [];
    const rules: string[] = [];
    // 20px 给按钮，16px 给正文行内；小一号的笔画更细，不是把大图缩小。
    for (const [px, suffix, scope] of [[20, "", ".ll-icon"], [16, "-small", ".ll-icon.ll-icon--inline"]] as const) {
      const { art, box, pad } = icon(name, px);
      const [, , width, height] = art.viewBox.split(" ");
      write(`icon/${name}-${px}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="${art.viewBox}">${art.body}</svg>\n`);
      vars.push(`--ll-icon${suffix}-box: ${box}px`, `--ll-icon${suffix}-pad: ${pad}px`);
      rules.push(`${scope}.ll-icon--${name} { -webkit-mask-image: url("./icon/${name}-${px}.svg"); mask-image: url("./icon/${name}-${px}.svg"); }`);
    }
    css.push(`.ll-icon--${name} { ${vars.join("; ")}; }`, ...rules);
  }
  write("icons.css", `${css.join("\n")}\n`);
}

/** 吉祥物是一截铅笔，只出样式里用到的姿态和尺寸：大号的用在空状态，小号的嵌在一行字前面。 */
const MASCOTS: [pose: string, px: number, use: string][] = [
  ["wave", 88, "空房间"],
  ["shrug", 88, "被移出房间、加载失败"],
  ["peek", 88, "还没选房间"],
  ["oops", 40, "AI 回复失败"],
  ["think", 40, "加载中"],
];

function pictures(): void {
  // 「画多大就用多大号的笔」：每个尺寸单独画一遍，页面用 background 引用。
  for (const [pose, px] of MASCOTS) {
    const def = (mascot as Record<string, ArtDef>)[pose];
    if (!def) throw new Error(`Looseleaf 没有吉祥物姿态 ${pose}`);
    sheet(`mascot/${pose}-${px}`, drawMascot(def, px, pose, { idPrefix: `ll-m-${pose}-${px}` }));
  }
  const pencil = (doodles as Record<string, ArtDef>)["pencil"];
  if (!pencil) throw new Error("Looseleaf 没有涂鸦 pencil");
  sheet("doodle/pencil-64", drawSkeleton(pencil, 64, "cocraft:pencil:64", { tone: "doodle", kind: "doodle" }));
  sheet("doodle/pencil-28", drawSkeleton(pencil, 28, "cocraft:pencil:28", { tone: "doodle", kind: "doodle" }));
}

function textures(): void {
  const png = (tile: { uri: string }, file: string) =>
    write(file, Buffer.from(tile.uri.slice(tile.uri.indexOf("base64,") + 7), "base64"));
  const paper: [PaperTile, string][] = [[PAPER_RELIEF, "relief"], [PAPER_SLIP, "slip"], [PAPER_FIBRE, "fibre"], [PAPER_CLOUD, "cloud"], [PAPER_LINEN, "linen"]];
  for (const [tile, name] of paper) png(tile, `tex-${name}.png`);
  png(GRAIN_TILES.stamp, "grain-stamp.png");
}

function rules(): void {
  // 排版用的手绘线：正文分隔线、引用竖线、表格线。上游本来就是预先生成、按宽度拉伸的贴图。
  const tile = (url: string, name: string) => {
    const m = /^url\("data:image\/svg\+xml,(.*)"\)$/s.exec(url);
    if (!m) throw new Error(`无法解析排版贴图 ${name}`);
    // 上游把这些线当遮罩用，所以是黑色。这里顺手烘成铅笔灰，直接当图片用也是铅笔色。
    const svg = resolveVars(decodeURIComponent(m[1]!)).trim().replaceAll(/fill='(?:black|#000)'/g, `fill='${tokens["pencil-mark"]}'`);
    write(`rule/${name}.svg`, `${svg}\n`);
  };
  tile(TYPOGRAPHY_QUOTE_BAR[0]!, "quote-a");
  tile(TYPOGRAPHY_TABLE_RULE, "table");
  tile(TYPOGRAPHY_TABLE_HEAD, "table-head");

  // 可变色墨线框的边：页面用 mask-image 拼框或画分隔线，颜色取自 CSS 变量。这也是上游列表项的做法。
  // 横线出三个 seed 轮换，竖线只用一个。
  const EDGE = 96;
  const TH = 5;
  for (const [vertical, seeds] of [[false, 3], [true, 1]] as const) {
    for (let f = 0; f < seeds; f++) {
      const w = vertical ? TH : EDGE;
      const h = vertical ? EDGE : TH;
      const c = TH / 2;
      const ends: [number, number][] = vertical ? [[c, -16], [c, EDGE + 16]] : [[-16, c], [EDGE + 16, c]];
      const ink = new Ink(`cocraft:edge:${f}:${vertical ? "v" : "h"}`, { tier: "lo", grain: false });
      ink.layer("rest", () => ink.stroke(ends, "pencil", { ...RULER, color: "current", width: 0.95, simple: true }));
      const body = ink.toSvg({ w, h, pad: 0 }).svg.replaceAll("currentColor", "#000");
      write(`edge/edge-${vertical ? "v" : "h"}-${f + 1}.svg`, `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" preserveAspectRatio="none">${body}</svg>\n`);
    }
  }
}

function generate(): void {
  frames();
  marks();
  props();
  stamps();
  iconSheets();
  pictures();
  textures();
  rules();
}

generate();

if (checkOnly) {
  console.log("素材已是最新。");
} else {
  prune();
  const bytes = readdirSync(outDir, { recursive: true })
    .map((entry) => statSync(join(outDir, String(entry))))
    .filter((info) => info.isFile())
    .reduce((sum, info) => sum + info.size, 0);
  console.log(`已生成 ${written.size} 个文件，共 ${(bytes / 1024).toFixed(0)} KB，位于 ${relative(process.cwd(), outDir)}/`);
}

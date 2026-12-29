import { CanvasDotGlow } from "../../vendor/open-vetta/CanvasDotGlow.tsx";
import "../../vendor/open-vetta/dots.css";
import {
  byCanvasOrder,
  devices,
  layoutGrid,
  zoomAround,
  fitViewport,
  wheelZoomFactor,
  inverseScale,
} from "../../vendor/open-vetta/canvas.ts";

import { CraftMark } from "../components/CraftMark.tsx";
import { roomFile } from "./RoomFile.tsx";
import { RoomImage, FileView } from "./FileView.tsx";
import "./canvas.css";
import { WebPage } from "./WebPage.tsx";
import { Markdown } from "../components/Markdown.tsx";
import { useRef, useState, useEffect, useLayoutEffect, useMemo, type CSSProperties } from "react";
import {
  Maximize,
  Minus,
  Plus,
  Paperclip,
  StickyNote,
  ChevronLeft,
  ChevronRight,
  Expand,
  MousePointer2,
  Play,
  Sparkles,
  Scaling,
  Ellipsis,
  Download,
  Pencil,
  MessageSquarePlus,
  Hand,
  LayoutGrid,
  Undo2,
  Redo2,
  Monitor,
  Smartphone,
  Tablet,
  Watch,
  Scan,
  X,
} from "lucide-react";
import type { SessionFileKind } from "@cocraft/protocol";
import { request, sendJson } from "../api.ts";

import { Pane, Icon } from "./glass.tsx";
export type Item = {
  id: string;
  author: string;
  body: string;
  title: string;
  kind: SessionFileKind | null;
  x: number;
  y: number;
  version: number;
  onCanvas: boolean;
  createdAt: string;
};
export type Controls = { allowed: (item: Item) => boolean; manage: (item: Item) => void };
export type Room = {
  sessionId?: string | null;
  id: string;
  name: string;
  ownerId: string;
  revision: number;
  people: { id: string; name: string }[];
  cards: Item[];
  messages: Item[];
};
export const route = (room: Room, i: Item) => "/rooms/" + room.id + "/items/" + i.id;
export function Thumbnail({
  item,
  url,
  running = false,
}: {
  item: Item;
  url: string;
  running?: boolean;
}) {
  const { type } = roomFile(item.kind, item.title);
  const ref = useRef<HTMLDivElement>(null);
  const [visible, toggle] = useState(false);
  useEffect(() => {
    const observer = new IntersectionObserver(([entry]) => toggle(!!entry?.isIntersecting), {
      rootMargin: "180px",
    });
    observer.observe(ref.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div ref={ref} className="ccThumb" data-format={type} inert={!running}>
      {(type === "note" || type === "slide") && (
        <svg
          className="ccContours"
          viewBox="0 0 420 230"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.3"
          aria-hidden="true"
        >
          {Array.from({ length: 22 }, (_, i) => (
            <path
              key={i}
              d={`M 0 ${194 + i * 3} C 165 ${245 - i * 5} 120 ${14 + i * 8} 270 ${62 + i * 4} S 380 ${30 + i * 6} 430 ${9 + i * 5}`}
            />
          ))}
        </svg>
      )}
      {(visible || running) &&
        (!item.kind ? (
          <Markdown text={item.body.slice(0, 2400)} />
        ) : type === "image" ? (
          <RoomImage src={url} alt="" />
        ) : item.kind === "html" ? (
          <WebPage url={url} inlineRun={running} />
        ) : (
          <FileView thumbnail format={type} url={url} />
        ))}
    </div>
  );
}
// Preserve the shared room coordinate system while rendering at document scale.
const scale = 2;
const cardWidth = 568,
  cardHeight = 416;
type Layout = { grid: boolean; sizes: Record<string, number> };
const initial: Layout = { grid: false, sizes: {} };
const deviceNames = ["桌面", "手机", "平板", "手表"];
function frame(item: Item, layout: Layout) {
  const { type } = roomFile(item.kind, item.title);
  const preset = devices[layout.sizes[item.id] ?? 0] ?? devices[0];
  const factor =
    preset.width === 1440
      ? cardWidth / 1440
      : preset.width === 820
        ? 0.36
        : preset.width === 208
          ? 0.75
          : 0.5;
  const width =
    type === "web"
      ? preset.width * factor
      : type === "note"
        ? 352
        : ["word", "pdf", "text", "markdown"].includes(type)
          ? 302
          : type === "image"
            ? 470
            : cardWidth;
  const height =
    type === "web"
      ? preset.height * factor
      : type === "note"
        ? 360
        : type === "slide"
          ? 370
          : cardHeight;
  return {
    id: item.id,
    width,
    height,
    preset,
    factor,
    x: item.x * scale + (cardWidth - width) / 2,
    y: item.y * scale + (cardHeight - height) / 2,
  };
}
export function Board({
  controls,
  obscured,
  edit,
  reuse,
  room,
  floating,
  show,
  note,
  gallery,
  upload,
  refresh,
  fail,
  focus,
  author,
}: {
  edit: (item: Item) => void;
  reuse: (text: string, file?: File) => void;
  room: Room;
  floating: boolean;
  controls: Controls;
  obscured: boolean;
  show: (i: Item, run?: boolean) => void;
  note: () => void;
  gallery: () => void;
  upload: () => void;
  refresh: () => void;
  fail: (e: unknown) => void;
  focus?: Item;
  author: (id: string) => string;
}) {
  const root = useRef<HTMLDivElement>(null);
  const [view, pan] = useState({ x: 0, y: 0, z: 1, center: 0 }),
    [drag, move] = useState<Item>();
  const gesture = useRef<{
    x: number;
    y: number;
    item?: Item;
    view: typeof view;
    moved: boolean;
  } | null>(null);
  const [hand, setHand] = useState(false);
  const [playing, play] = useState<{ id: string; version: number }>();
  const [history, setHistory] = useState({
    past: [] as Layout[],
    layout: initial,
    future: [] as Layout[],
  });
  const { past, layout, future } = history;
  function arrange(next: Layout) {
    setHistory({ past: [...past.slice(-29), layout], layout: next, future: [] });
  }
  const cards = useMemo(
    () => room.cards.filter((i) => i.onCanvas).sort(byCanvasOrder),
    [room.cards],
  );
  const frames = useMemo(() => {
    const list = cards.map((i) => frame(i, layout));
    const placements = layout.grid
      ? layoutGrid(
          list,
          {
            columns: Math.ceil(Math.sqrt(cards.length * 1.35)),
            gapX: 60,
            gapY: 100,
            order: list.map((f) => f.id),
          },
          { x: 0, y: 0 },
        )
      : undefined;
    return new Map(list.map((f) => [f.id, { ...f, ...placements?.get(f.id) }]));
  }, [layout, cards]);
  const [selected, select] = useState<string>();
  const active = cards.find((c) => c.id === selected);
  const running =
    !obscured && !!active && playing?.id === active.id && playing.version === active.version;
  useEffect(() => {
    if (!running) play(undefined);
  }, [running]);
  function focusFrame(item: Item) {
    return frames.get(item.id)!;
  }
  function focusItem(item: Item) {
    select(item.id);
    fit([item]);
    manual.current = true;
  }
  function activate(item: Item) {
    if (selected === item.id) show(item);
    else select(item.id);
  }
  const manual = useRef(false);
  function bounds(r: HTMLElement) {
    const dock = r.parentElement?.querySelector<HTMLElement>(".ccFloat");
    const above = dock ? 112 : 92,
      below = dock ? dock.offsetHeight + 90 : 78;
    return { above, below };
  }
  function reframe() {
    if (!manual.current) {
      fit();
      return;
    }
    const { above, below } = bounds(root.current!);
    const center = (above - below) / 2;
    pan((v) => ({ ...v, center, y: v.y - v.center + center }));
  }
  function fit(items = cards) {
    manual.current = false;
    const r = root.current!;
    if (!items.length) return pan({ x: 0, y: 0, z: 1, center: 0 });
    const rects = items.map(focusFrame);
    const x = Math.min(...rects.map((f) => f.x)),
      y = Math.min(...rects.map((f) => f.y));
    const width = Math.max(...rects.map((f) => f.x + f.width)) - x;
    const height = Math.max(...rects.map((f) => f.y + f.height)) - y;
    const { above, below } = bounds(r);
    const size = { width: r.clientWidth, height: Math.max(80, r.clientHeight - above - below) };
    const fitted = fitViewport({ x, y, width, height }, size, 18, items.length === 1 ? 1.8 : 1.25);
    if (!fitted) return;
    const center = (above - below) / 2;
    pan({
      x: fitted.x - size.width / 2,
      y: fitted.y - size.height / 2 + center,
      z: fitted.zoom,
      center,
    });
  }
  useLayoutEffect(() => {
    if (cards.length) fit(cards);
  }, [layout]);
  const initialized = useRef(0);
  const previousLayout = useRef(floating);
  useEffect(() => {
    if (
      cards.length &&
      (!initialized.current ||
        previousLayout.current !== floating ||
        cards.length !== initialized.current)
    ) {
      previousLayout.current = floating;
      if (!initialized.current || cards.length !== initialized.current) fit();
      else reframe();
    }
    initialized.current = cards.length;
  }, [cards.length, floating]);
  useEffect(() => {
    if (focus) {
      focusItem(focus);
    }
  }, [focus]);
  useEffect(() => {
    const node = root.current!;
    const dock = node.parentElement?.querySelector<HTMLElement>(".ccFloat");
    const dimensions = () => [node.clientWidth, node.clientHeight, dock?.offsetHeight].join("/");
    let size = dimensions();
    const observer = new ResizeObserver(() => {
      if (size !== dimensions()) {
        size = dimensions();
        reframe();
      }
    });
    observer.observe(node);
    if (dock) observer.observe(dock);
    return () => observer.disconnect();
  }, [cards, floating]);
  // Derive the current card from the viewport, so panning also updates navigation.
  const distance = (i: Item) =>
    Math.hypot(
      view.x + (focusFrame(i).x + focusFrame(i).width / 2) * view.z,
      view.y - view.center + (focusFrame(i).y + focusFrame(i).height / 2) * view.z,
    );
  const current = cards.reduce((best, i, index) => {
    // When two cards share the center, keep the one just published or located.
    const delta = distance(i) - distance(cards[best]!);
    return Math.abs(delta) < 0.5 ? (i.id === focus?.id ? index : best) : delta < 0 ? index : best;
  }, 0);
  function step(by: number, keyboard = false) {
    const offset = active ? cards.indexOf(active) : current;
    const next = cards[(offset + by + cards.length) % cards.length]!;
    focusItem(next);
    if (keyboard)
      root.current
        ?.querySelector<HTMLElement>(`[data-card="${CSS.escape(next.id)}"] .ccCardHit`)
        ?.focus({ preventScroll: true });
  }
  function zoom(factor: number, x = 0, y?: number) {
    manual.current = true;
    pan((v) => {
      const next = zoomAround({ ...v, zoom: v.z }, v.z * factor, x, y ?? v.center);
      return { x: next.x, y: next.y, z: next.zoom, center: v.center };
    });
  }
  const world = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const node = world.current!;
    function wheel(e: WheelEvent) {
      if (!node.querySelector("[data-card]")) return;
      e.preventDefault();
      const box = node.getBoundingClientRect();
      if (e.ctrlKey || e.metaKey)
        zoom(
          wheelZoomFactor(e.deltaY),
          e.clientX - box.left - box.width / 2,
          e.clientY - box.top - box.height / 2,
        );
      else {
        manual.current = true;
        pan((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
      }
    }
    node.addEventListener("wheel", wheel, { passive: false });
    return () => node.removeEventListener("wheel", wheel);
  }, []);
  const [attaching, attach] = useState(false);
  async function ask(item: Item) {
    attach(true);
    try {
      const response = await fetch(route(room, item));
      if (!response.ok) throw new Error("读取画框失败");
      const source = new File(
        [await response.blob()],
        /\.html?$/i.test(item.title) ? item.title : item.title + ".html",
        { type: "text/html" },
      );
      if (root.current) reuse("请修改附件《" + item.title + "》，保留其他内容。修改要求：", source);
    } catch (e) {
      fail(e);
    } finally {
      attach(false);
    }
  }
  const selectedFrame = active && focusFrame(active);
  const centerX = selectedFrame ? view.x + (selectedFrame.x + selectedFrame.width / 2) * view.z : 0;
  const topY = selectedFrame ? view.y + selectedFrame.y * view.z : 0;

  return (
    <div
      className="ccBoard"
      data-hand={hand || undefined}
      data-arranged={layout.grid || undefined}
      ref={root}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          const menu = e.currentTarget.querySelector<HTMLDetailsElement>("details[open]");
          if (menu) {
            menu.open = false;
            menu.querySelector("summary")?.focus();
            e.stopPropagation();
            return;
          }
          select(undefined);
          e.stopPropagation();
        }
        if (
          e.target instanceof Element &&
          e.target.closest(".ccCardHit") &&
          ["ArrowLeft", "ArrowRight"].includes(e.key)
        ) {
          e.preventDefault();
          step(e.key === "ArrowLeft" ? -1 : 1, true);
        }
      }}
    >
      <div
        className={
          "ccWorld vetd-canvas-bg" +
          (drag ? " vetd-dragging" : "") +
          (running ? " vetd-interacting" : "")
        }
        ref={world}
        onPointerDown={(e) => {
          if (e.button !== 0 || (e.target as HTMLElement).closest("button")) return;
          const target = (e.target as HTMLElement).closest<HTMLElement>("[data-card]");
          const item = hand ? undefined : cards.find((c) => c.id === target?.dataset.card);
          gesture.current = { x: e.clientX, y: e.clientY, item, view, moved: false };
          e.currentTarget.setPointerCapture(e.pointerId);
        }}
        onPointerMove={(e) => {
          const g = gesture.current;
          if (!g) return;
          const x = e.clientX - g.x,
            y = e.clientY - g.y;
          if (!g.moved && Math.hypot(x, y) < 5) return;
          g.moved = true;
          if (g.item && !layout.grid)
            move({
              ...g.item,
              x: Math.round(g.item.x + x / (g.view.z * scale)),
              y: Math.round(g.item.y + y / (g.view.z * scale)),
            });
          else {
            manual.current = true;
            pan({ ...g.view, x: g.view.x + x, y: g.view.y + y });
          }
        }}
        onPointerCancel={() => {
          gesture.current = null;
          move(undefined);
        }}
        onPointerUp={async () => {
          const g = gesture.current;
          gesture.current = null;
          if (!g?.item) {
            if (g && !g.moved) select(undefined);
            return;
          }
          if (!g.moved) {
            activate(g.item);
            return;
          }
          if (!drag || layout.grid) return;
          select(drag.id);
          try {
            await request(
              route(room, drag),
              sendJson("PATCH", { x: drag.x, y: drag.y, version: drag.version }),
            );
          } catch (e) {
            fail(e);
          } finally {
            await refresh();
            move(undefined);
          }
        }}
      >
        <CanvasDotGlow />
        {!cards.length ? (
          <div className="ccBlank">
            <CraftMark className="ccCanvasMark" size={64} />
            <h2>共享画布</h2>
            <p>画布全员可见，AI 对话仅自己可见。</p>
            <div className="ccCanvasStart">
              <button className="sampleStart" onClick={gallery}>
                从样稿开始
              </button>
              <button onClick={note}>
                <StickyNote />
                写便签
              </button>
              <button onClick={upload}>
                <Paperclip />
                上传到画布
              </button>
            </div>
          </div>
        ) : (
          <div
            className="ccPlane"
            data-compact={view.z < 0.76 || undefined}
            style={{
              transform: "translate(" + view.x + "px," + view.y + "px) scale(" + view.z + ")",
            }}
          >
            {cards.map((c) => {
              const i = drag?.id === c.id ? drag : c;
              const { type } = roomFile(i.kind, i.title);
              const { width, height, x, y, preset, factor } =
                drag === i ? frame(i, layout) : focusFrame(i);
              const live = running && i.id === selected;
              const radius = "radius" in preset ? preset.radius : 12;
              return (
                <div
                  key={i.id}
                  onContextMenu={(e) => {
                    if (controls.allowed(i)) {
                      e.preventDefault();
                      controls.manage(i);
                    }
                  }}
                  style={
                    {
                      width,
                      height,
                      left: x,
                      top: y,
                      "--frame-scale": factor,
                      "--frame-radius": radius * factor + "px",
                      "--label-scale": Math.min(inverseScale(view.z), width / 86),
                      zIndex: i === drag ? 3 : selected === i.id ? 2 : 1,
                    } as CSSProperties
                  }
                  onFocus={(e) => {
                    if (!e.target.matches(":focus-visible") || !root.current) return;
                    const frame = root.current.getBoundingClientRect();
                    const card = e.currentTarget.getBoundingClientRect();
                    if (
                      card.left < frame.left ||
                      card.right > frame.right ||
                      card.top < frame.top ||
                      card.bottom > frame.bottom + Math.min(0, view.center * 2)
                    )
                      fit([i]);
                  }}
                  data-card={i.id}
                  data-playing={live || undefined}
                  data-selected={selected === i.id || undefined}
                  data-format={type}
                  data-moving={i === drag || undefined}
                >
                  <div
                    className="ccCardHit"
                    role={live ? "group" : "button"}
                    tabIndex={0}
                    aria-label={i.title}
                    aria-pressed={live ? undefined : selected === i.id}
                    onKeyDown={(e) => {
                      if (e.key === " " || e.key === "Enter") {
                        e.preventDefault();
                        if (e.key === "Enter") show(i);
                        else select(i.id);
                      }
                    }}
                  >
                    <div className="ccCaption" title={i.title + " · " + author(i.author)}>
                      <b>{i.title}</b>
                    </div>
                    <div className="ccSurface">
                      <Thumbnail key={i.version} item={i} url={route(room, i)} running={live} />
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
      {!!cards.length && (
        <div className="boardModes" data-floating={floating}>
          <button
            aria-pressed={!running}
            onClick={() => {
              if (running) {
                play(undefined);
                fit();
              }
            }}
          >
            设计
          </button>
          <button
            aria-pressed={running}
            disabled={active ? active.kind !== "html" : !cards.some((i) => i.kind === "html")}
            onClick={() => {
              const target =
                active?.kind === "html"
                  ? active
                  : cards[current]?.kind === "html"
                    ? cards[current]
                    : cards.find((c) => c.kind === "html");
              if (target && !running) {
                setHand(false);
                focusItem(target);
                play({ id: target.id, version: target.version });
              }
            }}
          >
            交互
          </button>
        </div>
      )}
      {active && !drag && !running && (
        <div
          className="frameActions"
          onPointerDown={(e) => {
            if ((e.target as Element).closest(".frameMenu button,.frameMenu a")) e.preventDefault();
          }}
          key={active.id}
          style={{ "--frame-x": centerX + "px", "--frame-y": topY + "px" } as CSSProperties}
          role="toolbar"
          aria-label={"已选 " + active.title}
          data-offset={floating}
        >
          {active.kind === "html" && (
            <button className="askFrame" disabled={attaching} onClick={() => ask(active)}>
              <Sparkles />
              {attaching ? "读取中" : "让 AI 改"}
            </button>
          )}
          <button
            title={active.kind === "html" ? "打开设计" : "打开预览"}
            aria-label={active.kind === "html" ? "打开设计" : "打开预览"}
            onClick={() => show(active)}
          >
            {active.kind === "html" ? <MousePointer2 /> : <Expand />}
          </button>
          {active.kind === "html" && (
            <>
              <details
                onBlur={(e) => {
                  if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
                }}
              >
                <summary aria-label="画框尺寸" title="画框尺寸">
                  <Scaling />
                  {selectedFrame?.preset.width} × {selectedFrame?.preset.height}
                </summary>
                <div
                  className="frameMenu"
                  onClick={(e) => {
                    e.currentTarget.closest("details")!.open = false;
                  }}
                >
                  {[Monitor, Smartphone, Tablet, Watch].map((Icon, n) => (
                    <button
                      key={n}
                      aria-label={deviceNames[n] + "画框"}
                      title={
                        deviceNames[n] + " · " + devices[n]!.width + " × " + devices[n]!.height
                      }
                      aria-pressed={(layout.sizes[active.id] ?? 0) === n}
                      onClick={() => {
                        if ((layout.sizes[active.id] ?? 0) !== n)
                          arrange({ ...layout, sizes: { ...layout.sizes, [active.id]: n } });
                      }}
                    >
                      <Icon />
                      {deviceNames[n]}
                      <small>
                        {devices[n]!.width} × {devices[n]!.height}
                      </small>
                    </button>
                  ))}
                </div>
              </details>
            </>
          )}
          {!active.kind && (
            <button
              title="带入 AI 对话"
              aria-label="带入 AI 对话"
              onClick={() => reuse(active.body)}
            >
              <MessageSquarePlus />
              <span>带入对话</span>
            </button>
          )}
          <details
            className="frameOptions"
            onBlur={(e) => {
              if (!e.currentTarget.contains(e.relatedTarget)) e.currentTarget.open = false;
            }}
          >
            <summary aria-label="更多画框操作">
              <Ellipsis />
            </summary>
            <div
              className="frameMenu"
              onClick={(e) => {
                e.currentTarget.closest("details")!.open = false;
              }}
            >
              {active.kind === "html" && (
                <button title="运行网页" aria-label="运行网页" onClick={() => show(active, true)}>
                  <Play />
                  <span>独立运行</span>
                </button>
              )}{" "}
              {controls.allowed(active) && (
                <button title="编辑或替换" aria-label="编辑或替换" onClick={() => edit(active)}>
                  <Pencil />
                  <span>
                    {!active.kind || ["html", "text"].includes(active.kind) ? "编辑" : "替换"}
                  </span>
                </button>
              )}
              <button title="聚焦作品" aria-label="聚焦作品" onClick={() => focusItem(active)}>
                <Scan />
                聚焦
              </button>
              <a
                title="下载"
                aria-label="下载"
                href={
                  active.kind
                    ? route(room, active)
                    : "data:text/markdown;charset=utf-8," + encodeURIComponent(active.body)
                }
                download={active.title + (active.kind ? "" : ".md")}
              >
                <Download />
                下载
              </a>
              {controls.allowed(active) && (
                <button
                  title="管理房间内容"
                  aria-label="管理房间内容"
                  onClick={() => controls.manage(active)}
                >
                  <Ellipsis />
                  管理
                </button>
              )}
            </div>
          </details>
          <button title="取消选择" aria-label="取消选择" onClick={() => select(undefined)}>
            <X />
          </button>
        </div>
      )}
      {cards.length > 1 && (
        <Pane className="ccPager rounded-full" tint={0.92}>
          <Icon label="上一个作品" act={() => step(-1)}>
            <ChevronLeft />
          </Icon>
          <button
            title="查看全部作品"
            onClick={() => {
              select(undefined);
              fit(cards);
            }}
          >
            {(active ? cards.indexOf(active) : current) + 1} / {cards.length}
          </button>
          <Icon label="下一个作品" act={() => step(1)}>
            <ChevronRight />
          </Icon>
        </Pane>
      )}
      <Pane className="ccTools rounded-full" tint={0.8}>
        {!!cards.length && (
          <>
            <button
              className="viewHistory"
              aria-label="撤销视图调整"
              title="撤销视图调整"
              disabled={!past.length}
              onClick={() =>
                setHistory({
                  past: past.slice(0, -1),
                  layout: past.at(-1)!,
                  future: [layout, ...future],
                })
              }
            >
              <Undo2 />
            </button>
            <button
              className="viewHistory"
              aria-label="重做视图调整"
              title="重做视图调整"
              disabled={!future.length}
              onClick={() =>
                setHistory({ past: [...past, layout], layout: future[0]!, future: future.slice(1) })
              }
            >
              <Redo2 />
            </button>
            <button
              title="选择作品"
              aria-label="选择作品"
              aria-pressed={!hand}
              onClick={() => setHand(false)}
            >
              <MousePointer2 />
            </button>
            <button
              title="拖动画布"
              aria-label="拖动画布"
              aria-pressed={hand}
              onClick={() => {
                setHand(true);
                play(undefined);
                select(undefined);
              }}
            >
              <Hand />
            </button>
            <button
              title={layout.grid ? "恢复共享布局" : "排列为网格（仅自己可见）"}
              aria-label="网格排列"
              aria-pressed={layout.grid}
              onClick={() => arrange({ ...layout, grid: !layout.grid })}
            >
              <LayoutGrid />
            </button>
            <span />
          </>
        )}
        <Icon label="添加便签" act={note}>
          <StickyNote />
        </Icon>
        <Icon label="上传到画布" act={upload}>
          <Paperclip />
        </Icon>

        <span />
        <Icon label="缩小" act={() => zoom(0.8)}>
          <Minus />
        </Icon>
        <button title="恢复原始大小" onClick={() => zoom(1 / view.z)}>
          {Math.round(view.z * 100)}%
        </button>
        <Icon label="放大" act={() => zoom(1.25)}>
          <Plus />
        </Icon>
        <Icon label="适应画布" act={() => fit(cards)}>
          <Maximize />
        </Icon>
      </Pane>
    </div>
  );
}

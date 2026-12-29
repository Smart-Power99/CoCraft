// Adapted from Open Vetta d0b9208646cbd7784ea2605c63ef1470a9f51138.
// Copyright 2026 Vetta. Apache-2.0. See public/open-vetta-NOTICE.txt.
// CoCraft: extracted browser-only geometry, structural frame types and four presets.
export interface Viewport {
  x: number;
  y: number;
  zoom: number;
}

export const MIN_ZOOM = 0.05;
export const MAX_ZOOM = 4;
export function clampZoom(zoom: number): number {
  return Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, zoom));
}

/**
 * world 层上的 `--vetd-lscale`：画框标题、手柄、浮层按它反向缩放，任何缩放下都是屏幕上
 * 同样的大小。上限 8 是为了画布缩到很小时那些装饰件不至于比画框本身还大。
 *
 * 只此一处定义：它既由 React 写进 worldStyle（落定后的快照），也在缩放途中由
 * paintViewport 直接写 DOM，两边漂开的话缩放中途标题会一跳。
 */
export function inverseScale(zoom: number): number {
  return Math.min(1 / zoom, 8);
}

/**
 * 单个滚轮事件折算成缩放倍率时，delta 的上限。
 *
 * 触控板捏合每个事件只给 1–10 的小 delta，指数换算刚好顺滑；但 Windows 上鼠标滚轮
 * 一格就是 deltaY=100，按 e^(delta×0.01) 一格就乘 e≈2.7——37% 一下跳到 100%。
 * 封顶 20 后一格约 1.22 倍，与缩放按钮的一档（ZOOM_STEP）相当，捏合不受影响。
 */
const WHEEL_ZOOM_MAX_DELTA = 20;

/** 一个 Ctrl/⌘ + 滚轮事件对应的缩放倍率。 */
export function wheelZoomFactor(deltaY: number): number {
  const delta = Math.max(-WHEEL_ZOOM_MAX_DELTA, Math.min(WHEEL_ZOOM_MAX_DELTA, deltaY));
  return Math.exp(-delta * 0.01);
}

/**
 * 绕定点缩放：`anchor` 是容器内坐标，缩放前后它对应的世界点保持不动。
 * 光标缩放与按钮缩放（锚点取容器中心）共用它。
 */
export function zoomAround(
  current: Viewport,
  nextZoom: number,
  anchorX: number,
  anchorY: number,
): Viewport {
  const zoom = clampZoom(nextZoom);
  const scale = zoom / current.zoom;
  return {
    zoom,
    x: anchorX - (anchorX - current.x) * scale,
    y: anchorY - (anchorY - current.y) * scale,
  };
}

/**
 * 让一组内容在容器里「完整可见」的视口。`padding` 是四周留白（屏幕像素）。
 * 内容为空或容器还没量到尺寸时返回 null，调用方保持现状。
 */
export function fitViewport(
  content: { x: number; y: number; width: number; height: number } | null,
  size: { width: number; height: number },
  padding: number,
  maxZoom = 1,
): Viewport | null {
  if (!content || content.width <= 0 || content.height <= 0) return null;
  if (size.width <= 0 || size.height <= 0) return null;
  const usableWidth = Math.max(size.width - padding * 2, 1);
  const usableHeight = Math.max(size.height - padding * 2, 1);
  const zoom = clampZoom(
    Math.min(usableWidth / content.width, usableHeight / content.height, maxZoom),
  );
  return {
    zoom,
    x: (size.width - content.width * zoom) / 2 - content.x * zoom,
    y: (size.height - content.height * zoom) / 2 - content.y * zoom,
  };
}

type SnapRect = { x: number; y: number; width: number; height: number };
export interface ArrangeItem extends SnapRect {
  id: string;
}

export interface GridSpec {
  /** 行优先的视觉顺序（先上后下、行内从左到右），改列数时顺序不变、只是重新切行。 */
  order: string[];
  columns: number;
  gapX: number;
  gapY: number;
}

export interface Placement {
  x: number;
  y: number;
}

export function layoutGrid(
  items: readonly ArrangeItem[],
  spec: GridSpec,
  origin: Placement,
): Map<string, Placement> {
  const byId = new Map<string, ArrangeItem>();
  for (let i = 0; i < items.length; i += 1) byId.set(items[i]!.id, items[i]!);

  const cols = Math.max(1, spec.columns);
  const ordered: ArrangeItem[] = [];
  const columnWidths: number[] = [];
  const rowHeights: number[] = [];

  for (let i = 0; i < spec.order.length; i += 1) {
    const item = byId.get(spec.order[i]!);
    if (!item) continue;
    const slot = ordered.length;
    ordered.push(item);
    const rowIndex = Math.floor(slot / cols);
    const colIndex = slot % cols;
    const prevWidth = columnWidths[colIndex] ?? 0;
    if (item.width > prevWidth) columnWidths[colIndex] = item.width;
    const prevHeight = rowHeights[rowIndex] ?? 0;
    if (item.height > prevHeight) rowHeights[rowIndex] = item.height;
  }

  const placements = new Map<string, Placement>();
  let y = origin.y;
  let x = origin.x;
  for (let slot = 0; slot < ordered.length; slot += 1) {
    const colIndex = slot % cols;
    if (colIndex === 0 && slot > 0) {
      y += (rowHeights[Math.floor(slot / cols) - 1] ?? 0) + spec.gapY;
      x = origin.x;
    }
    placements.set(ordered[slot]!.id, { x: Math.round(x), y: Math.round(y) });
    x += (columnWidths[colIndex] ?? 0) + spec.gapX;
  }
  return placements;
}

export function byCanvasOrder(a: Placement, b: Placement): number {
  return a.x === b.x ? a.y - b.y : a.x - b.x;
}

export const devices = [
  { id: "desktop-hd", name: "Desktop HD", width: 1440, height: 900 },
  { id: "iphone-14", name: "iPhone 14", width: 390, height: 844, radius: 47 },
  { id: "ipad-air-11", name: 'iPad Air 11"', width: 820, height: 1180, radius: 18 },
  {
    id: "watch-46",
    name: "Apple Watch 46mm",
    width: 208,
    height: 248,
    radius: 42,
    radiusEstimated: true,
  },
] as const;

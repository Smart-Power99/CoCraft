import { useLayoutEffect, useRef, useState } from "react";
import { roughCircle, roughLine, roughRect } from "./paths";

export type InkShape = "rect" | "line" | "circle";

export type InkProps = {
  seed: string | number;
  shape?: InkShape;
  radius?: number;
  strokeWidth?: number;
  dashed?: boolean;
  size?: [number, number];
  className?: string;
};

const pathCache = new Map<string, string>();
const MAX_CACHE = 800;

function getCachedPath(shape: InkShape, w: number, h: number, r: number, seed: string | number): string {
  const key = `${shape}|${w}|${h}|${r}|${seed}`;
  const hit = pathCache.get(key);
  if (hit !== undefined) return hit;
  const d =
    shape === "circle"
      ? roughCircle(Math.min(w, h), seed)
      : shape === "line"
        ? roughLine(w, seed, Math.max(2, h / 2))
        : roughRect(w, h, r, seed);
  if (pathCache.size >= MAX_CACHE) pathCache.clear();
  pathCache.set(key, d);
  return d;
}

export function Ink({
  seed,
  shape = "rect",
  radius = 6,
  strokeWidth = 1.6,
  dashed = false,
  size: fixedSize,
  className,
}: InkProps) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const [measured, setMeasured] = useState<[number, number]>([0, 0]);
  const fw = fixedSize?.[0] ?? 0;
  const fh = fixedSize?.[1] ?? 0;

  useLayoutEffect(() => {
    if (fw > 0 && fh > 0) return;
    const svg = svgRef.current;
    const target = svg?.parentElement;
    if (!target) return;

    const measure = () => {
      const rect = target.getBoundingClientRect();
      const w = Math.round(rect.width);
      const h =
        shape === "line"
          ? Math.max(4, Math.round(svg.getBoundingClientRect().height || 4))
          : Math.round(rect.height);
      setMeasured((prev) => (prev[0] === w && prev[1] === h ? prev : [w, h]));
    };

    measure();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(measure);
    ro.observe(target);
    return () => ro.disconnect();
  }, [fh, fw, shape]);

  const w = fw > 0 ? fw : measured[0];
  const h = fh > 0 ? fh : measured[1];
  const d = w > 4 && h > 2 ? getCachedPath(shape, w, h, radius, seed) : "";

  return (
    <svg
      ref={svgRef}
      className={className ? `ink-frame ${className}` : "ink-frame"}
      aria-hidden="true"
      focusable="false"
      viewBox={w > 0 && h > 0 ? `0 0 ${w} ${h}` : undefined}
      preserveAspectRatio="none"
    >
      {d ? (
        <path
          d={d}
          fill="none"
          stroke="currentColor"
          strokeWidth={strokeWidth}
          strokeLinecap="round"
          strokeLinejoin="round"
          strokeDasharray={dashed ? "6 5" : undefined}
          vectorEffect="non-scaling-stroke"
        />
      ) : null}
    </svg>
  );
}

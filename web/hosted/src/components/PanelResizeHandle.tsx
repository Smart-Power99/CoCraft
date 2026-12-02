import { useEffect, useRef, useState } from "react";

type Props = {
  label: string;
  controls: string;
  axis: "x" | "y";
  sizeProperty: `--${string}`;
  fromEnd?: boolean;
};

export function PanelResizeHandle({ label, controls, axis, sizeProperty, fromEnd = false }: Props) {
  const handle = useRef<HTMLDivElement>(null);
  const drag = useRef<{ pointerId: number; position: number; size: number } | null>(null);
  const [value, setValue] = useState({ percent: 0, pixels: 0 });
  const vertical = axis === "x";
  const measure = vertical ? "clientWidth" : "clientHeight";
  const coordinate = vertical ? "clientX" : "clientY";
  const direction = fromEnd ? -1 : 1;

  useEffect(() => {
    const panel = document.getElementById(controls);
    const container = handle.current?.parentElement;
    if (!panel || !container) return;
    const update = () => {
      const pixels = panel[measure];
      const percent = Math.round(100 * pixels / Math.max(1, container[measure]));
      setValue({ percent, pixels });
    };
    const observer = new ResizeObserver(update);
    observer.observe(panel);
    observer.observe(container);
    update();
    return () => observer.disconnect();
  }, [controls, measure]);

  function resize(pixels: number) {
    handle.current?.parentElement?.style.setProperty(sizeProperty, `${Math.max(0, pixels)}px`);
  }

  return <div ref={handle} className="panel-resize" role="separator" tabIndex={0}
    aria-label={label} aria-controls={controls} aria-orientation={vertical ? "vertical" : "horizontal"}
    aria-valuenow={value.percent} aria-valuetext={`${value.pixels} 像素`}
    onPointerDown={event => {
      if (event.button !== 0 || drag.current) return;
      const panel = document.getElementById(controls);
      if (!panel) return;
      event.preventDefault();
      const target = event.currentTarget;
      drag.current = { pointerId: event.pointerId, position: event[coordinate], size: panel[measure] };
      target.focus({ preventScroll: true });
      target.setPointerCapture(event.pointerId);
      target.dataset.dragging = "true";
    }}
    onPointerMove={event => {
      const start = drag.current;
      if (start?.pointerId !== event.pointerId) return;
      resize(start.size + direction * (event[coordinate] - start.position));
    }}
    onLostPointerCapture={event => {
      if (drag.current?.pointerId !== event.pointerId) return;
      drag.current = null;
      delete event.currentTarget.dataset.dragging;
    }}
    onKeyDown={event => {
      const backward = vertical ? "ArrowLeft" : "ArrowUp";
      const forward = vertical ? "ArrowRight" : "ArrowDown";
      const size = document.getElementById(controls)?.[measure] ?? 0;
      if (event.key === backward) resize(size - direction * 16);
      else if (event.key === forward) resize(size + direction * 16);
      else if (event.key === "Home") resize(0);
      else if (event.key === "End") resize(event.currentTarget.parentElement?.[measure] ?? size);
      else return;
      event.preventDefault();
    }} />;
}

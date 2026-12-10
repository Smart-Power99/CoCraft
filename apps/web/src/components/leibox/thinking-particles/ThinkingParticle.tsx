import { useEffect, useRef } from "react";
import { createThinkingRenderer } from "./renderer.js";

export function ThinkingParticle({ step, active }: { step: number; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const render = createThinkingRenderer(canvas);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const shape = step % 5;
    let id = 0;
    let last = -Infinity;
    const start = performance.now();
    const draw = (now: number) => {
      if (now - last >= 50) {
        render(shape, (now - start) / 1000, getComputedStyle(canvas).color);
        last = now;
      }
      id = requestAnimationFrame(draw);
    };
    const update = () => {
      cancelAnimationFrame(id);
      const color = getComputedStyle(canvas).color;
      if (motion.matches || !active) {
        render(shape, 1.1, color, true);
      } else {
        if (shape > 0) render(shape - 1, 1.1, color, true);
        id = requestAnimationFrame(draw);
      }
    };
    update();
    motion.addEventListener("change", update);
    return () => {
      cancelAnimationFrame(id);
      motion.removeEventListener("change", update);
    };
  }, [step, active]);

  return <canvas ref={ref} className="size-5 shrink-0 text-muted" aria-hidden="true" />;
}

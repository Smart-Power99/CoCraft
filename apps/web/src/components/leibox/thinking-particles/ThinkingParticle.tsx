import { useEffect, useRef } from "react";
import { createThinkingRenderer } from "./renderer.js";

const secondsPerShape = 2.4;

export function ThinkingParticle({ step, active }: { step: number; active: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const displayedShape = useRef(step % 5);

  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const render = createThinkingRenderer(canvas);
    const motion = matchMedia("(prefers-reduced-motion: reduce)");
    const initialShape = step % 5;
    let id = 0;
    let last = -Infinity;
    let start = performance.now();
    const draw = (now: number) => {
      if (now - last >= 50) {
        const elapsed = (now - start) / 1000;
        displayedShape.current = (initialShape + Math.floor(elapsed / secondsPerShape)) % 5;
        render(displayedShape.current, elapsed % secondsPerShape, getComputedStyle(canvas).color);
        last = now;
      }
      id = requestAnimationFrame(draw);
    };
    const update = () => {
      cancelAnimationFrame(id);
      const color = getComputedStyle(canvas).color;
      if (motion.matches || !active) {
        render(displayedShape.current, 1.1, color, true);
      } else {
        start = performance.now();
        if (initialShape > 0) render(initialShape - 1, 1.1, color, true);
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

  return (
    <canvas
      ref={ref}
      data-thinking-particles=""
      className="size-5 shrink-0 text-muted"
      aria-hidden="true"
    />
  );
}

// Adapted from Bencho lab/spring by Lorenzo Cabra, MIT. See LICENSE.
import { useEffect, useRef, useState } from "react";

export const clamp = (value: number, low: number, high: number) =>
  Math.min(high, Math.max(low, value));

/** 0..100 into stiffness and per-frame decay: 0 is heavy, 100 overshoots visibly. */
export const springOf = (tune: number) => ({
  k: 0.08 + (tune / 100) * 0.16,
  d: 0.62 + (tune / 100) * 0.2,
});

export const prefersStill = () =>
  typeof window !== "undefined" &&
  Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)").matches);

/**
 * A frame-rate independent spring toward `target`. Damping is raised to the frame delta so a
 * dropped frame loses the same energy as the frames it replaced. The loop parks once settled.
 * Returns the current value and its velocity (units per 60 Hz frame).
 */
export function useSpring(target: number, tune = 50, instant = false): [number, number] {
  const [state, setState] = useState<[number, number]>([target, 0]);
  const current = useRef(target);
  const velocity = useRef(0);

  useEffect(() => {
    if (instant) {
      current.current = target;
      velocity.current = 0;
      setState([target, 0]);
      return;
    }
    const { k, d } = springOf(tune);
    let previous = 0;
    let frame = 0;
    const tick = (time: number) => {
      const dt = previous ? clamp((time - previous) / 16.67, 0, 2.5) : 1;
      previous = time;
      velocity.current += (target - current.current) * k * dt;
      velocity.current *= Math.pow(d, dt);
      current.current += velocity.current * dt;
      if (Math.abs(target - current.current) < 0.02 && Math.abs(velocity.current) < 0.02) {
        current.current = target;
        velocity.current = 0;
        setState([target, 0]);
        return;
      }
      setState([current.current, velocity.current]);
      frame = requestAnimationFrame(tick);
    };
    frame = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(frame);
  }, [target, tune, instant]);

  return state;
}

// Adapted from Bencho Liquid Toggle by Lorenzo Cabra, MIT. See LICENSE.
// The droplet lengthens with its own speed as it crosses the track and can be dragged.
// Rewritten on a small rAF spring so CoCraft does not need framer-motion.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type PointerEvent,
} from "react";
import { clamp, prefersStill } from "./spring.ts";
import "./Toggle.css";

const SIZES = {
  sm: { track: 34, height: 20, thumb: 14 },
  md: { track: 42, height: 24, thumb: 18 },
} as const;

/* Close to the original 170 / 21.5 / 0.9 settle, expressed per 60 Hz frame. */
const STIFF = 0.075;
const DECAY = 0.74;

export function Toggle({
  checked,
  onChange,
  label,
  disabled = false,
  busy = false,
  size = "md",
  id,
}: {
  checked: boolean;
  onChange: (checked: boolean) => void;
  /** Accessible name; render a visible label next to it with `htmlFor={id}` when needed. */
  label: string;
  disabled?: boolean;
  /** The change is being saved: the switch stays put and pulses. */
  busy?: boolean;
  size?: keyof typeof SIZES;
  id?: string;
}) {
  const { track, height, thumb } = SIZES[size];
  const pad = (height - thumb) / 2;
  const shutX = pad;
  const openX = track - thumb - pad;
  const rail = useRef<HTMLButtonElement>(null);
  const node = useRef<HTMLSpanElement>(null);
  const x = useRef(checked ? openX : shutX);
  const velocity = useRef(0);
  const raf = useRef(0);
  const grip = useRef<{ id: number; grab: number | null; moved: boolean } | null>(null);
  /* A drag ends in a click on the same button; that click must not toggle a second time. */
  const dragged = useRef(false);
  const [held, setHeld] = useState(false);
  const [still] = useState(prefersStill);

  /* Write the thumb straight to the DOM: a spring that re-renders React every frame is waste. */
  const paint = (speed: number) => {
    const element = node.current;
    if (!element) return;
    const lengthen = 1 + Math.min(0.42, Math.abs(speed * 60) / 520);
    element.style.transform = `translateX(${x.current.toFixed(2)}px) scale(${lengthen.toFixed(3)}, ${(1 / lengthen).toFixed(3)})`;
  };

  const settle = (target: number) => {
    cancelAnimationFrame(raf.current);
    if (still) {
      x.current = target;
      velocity.current = 0;
      paint(0);
      return;
    }
    let previous = 0;
    const tick = (time: number) => {
      const dt = previous ? clamp((time - previous) / 16.67, 0, 2.5) : 1;
      previous = time;
      velocity.current += (target - x.current) * STIFF * dt;
      velocity.current *= Math.pow(DECAY, dt);
      x.current += velocity.current * dt;
      if (Math.abs(target - x.current) < 0.02 && Math.abs(velocity.current) < 0.02) {
        x.current = target;
        velocity.current = 0;
        paint(0);
        return;
      }
      paint(velocity.current);
      raf.current = requestAnimationFrame(tick);
    };
    raf.current = requestAnimationFrame(tick);
  };

  useLayoutEffect(() => paint(0), []);
  useEffect(() => {
    if (!held) settle(checked ? openX : shutX);
  }, [checked, held, openX, shutX]);
  useEffect(() => () => cancelAnimationFrame(raf.current), []);

  const local = (clientX: number) => {
    const box = rail.current?.getBoundingClientRect();
    return box ? clientX - box.left : 0;
  };

  const down = (event: PointerEvent<HTMLButtonElement>) => {
    dragged.current = false;
    if (disabled || busy || event.button !== 0) return;
    grip.current = { id: event.pointerId, grab: null, moved: false };
    try {
      rail.current?.setPointerCapture(event.pointerId);
    } catch {
      // The pointer is already gone; a click still toggles.
    }
  };

  const move = (event: PointerEvent<HTMLButtonElement>) => {
    const g = grip.current;
    if (!g || g.id !== event.pointerId) return;
    const at = local(event.clientX);
    if (g.grab === null) g.grab = at - x.current;
    const next = clamp(at - g.grab, shutX, openX);
    if (!g.moved && Math.abs(next - x.current) < 1.5) return;
    if (!g.moved) {
      g.moved = true;
      setHeld(true);
      cancelAnimationFrame(raf.current);
    }
    const speed = next - x.current;
    x.current = next;
    paint(speed);
  };

  const up = (event: PointerEvent<HTMLButtonElement>) => {
    const g = grip.current;
    if (!g) return;
    grip.current = null;
    try {
      rail.current?.releasePointerCapture?.(event.pointerId);
    } catch {
      // Never captured.
    }
    if (!g.moved) return;
    dragged.current = true;
    const past = x.current > (shutX + openX) / 2;
    setHeld(false);
    if (past !== checked) onChange(past);
    else settle(checked ? openX : shutX);
  };

  return (
    <button
      ref={rail}
      id={id}
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      aria-busy={busy || undefined}
      disabled={disabled}
      data-on={checked}
      data-busy={busy || undefined}
      className="liq-sw"
      style={
        {
          "--liq-track": `${track}px`,
          "--liq-height": `${height}px`,
          "--liq-thumb": `${thumb}px`,
        } as CSSProperties
      }
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onClick={() => {
        if (dragged.current) {
          dragged.current = false;
          return;
        }
        if (!busy) onChange(!checked);
      }}
    >
      <span ref={node} className="liq-thumb" aria-hidden="true" />
    </button>
  );
}

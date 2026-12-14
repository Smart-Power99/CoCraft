// Adapted from Bencho Seek by Lorenzo Cabra, MIT. See LICENSE.
// One object, not two: a single pill whose width is the state. The icon never moves relative
// to the pill's leading edge, so the field grows around it instead of swapping in.
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { clamp, prefersStill, useSpring } from "./spring.ts";
import "./Seek.css";

const SHUT = { sm: 36, md: 40 } as const;
const ICON = { sm: 16, md: 18 } as const;

export function Seek({
  label,
  icon,
  value,
  onValue,
  onSubmit,
  placeholder,
  width = 260,
  align = "end",
  size = "md",
  keepOpen = false,
  disabled = false,
  submitLabel,
  className,
  onOpenChange,
}: {
  /** Accessible name of both the closed button and the open field. */
  label: string;
  icon: ReactNode;
  value: string;
  onValue: (value: string) => void;
  /** Enter submits; the field clears and stays open for the next entry. */
  onSubmit?: (value: string) => void;
  placeholder?: string;
  /** Open width in px; capped by the space the frame is given. */
  width?: number;
  /** Which edge the pill grows from. */
  align?: "start" | "center" | "end";
  size?: "sm" | "md";
  /** Stay open after blur even when empty. */
  keepOpen?: boolean;
  disabled?: boolean;
  /** Optional trailing action shown when the field has text and `onSubmit` is set. */
  submitLabel?: string;
  className?: string;
  onOpenChange?: (open: boolean) => void;
}) {
  const shut = SHUT[size];
  const lens = ICON[size];
  const inset = (shut - lens) / 2;
  const frame = useRef<HTMLDivElement>(null);
  const field = useRef<HTMLInputElement>(null);
  const beat = useRef(0);
  const [room, setRoom] = useState(width);
  const [open, setOpen] = useState(() => keepOpen || value.length > 0);
  const [press, setPress] = useState(false);
  const [lean, setLean] = useState({ x: 0, y: 0 });
  const [still] = useState(prefersStill);

  useLayoutEffect(() => {
    const element = frame.current;
    if (!element) return;
    const measure = () => setRoom(element.clientWidth || width);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  useEffect(() => () => window.clearTimeout(beat.current), []);
  useEffect(() => onOpenChange?.(open), [open]);
  useEffect(() => {
    if (value) setOpen(true);
  }, [value]);

  const span = Math.max(shut, Math.min(width, room));
  const [w] = useSpring(open ? span : shut, 28, still);
  const progress = clamp((w - shut) / Math.max(1, span - shut), 0, 1);

  /* The magnet: measured from the frame, which never moves, and off once open. */
  useEffect(() => {
    const element = frame.current;
    if (!element || open || still || disabled) return;
    let raf = 0;
    let at = { x: 0, y: 0 };
    const publish = () => {
      raf = 0;
      setLean(at);
    };
    const read = (event: PointerEvent) => {
      // Where the closed pill rests inside the frame, never the displaced pill itself.
      const box = element.getBoundingClientRect();
      const cx =
        align === "start"
          ? box.left + shut / 2
          : align === "center"
            ? box.left + box.width / 2
            : box.right - shut / 2;
      const dx = event.clientX - cx;
      const dy = event.clientY - (box.top + box.height / 2);
      const distance = Math.hypot(dx, dy);
      const radius = 90;
      const pull = distance > radius ? 0 : (1 - distance / radius) ** 1.4 * 3.5;
      const next = pull
        ? { x: (dx / (distance || 1)) * pull, y: (dy / (distance || 1)) * pull }
        : { x: 0, y: 0 };
      if (next.x === at.x && next.y === at.y) return;
      at = next;
      raf ||= requestAnimationFrame(publish);
    };
    document.addEventListener("pointermove", read, { passive: true });
    return () => {
      document.removeEventListener("pointermove", read);
      cancelAnimationFrame(raf);
      setLean({ x: 0, y: 0 });
    };
  }, [open, still, disabled, align, shut]);

  /* Compress, then expand, then focus: a thing that yields before it moves reads as pushed. */
  const start = () => {
    if (open || disabled) return;
    setPress(true);
    window.clearTimeout(beat.current);
    beat.current = window.setTimeout(
      () => {
        setPress(false);
        setOpen(true);
        field.current?.focus();
      },
      still ? 0 : 90,
    );
  };

  const away = () => {
    if (!value.trim() && !keepOpen) setOpen(false);
  };

  const submit = () => {
    const text = value.trim();
    if (!text || !onSubmit) return;
    onSubmit(text);
  };

  const onKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key === "Enter" && !event.nativeEvent.isComposing && onSubmit) {
      event.preventDefault();
      submit();
    }
    if (event.key === "Escape") {
      event.preventDefault();
      event.stopPropagation();
      onValue("");
      if (!keepOpen) {
        setOpen(false);
        field.current?.blur();
      }
    }
  };

  return (
    <div
      ref={frame}
      className={["sek", className].filter(Boolean).join(" ")}
      data-open={open}
      data-press={press}
      data-align={align}
      data-disabled={disabled || undefined}
      style={
        {
          "--w": `${w.toFixed(2)}px`,
          "--shut": `${shut}px`,
          "--lens": `${lens}px`,
          "--inset": `${inset}px`,
          "--say": clamp((progress - 0.55) / 0.45, 0, 1).toFixed(3),
          "--lx": `${lean.x.toFixed(2)}px`,
          "--ly": `${lean.y.toFixed(2)}px`,
        } as CSSProperties
      }
    >
      <div className="sek-skin">
        <span className="sek-lens" aria-hidden="true">
          {icon}
        </span>
        <input
          ref={field}
          className="sek-field"
          type="text"
          value={value}
          placeholder={placeholder}
          aria-label={label}
          tabIndex={open ? 0 : -1}
          disabled={disabled}
          autoComplete="off"
          spellCheck={false}
          onChange={(event) => onValue(event.target.value)}
          onBlur={away}
          onKeyDown={onKeyDown}
        />
        {onSubmit && submitLabel && open && value.trim() && (
          <button
            type="button"
            className="sek-go"
            onPointerDown={(event) => event.preventDefault()}
            onClick={submit}
          >
            {submitLabel}
          </button>
        )}
        {!open && (
          <button
            type="button"
            className="sek-hit"
            aria-label={label}
            disabled={disabled}
            onClick={start}
          />
        )}
      </div>
    </div>
  );
}

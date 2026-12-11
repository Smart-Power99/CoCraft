// Adapted from Bencho Label Input by Lorenzo Cabra, MIT. See LICENSE.
// The label is the placeholder until you are in the field. On focus it lifts into the top edge
// with a small hop along its letters, and the top line parts under it from the middle outward.
// CoCraft changes: fluid width and height (measured), optional multiline, hint, error, a
// trailing slot, and colors from the design tokens.
import { Eye, EyeOff } from "lucide-react";
import {
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type InputHTMLAttributes,
  type ReactNode,
} from "react";
import { cx } from "../../ui.tsx";
import "./LabelInput.css";

const SCALE = 0.78;
const INSET = 0.75;
const RADIUS = 12;
const HEIGHT = { sm: 42, md: 48 } as const;

type Shared = {
  label: string;
  value: string;
  onValue: (value: string) => void;
  hint?: ReactNode;
  error?: string;
  size?: keyof typeof HEIGHT;
  /** Show the field text in the monospace face (IDs, URLs, numbers). */
  mono?: boolean;
  /** Content pinned inside the right edge, such as a unit or an action. */
  end?: ReactNode;
  className?: string;
};

type Props = Shared &
  (
    | ({ multiline?: false; secret?: boolean } & Omit<
        InputHTMLAttributes<HTMLInputElement>,
        "value" | "onChange" | "size" | "className"
      >)
    | {
        multiline: true;
        secret?: never;
        rows?: number;
        placeholder?: string;
        disabled?: boolean;
        required?: boolean;
        maxLength?: number;
        id?: string;
        autoFocus?: boolean;
        onKeyDown?: React.KeyboardEventHandler<HTMLTextAreaElement>;
      }
  );

export function LabelInput(props: Props) {
  const {
    label,
    value,
    onValue,
    hint,
    error,
    size = "md",
    mono,
    end,
    className,
    multiline,
    secret,
    ...rest
  } = props;
  const generated = `lbi-${useId().replace(/:/g, "")}`;
  const id = rest.id ?? generated;
  const box = useRef<HTMLDivElement>(null);
  const tag = useRef<HTMLLabelElement>(null);
  const [frame, setFrame] = useState<{ w: number; h: number }>({ w: 280, h: HEIGHT[size] });
  const [labelWidth, setLabelWidth] = useState(40);
  const [focus, setFocus] = useState(false);
  const [show, setShow] = useState(false);
  const [flip, setFlip] = useState(0);

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    const measure = () =>
      setFrame({ w: element.offsetWidth || 280, h: element.offsetHeight || HEIGHT[size] });
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [size]);

  useLayoutEffect(() => {
    if (tag.current) setLabelWidth(tag.current.offsetWidth);
  }, [label, size]);

  const up = focus || value.length > 0;
  const { w: W, h: H } = frame;
  const r = Math.min(RADIUS, H / 2);
  /* The notch must open on the straight part of the top edge, never inside the curve. */
  const lx = Math.max(14, r + 4);
  const x0 = Math.max(r * 0.6, lx - 5);
  const x1 = Math.min(W - r, lx + labelWidth * SCALE + 5);
  const a = r - INSET;
  const R = W - INSET;
  const B = H - INSET;
  const mid = W / 2;
  const nm = (x0 + x1) / 2;
  const right = `M${x1},${INSET} L${W - r},${INSET} A${a},${a} 0 0 1 ${R},${r} L${R},${H - r} A${a},${a} 0 0 1 ${W - r},${B} L${mid},${B}`;
  const left = `M${x0},${INSET} L${r},${INSET} A${a},${a} 0 0 0 ${INSET},${r} L${INSET},${H - r} A${a},${a} 0 0 0 ${r},${B} L${mid},${B}`;
  /* Single-line labels rest on the vertical centre; multiline ones on the first line. */
  const rest0 = multiline ? HEIGHT[size] / 2 : H / 2;

  const field = {
    id,
    value,
    className: cx("lbi-field", mono && "lbi-mono"),
    onFocus: () => setFocus(true),
    onBlur: () => setFocus(false),
    "aria-invalid": error ? true : undefined,
    "aria-describedby": error || hint ? `${id}-note` : undefined,
  };

  return (
    <div
      className={cx("lbi", className)}
      data-up={up}
      data-focus={focus}
      data-error={error ? true : undefined}
      data-size={size}
      data-disabled={rest.disabled || undefined}
    >
      <div
        ref={box}
        className="lbi-box"
        data-multiline={multiline || undefined}
        style={
          {
            "--lbi-x": `${lx}px`,
            "--lbi-rest": `${rest0}px`,
            "--lbi-h": `${HEIGHT[size]}px`,
            borderRadius: r,
          } as CSSProperties
        }
      >
        <svg className="lbi-ring" width={W} height={H} viewBox={`0 0 ${W} ${H}`} aria-hidden="true">
          <path d={right} />
          <path d={left} />
          <path className="lbi-gap" d={`M${nm},${INSET} L${x0},${INSET}`} pathLength={1} />
          <path className="lbi-gap" d={`M${nm},${INSET} L${x1},${INSET}`} pathLength={1} />
        </svg>
        <label className="lbi-label" htmlFor={id} ref={tag}>
          {[...label].map((char, index) => (
            <span key={index} style={{ "--i": index } as CSSProperties}>
              {char}
            </span>
          ))}
          {rest.required && (
            <span className="lbi-required" aria-hidden="true">
              *
            </span>
          )}
        </label>
        {multiline ? (
          <textarea
            {...field}
            rows={"rows" in rest ? rest.rows : 3}
            placeholder={rest.placeholder}
            disabled={rest.disabled}
            required={rest.required}
            maxLength={rest.maxLength}
            autoFocus={rest.autoFocus}
            onKeyDown={rest.onKeyDown as React.KeyboardEventHandler<HTMLTextAreaElement>}
            onChange={(event) => onValue(event.target.value)}
          />
        ) : (
          <input
            {...(rest as InputHTMLAttributes<HTMLInputElement>)}
            {...field}
            type={secret ? (show ? "text" : "password") : (rest as { type?: string }).type}
            data-flip={secret ? flip % 2 : undefined}
            style={{ paddingRight: secret || end ? undefined : lx }}
            onChange={(event) => onValue(event.target.value)}
          />
        )}
        {(secret || end) && (
          <div className="lbi-end">
            {end}
            {secret && (
              <button
                className="lbi-eye"
                type="button"
                data-show={show}
                onPointerDown={(event) => event.preventDefault()}
                onClick={() => {
                  setShow((current) => !current);
                  setFlip((current) => current + 1);
                }}
                aria-label={show ? "隐藏密钥" : "显示密钥"}
              >
                <Eye size={16} strokeWidth={2} aria-hidden="true" />
                <EyeOff size={16} strokeWidth={2} aria-hidden="true" />
              </button>
            )}
          </div>
        )}
      </div>
      {(error || hint) && (
        <p id={`${id}-note`} className="lbi-note" role={error ? "alert" : undefined}>
          {error || hint}
        </p>
      )}
    </div>
  );
}

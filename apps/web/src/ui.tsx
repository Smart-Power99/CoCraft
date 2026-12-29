import { Tooltip } from "@base-ui/react/tooltip";
import {
  useEffect,
  useId,
  useState,
  useSyncExternalStore,
  type ButtonHTMLAttributes,
  type ReactElement,
  type ReactNode,
} from "react";

import { ToastStack, type ToastItem, type ToastKind } from "./components/bencho/ToastStack.tsx";

export function cx(...parts: (string | false | null | undefined)[]): string {
  return parts.filter(Boolean).join(" ");
}

/* ---------- Tooltip + icon button ---------- */

export function Tip({
  label,
  side = "top",
  children,
}: {
  label: string;
  side?: "top" | "bottom" | "left" | "right";
  children: ReactElement;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} delay={350} />
      <Tooltip.Portal>
        <Tooltip.Positioner side={side} sideOffset={6} className="z-50">
          <Tooltip.Popup className="rounded-md bg-[#3c4043] px-2.5 py-1.5 text-xs leading-4 text-white shadow-md transition-[opacity,transform] duration-150 data-[ending-style]:opacity-0 data-[starting-style]:scale-95 data-[starting-style]:opacity-0 dark:bg-[#e3e3e3] dark:text-[#1f1f1f]">
            {label}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

type IconButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & {
  label: string;
  tip?: boolean;
  size?: "sm" | "md" | "lg";
  side?: "top" | "bottom" | "left" | "right";
};

const SIZES = { sm: "size-8", md: "size-10", lg: "size-11" };

export function IconButton({
  label,
  tip = true,
  size = "md",
  side,
  className,
  children,
  ...rest
}: IconButtonProps) {
  const button = (
    <button
      type="button"
      aria-label={label}
      className={cx(
        "inline-flex shrink-0 cursor-pointer items-center justify-center rounded-full text-muted transition-[background-color,color,transform] duration-150 hover:bg-hover hover:text-fg active:scale-95 active:bg-press disabled:pointer-events-none disabled:opacity-40",
        SIZES[size],
        className,
      )}
      {...rest}
    >
      {children}
    </button>
  );
  return tip ? (
    <Tip label={label} side={side}>
      {button}
    </Tip>
  ) : (
    button
  );
}

/* ---------- Spark avatar ---------- */

export function Spark({ className }: { className?: string }) {
  const id = useId();
  return (
    <svg viewBox="0 0 28 28" aria-hidden="true" className={className}>
      <defs>
        <linearGradient id={id} x1="2" y1="26" x2="26" y2="2" gradientUnits="userSpaceOnUse">
          <stop offset="0" stopColor="var(--spark-a)" />
          <stop offset="0.55" stopColor="var(--spark-b)" />
          <stop offset="1" stopColor="var(--spark-c)" />
        </linearGradient>
      </defs>
      <path
        fill={`url(#${id})`}
        d="M14 1.5c.6 6.8 5.7 11.9 12.5 12.5-6.8.6-11.9 5.7-12.5 12.5C13.4 19.7 8.3 14.6 1.5 14 8.3 13.4 13.4 8.3 14 1.5Z"
      />
    </svg>
  );
}

/* ---------- Toasts ---------- */

let toasts: ToastItem[] = [];
let nextToast = 1;
const toastListeners = new Set<() => void>();

function setToasts(items: ToastItem[]) {
  toasts = items;
  for (const listener of toastListeners) listener();
}

const subscribeToasts = (listener: () => void) => {
  toastListeners.add(listener);
  return () => toastListeners.delete(listener);
};
const dismissToast = (id: number) => setToasts(toasts.filter((item) => item.id !== id));

export function toast(kind: ToastKind, text: string) {
  setToasts([{ id: nextToast++, kind, text }, ...toasts.slice(0, 2)]);
}

export function Toasts({ inDialog }: { inDialog?: boolean }) {
  const items = useSyncExternalStore(subscribeToasts, () => toasts);
  return <ToastStack items={items} dismiss={dismissToast} inDialog={inDialog} />;
}

/* ---------- Clipboard and downloads ---------- */

/**
 * Copy text. The async Clipboard API needs a secure context, which the intranet test
 * address (plain HTTP) is not; execCommand covers that case. Failure is reported.
 */
export async function copyText(text: string): Promise<boolean> {
  if (window.isSecureContext && navigator.clipboard) {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      // Permission denied: try the selection-based path below.
    }
  }
  const area = document.createElement("textarea");
  area.value = text;
  area.setAttribute("readonly", "");
  area.style.cssText = "position:fixed;top:0;left:0;opacity:0;pointer-events:none";
  (document.querySelector("dialog[open]") ?? document.body).append(area);
  area.select();
  let copied: boolean;
  try {
    copied = document.execCommand("copy");
  } finally {
    area.remove();
  }
  if (!copied) toast("error", "浏览器拒绝了复制，请手动选择文本复制。");
  return copied;
}

export function downloadText(name: string, text: string, type = "text/markdown") {
  const url = URL.createObjectURL(new Blob([text], { type: `${type};charset=utf-8` }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

/* ---------- Media queries ---------- */

export function useMedia(query: string): boolean {
  const [matches, setMatches] = useState(() => matchMedia(query).matches);
  useEffect(() => {
    const list = matchMedia(query);
    const update = () => setMatches(list.matches);
    update();
    list.addEventListener("change", update);
    return () => list.removeEventListener("change", update);
  }, [query]);
  return matches;
}

export function Kbd({ children }: { children: ReactNode }) {
  return (
    <kbd className="rounded border border-line px-1 font-sans text-[11px] text-faint">
      {children}
    </kbd>
  );
}

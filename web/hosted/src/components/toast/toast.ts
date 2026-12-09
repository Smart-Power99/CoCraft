import { useSyncExternalStore } from "react";

export type ToastKind = "success" | "info" | "error" | "warning";
export type ToastAction = { label: string; onClick: () => void };
export type ToastItem = {
  id: number;
  kind: ToastKind;
  title: string;
  body?: string;
  action?: ToastAction;
  /** 毫秒；0 表示需要手动关闭 */
  duration: number;
};
export type ToastOptions = { body?: string; action?: ToastAction; duration?: number };

const MAX_QUEUE = 6;
const DEFAULT_DURATION: Record<ToastKind, number> = { success: 4000, info: 4000, warning: 6000, error: 8000 };

let items: ToastItem[] = [];
let nextId = 1;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach(listener => listener());

function push(kind: ToastKind, title: string, options: ToastOptions = {}) {
  const id = nextId++;
  // 最新的在最前；队列超出上限时丢弃最旧的。
  items = [{ id, kind, title, body: options.body, action: options.action, duration: options.duration ?? DEFAULT_DURATION[kind] }, ...items].slice(0, MAX_QUEUE);
  emit();
  return id;
}

export const toast = {
  success: (title: string, options?: ToastOptions) => push("success", title, options),
  info: (title: string, options?: ToastOptions) => push("info", title, options),
  warning: (title: string, options?: ToastOptions) => push("warning", title, options),
  error: (title: string, options?: ToastOptions) => push("error", title, options),
  dismiss(id: number) {
    if (!items.some(item => item.id === id)) return;
    items = items.filter(item => item.id !== id);
    emit();
  },
};

export function useToasts() {
  return useSyncExternalStore(
    listener => { listeners.add(listener); return () => { listeners.delete(listener); }; },
    () => items,
    () => items,
  );
}

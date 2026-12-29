import { createContext, useCallback, useState } from "react";
import { SourceDrafts } from "../lib/chat-drafts.ts";
export const WorkEdits = createContext(new SourceDrafts());
export type Preview = {
  name: string;
  title?: string;
  url?: string;
  text?: string;
  inlineId?: string;
};
export const OpenPreview = createContext<((item: Preview) => void) | null>(null);
export const RegisterArtifact = createContext<
  ((item: Preview & { inlineId: string }) => () => void) | null
>(null);

export function previewKey(item: Preview) {
  return item.url ?? item.inlineId ?? JSON.stringify([item.name, item.text]);
}

// The account gate retains local edits across navigation. They never enter model context.
export function useArtifactWorkspace(drafts: SourceDrafts) {
  const [blocks, setBlocks] = useState(() => new Map<string, Preview>());
  const register = useCallback((item: Preview & { inlineId: string }) => {
    setBlocks((current) => new Map(current).set(item.inlineId, item));
    return () =>
      setBlocks((current) => {
        if (current.get(item.inlineId) !== item) return current;
        const next = new Map(current);
        next.delete(item.inlineId);
        return next;
      });
  }, []);
  return { register, blocks, drafts };
}

export const kinds: Record<string, string> = {
  tsx: "React 组件",
  jsx: "React 组件",
  react: "React 组件",
  html: "HTML 网页",
  md: "Markdown 文档",
  svg: "SVG 图形",
  mermaid: "Mermaid 图表",
  mmd: "Mermaid 图表",
};
export function workOptions(choices: Map<string, Preview>, drafts: Pick<SourceDrafts, "has">) {
  const entries = Array.from(choices, ([value, item]) => {
    const title = item.inlineId ? kinds[item.name.split(".").at(-1)!] : undefined;
    return {
      value,
      label: item.title ?? title ?? item.name,
      group: item.inlineId ? "消息作品" : "会话文件",
      detail: drafts.has(value) ? "含本地修改" : undefined,
    };
  });
  const totals = new Map<string, number>();
  const seen = new Map<string, number>();
  for (const entry of entries) totals.set(entry.label, (totals.get(entry.label) ?? 0) + 1);
  const mixed = new Set(entries.map((entry) => entry.group)).size > 1;
  return entries.map(({ label, group, ...entry }) => {
    const n = (seen.get(label) ?? 0) + 1;
    seen.set(label, n);
    return {
      ...entry,
      label: totals.get(label)! > 1 ? label + " · " + n : label,
      group: mixed ? group : undefined,
    };
  });
}

import { useLayoutEffect, useMemo, useRef, type KeyboardEvent, type MouseEvent } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { textDiff } from "./textDiff";

type Range = { start: number; end: number };
type MarkdownNode = {
  type: string;
  tagName?: string;
  value?: string;
  children?: MarkdownNode[];
  properties?: Record<string, unknown>;
  position?: { start: { offset?: number }; end: { offset?: number } };
};

type Ink = "added" | "removed";
type Fragment = { text: string; marked: boolean };
type OpenOriginal = (trigger: HTMLElement) => void;

function rangesFor(before: string, after: string, ink: Ink) {
  const ranges: Range[] = [];
  let start = 0;
  for (const run of textDiff(before, after)) {
    if (run.kind !== "same" && run.kind !== ink) continue;
    const end = start + run.text.length;
    if (run.kind === ink) ranges.push({ start, end });
    start = end;
  }
  return ranges;
}

function append(fragments: Fragment[], text: string, marked: boolean) {
  if (!text) return;
  const previous = fragments.at(-1);
  if (previous?.marked === marked) previous.text += text;
  else fragments.push({ text, marked });
}

function firstOverlap(ranges: Range[], start: number) {
  let low = 0;
  let high = ranges.length;
  while (low < high) {
    const middle = Math.floor((low + high) / 2);
    if (ranges[middle]!.end <= start) low = middle + 1;
    else high = middle;
  }
  return low;
}

function directFragments(text: string, start: number, ranges: Range[]) {
  const fragments: Fragment[] = [];
  let offset = 0;
  for (let i = firstOverlap(ranges, start); i < ranges.length; i++) {
    const range = ranges[i]!;
    const from = Math.max(0, range.start - start);
    const to = Math.min(text.length, range.end - start);
    if (from >= text.length) break;
    append(fragments, text.slice(offset, from), false);
    append(fragments, text.slice(from, to), true);
    offset = to;
  }
  append(fragments, text.slice(offset), false);
  return fragments;
}

// Some rendered text comes from escapes, entities, or indentation removed by Markdown.
function projectedFragments(
  raw: string,
  text: string,
  start: number,
  ranges: Range[],
  code: boolean,
) {
  const source: Fragment[] = [];
  const specials = code
    ? /\r\n/g
    : /\\[!-/:-@[-`{-~]|&(?:#x[\da-f]+|#\d+|[a-z][\da-z]*);|\r\n/gi;
  let end = 0;
  let decoder: HTMLTextAreaElement | undefined;
  for (const match of raw.matchAll(specials)) {
    const token = match[0];
    const index = match.index!;
    for (const part of directFragments(raw.slice(end, index), start + end, ranges)) {
      append(source, part.text, part.marked);
    }
    end = index + token.length;
    let decoded = token.slice(1);
    if (token[0] === "&") {
      decoder ??= document.createElement("textarea");
      decoder.innerHTML = token;
      decoded = decoder.value;
    }
    const marked = (ranges[firstOverlap(ranges, start + index)]?.start ?? Infinity) < start + end;
    append(source, decoded, marked);
  }
  for (const part of directFragments(raw.slice(end), start + end, ranges)) {
    append(source, part.text, part.marked);
  }
  const decoded = source.map((part) => part.text).join("");
  if (decoded === text) return source;

  const fragments: Fragment[] = [];
  const projected: Range[] = [];
  let offset = 0;
  for (const part of source) {
    if (part.marked) projected.push({ start: offset, end: offset + part.text.length });
    offset += part.text.length;
  }
  offset = 0;
  let replacement = false;
  for (const run of textDiff(decoded, text)) {
    if (run.kind === "added") {
      append(fragments, run.text, replacement);
      replacement = false;
      continue;
    }
    const parts = directFragments(run.text, offset, projected);
    replacement = run.kind === "removed" && parts.some((part) => part.marked);
    if (run.kind === "same") {
      for (const part of parts) append(fragments, part.text, part.marked);
    }
    offset += run.text.length;
  }
  return fragments;
}

function inkPlugin(markdown: string, ink: Ink, ranges: Range[], interactive: boolean) {
  function decorate(node: MarkdownNode, withinLink = false): boolean {
    let marked = false;
    const link = node.tagName === "a";
    const inLink = withinLink || link;
    const code = node.tagName === "code";
    node.children = node.children?.flatMap((child): MarkdownNode[] => {
      const text = child.value;
      const position = child.position ?? (code ? node.position : undefined);
      const start = position?.start.offset;
      const end = position?.end.offset;
      if (child.type !== "text" || !text || start === undefined || end === undefined) {
        if (child.children && decorate(child, inLink)) marked = true;
        return [child];
      }
      if ((ranges[firstOverlap(ranges, start)]?.start ?? Infinity) >= end) return [child];

      const raw = markdown.slice(start, end);
      const direct = raw === text ? 0 : code ? raw.indexOf(text) : -1;
      const parts =
        direct >= 0
          ? directFragments(text, start + direct, ranges)
          : projectedFragments(raw, text, start, ranges, code);

      return parts.map((part) => {
        const content = { type: "text", value: part.text };
        if (!part.marked || !part.text.trim()) return content;
        marked = true;
        return {
          type: "element",
          tagName: ink === "added" ? "span" : "del",
          children: [content],
          properties: {
            className: [`cs-ink-${ink}`],
            ...(interactive && ink === "added" && !inLink ? { dataStageInk: true } : {}),
          },
        };
      });
    });
    if (interactive && link && marked && ink === "added") {
      node.properties = { ...node.properties, dataStageInk: true };
    }
    return marked;
  }

  return () => (tree: MarkdownNode) => {
    decorate(tree);
  };
}

function appendCursorNode(node: MarkdownNode): boolean {
  if (!node.children || node.children.length === 0) return false;
  for (let i = node.children.length - 1; i >= 0; i--) {
    const child = node.children[i]!;
    if (child.type === "text") {
      if (child.value && child.value.trim().length > 0) {
        node.children.splice(i + 1, 0, {
          type: "element",
          tagName: "span",
          properties: { className: ["cs-typing-cursor"], ariaHidden: "true" },
          children: [],
        });
        return true;
      }
      continue;
    }
    if (child.type === "element") {
      if (child.tagName === "br" || child.tagName === "hr" || child.tagName === "img") {
        node.children.splice(i + 1, 0, {
          type: "element",
          tagName: "span",
          properties: { className: ["cs-typing-cursor"], ariaHidden: "true" },
          children: [],
        });
        return true;
      }
      if (appendCursorNode(child)) return true;
    }
  }
  return false;
}

function cursorPlugin() {
  return () => (tree: MarkdownNode) => {
    appendCursorNode(tree);
  };
}

type MarkdownProps = {
  text: string;
  change?: { before: string; open?: OpenOriginal };
  deletionsAgainst?: string;
  showCursor?: boolean;
};

function renderMarkdown(
  text: string,
  before: string | undefined,
  interactive: boolean,
  deletionsAgainst: string | undefined,
  showCursor: boolean,
  openOriginal: OpenOriginal,
) {
  const ink = before !== undefined ? "added" : "removed";
  const ranges =
    before !== undefined
      ? rangesFor(before, text, ink)
      : deletionsAgainst !== undefined
        ? rangesFor(text, deletionsAgainst, ink)
        : [];

  const open = (event: MouseEvent<HTMLElement>) => {
    if (event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    event.stopPropagation();
    openOriginal(event.currentTarget);
  };
  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Enter" && event.key !== " ") return;
    event.preventDefault();
    event.stopPropagation();
    openOriginal(event.currentTarget);
  };

  const components: Components = {
    h1: ({ node: _node, children, ...props }) => (
      <h1 {...props}>
        <span className="cs-swipe">{children}</span>
      </h1>
    ),
    h2: ({ node: _node, children, ...props }) => (
      <h2 {...props}>
        <span className="cs-swipe">{children}</span>
      </h2>
    ),
    h3: ({ node: _node, children, ...props }) => (
      <h3 {...props}>
        <span className="cs-swipe">{children}</span>
      </h3>
    ),
    span: ({ node, children, ...props }) =>
      node?.properties.dataStageInk ? (
        <span
          className="cs-ink-added cs-ink-trigger"
          role="button"
          tabIndex={0}
          aria-haspopup="dialog"
          onClick={open}
          onKeyDown={onKeyDown}
        >
          {children}
        </span>
      ) : (
        <span {...props}>{children}</span>
      ),
    a: ({ node, children, ...props }) =>
      node?.properties.dataStageInk ? (
        <a
          href={props.href}
          className="cs-ink-trigger"
          aria-haspopup="dialog"
          onClick={open}
          onKeyDown={onKeyDown}
        >
          {children}
        </a>
      ) : (
        <a {...props}>{children}</a>
      ),
    table: ({ node: _node, children, ...props }) => (
      <div className="cs-table-scroll" role="region" aria-label="表格" tabIndex={0}>
        <table {...props}>{children}</table>
      </div>
    ),
  };

  const rehypePlugins = [
    ...(ranges.length ? [inkPlugin(text, ink, ranges, interactive)] : []),
    ...(showCursor ? [cursorPlugin()] : []),
  ];

  return (
    <Markdown
      remarkPlugins={[remarkGfm]}
      rehypePlugins={rehypePlugins}
      components={components}
    >
      {text}
    </Markdown>
  );
}

export function StageMarkdown({
  text,
  change,
  deletionsAgainst,
  showCursor = false,
}: MarkdownProps) {
  const open = useRef(change?.open);
  useLayoutEffect(() => {
    open.current = change?.open;
  }, [change?.open]);
  const before = change?.before;
  const interactive = !!change?.open;
  const markup = useMemo(
    () =>
      renderMarkdown(
        text,
        before,
        interactive,
        deletionsAgainst,
        showCursor,
        (trigger) => open.current?.(trigger),
      ),
    [text, before, interactive, deletionsAgainst, showCursor],
  );
  return <div className="cs-md">{markup}</div>;
}

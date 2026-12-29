import remend, { isWithinCodeBlock } from "remend";

export type FragmentState = "streaming" | "interrupted";

// Never repair a code sample or feed synthetic delimiters to copy, export or history.
export function displayMarkdown(text: string, state?: FragmentState) {
  if (!state || !text) return text;
  const lastBreak = text.lastIndexOf("\n\n");
  let tailStart = lastBreak < 0 ? 0 : lastBreak + 2;
  // Limit reparsing to the unfinished paragraph after the last fence.
  const lastFence = Math.max(text.lastIndexOf("```"), text.lastIndexOf("~~~"));
  if (lastFence >= 0) {
    if (isWithinCodeBlock(text, text.length)) return text;
    const next = text.indexOf("\n", lastFence);
    if (next === -1) return text;
    tailStart = Math.max(tailStart, next + 1);
  }
  const tail = text.slice(tailStart);
  if (!tail || tail.length > 8192 || /^(?: {4}|\t)/m.test(tail)) return text;
  return (
    text.slice(0, tailStart) +
    remend(tail, {
      linkMode: "text-only",
      pendingInlineMarkers: state === "streaming",
      htmlTags: false,
      katex: false,
      comparisonOperators: false,
      singleTilde: false,
      setextHeadings: false,
    })
  );
}

// The Markdown parser supplies the actual block range. Check for a matching
// closing fence, including longer fences and containers such as blockquotes.
export function openFence(block: string) {
  const marker = /^(`{3,}|~{3,})/.exec(block)?.[1];
  if (!marker) return false;
  const end = block.trimEnd().split("\n").at(-1)!;
  if (!block.trimEnd().includes("\n")) return true;
  const close = /^[\s>]*(`+|~+)\s*$/.exec(end)?.[1];
  return !close || !close.startsWith(marker);
}

export function workTitle(language: string, source: string) {
  const head = source.slice(0, 4096);
  const title =
    language === "html" || language === "svg"
      ? /<title(?:\s[^>]*)?>([^<>]{1,180})<\/title\s*>/i.exec(head)?.[1]
      : /^(md|markdown)$/.test(language)
        ? /^#\s+(.{1,120})$/m.exec(head)?.[1]
        : /^(jsx|tsx|react)$/.test(language)
          ? /export\s+default\s+(?:function|class)\s+([A-Z]\w*)/.exec(head)?.[1]
          : undefined;
  return title?.replace(/\s+/g, " ").trim() || undefined;
}

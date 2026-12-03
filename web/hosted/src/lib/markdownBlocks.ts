const FIRST_HEADING_RE = /^#{1,3}[ \t]+([^\r\n]+)(?:\r?\n+|$)/;

function isMediaOrHtmlArtwork(markdown: string): boolean {
  const content = markdown.trim().replace(/^#[ \t]+[^\r\n]+\r?\n+/, "").trim();
  if (/^```html[ \t]*\r?\n[\s\S]*?\r?\n```$/i.test(content)) return true;
  if (/^(?:<!doctype\s+html\s*>|<html(?:\s|>))/i.test(content)) return true;
  if (/^(!?)\[([^\]]*)\]\((https:\/\/[^\s)]+)\)$/.test(content)) return true;
  if (/^https:\/\/\S+$/.test(content)) return true;
  return false;
}

/**
 * 舞台整版上方已经渲染了标题；如果 Markdown 正文第一行是同名标题，则去掉这一行避免重复。
 */
export function stripLeadingTitle(markdown: string, title: string): string {
  if (!markdown || !title.trim() || isMediaOrHtmlArtwork(markdown)) {
    return markdown;
  }
  const trimmedStart = markdown.replace(/^\s+/, "");
  const match = FIRST_HEADING_RE.exec(trimmedStart);
  if (!match) return markdown;
  const headingText = match[1]!.trim();
  const normalizedTitle = title.trim();
  if (headingText === normalizedTitle || headingText.startsWith(normalizedTitle)) {
    const rest = trimmedStart.slice(match[0].length);
    return rest.trim().length > 0 ? rest : markdown;
  }
  return markdown;
}

/**
 * 将 Markdown 文本切分为顶层块（保留代码块、标题、列表、表格、引用与段落），
 * 用于 AI 总结完成后的短暂高亮对比。
 */
export function splitMarkdownBlocks(markdown: string): string[] {
  const normalized = markdown.replace(/\r\n?/g, "\n").trim();
  if (!normalized) return [];

  const lines = normalized.split("\n");
  const blocks: string[] = [];
  let current: string[] = [];
  let inFence: string | null = null;

  const flush = () => {
    const text = current.join("\n").trim();
    if (text) blocks.push(text);
    current = [];
  };

  for (const line of lines) {
    const fenceMatch = /^\s*(```+|~~~+)/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1]!.slice(0, 3);
      if (!inFence) {
        if (current.length > 0 && current.every((l) => l.trim() === "")) {
          current = [];
        } else if (current.length > 0) {
          flush();
        }
        inFence = marker;
        current.push(line);
        continue;
      }
      if (inFence === marker) {
        current.push(line);
        flush();
        inFence = null;
        continue;
      }
    }

    if (inFence) {
      current.push(line);
      continue;
    }

    if (line.trim() === "") {
      if (current.length > 0) flush();
      continue;
    }

    if (/^#{1,6}[ \t]+/.test(line)) {
      if (current.length > 0) flush();
      current.push(line);
      flush();
      continue;
    }

    current.push(line);
  }

  if (current.length > 0) flush();
  return blocks;
}

export type DiffedMarkdownBlock = {
  id: string;
  text: string;
  state: "same" | "new" | "changed";
};

function normalizeBlock(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}

function matchingIndices(a: string[], b: string[]): [number, number][] {
  const dp = Array.from({ length: a.length + 1 }, () => new Uint16Array(b.length + 1));
  for (let i = a.length - 1; i >= 0; i--) {
    const row = dp[i]!;
    const nextRow = dp[i + 1]!;
    for (let j = b.length - 1; j >= 0; j--) {
      row[j] = a[i] === b[j] ? nextRow[j + 1]! + 1 : Math.max(nextRow[j]!, row[j + 1]!);
    }
  }

  const matches: [number, number][] = [];
  let i = 0;
  let j = 0;
  while (i < a.length && j < b.length) {
    if (a[i] === b[j]) {
      matches.push([i++, j++]);
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) {
      i++;
    } else {
      j++;
    }
  }
  return matches;
}

type MarkdownChange = {
  beforeLine: number;
  afterLine: number;
  before: string[];
  after: string[];
};

export function compareMarkdownLines(before: string, after: string) {
  const oldLines = before ? before.replace(/\r\n?/g, "\n").split("\n") : [];
  const newLines = after ? after.replace(/\r\n?/g, "\n").split("\n") : [];
  let start = 0;
  let oldEnd = oldLines.length;
  let newEnd = newLines.length;
  while (start < oldEnd && start < newEnd && oldLines[start] === newLines[start]) start++;
  while (oldEnd > start && newEnd > start && oldLines[oldEnd - 1] === newLines[newEnd - 1]) {
    oldEnd--;
    newEnd--;
  }

  const oldLength = oldEnd - start;
  const newLength = newEnd - start;
  const grouped = oldLength * newLength > 1_000_000;
  const matches = !grouped && oldLength && newLength
    ? matchingIndices(oldLines.slice(start, oldEnd), newLines.slice(start, newEnd))
    : [];
  const changes: MarkdownChange[] = [];
  let oldStart = start;
  let newStart = start;
  function addChange(oldStop: number, newStop: number) {
    if (oldStart === oldStop && newStart === newStop) return;
    changes.push({
      beforeLine: oldStart + 1,
      afterLine: newStart + 1,
      before: oldLines.slice(oldStart, oldStop),
      after: newLines.slice(newStart, newStop),
    });
  }

  for (const [i, j] of matches) {
    addChange(start + i, start + j);
    oldStart = start + i + 1;
    newStart = start + j + 1;
  }
  addChange(oldEnd, newEnd);
  return { changes, grouped };
}

/**
 * 将新旧两版 Markdown 逐块对比，标出新增（new）和改动（changed）的块。
 */
export function diffMarkdownBlocks(
  prevMarkdown: string | null | undefined,
  nextMarkdown: string,
): DiffedMarkdownBlock[] {
  const nextBlocks = splitMarkdownBlocks(nextMarkdown);
  if (nextBlocks.length === 0) return [];
  if (!prevMarkdown || !prevMarkdown.trim()) {
    return nextBlocks.map((text, index) => ({ id: `d-${index}`, text, state: "new" }));
  }

  const prevBlocks = splitMarkdownBlocks(prevMarkdown);
  const a = prevBlocks.map(normalizeBlock);
  const b = nextBlocks.map(normalizeBlock);
  const m = a.length;
  const n = b.length;

  // 若块数特别多，退化为集合对比避免 O(m*n) 开销
  if (m * n > 40_000) {
    const prevSet = new Set(a);
    return nextBlocks.map((text, index) => ({
      id: `d-${index}`,
      text,
      state: prevSet.has(b[index]!) ? "same" : "changed",
    }));
  }

  const matches = matchingIndices(a, b);
  const matchedNext = new Set(matches.map(([, index]) => index));

  // 把未匹配的旧块位置用来区分「改」和「新」
  const unmatchedPrevCount = m - matches.length;
  let consumedPrevDiffs = 0;

  return nextBlocks.map((text, index) => {
    if (matchedNext.has(index)) {
      return { id: `d-${index}`, text, state: "same" };
    }
    const state: "new" | "changed" =
      consumedPrevDiffs < unmatchedPrevCount ? "changed" : "new";
    consumedPrevDiffs++;
    return { id: `d-${index}`, text, state };
  });
}

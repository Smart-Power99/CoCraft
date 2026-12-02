const heading = /^ {0,3}#{1,6}(?:[ \t]+|$)/;
const setextUnderline = /^ {0,3}(?:=+|-+)[ \t]*$/;
const listItem = /^ {0,3}(?:[-+*]|\d{1,9}[.)])[ \t]/;
const listContinuation = /^(?: {2}|\t).*\S/;
const quote = /^ {0,3}>/;
const fence = /^ {0,3}(`{3,}|~{3,})(.*)$/;
const indentedCode = /^(?: {4}|\t).*\S/;
const rule = /^ {0,3}(?:(?:\*[ \t]*){3,}|(?:-[ \t]*){3,}|(?:_[ \t]*){3,})$/;

function tableCells(line) {
  const row = line?.trim().replace(/\\[\\|]/g, "_");
  if (!row?.includes("|")) return null;
  const cells = row.split("|");
  if (!cells[0]) cells.shift();
  if (!cells.at(-1)) cells.pop();
  return cells.length ? cells : null;
}

function blockType(lines, index) {
  const line = lines[index];
  if (!line?.trim()) return null;
  if (heading.test(line)) return "heading";
  if (fence.test(line) || indentedCode.test(line)) return "code";
  if (rule.test(line)) return "rule";
  if (listItem.test(line)) return "list";
  if (quote.test(line)) return "quote";
  const cells = tableCells(line);
  const alignment = cells && tableCells(lines[index + 1]);
  if (alignment && alignment.length === cells.length && alignment.every(cell => /^:?-+:?$/.test(cell.trim()))) {
    return "table";
  }
  if (setextUnderline.test(lines[index + 1] ?? "")) return "heading";
  return "paragraph";
}

export const markdownType = text => blockType(text.split(/\r\n|[\r\n]/), 0) ?? "paragraph";

function groupEnd(lines, end, contains) {
  while (end < lines.length) {
    let next = end;
    while (next < lines.length && !lines[next].trim()) next++;
    if (next === lines.length || !contains(lines[next])) break;
    end = next + 1;
  }
  return end;
}

function blockEnd(lines, start, type) {
  let end = start + 1;
  switch (type) {
    case "heading":
      return heading.test(lines[start]) ? end : end + 1;
    case "code": {
      const opening = lines[start].match(fence);
      if (!opening) return groupEnd(lines, end, line => indentedCode.test(line));
      const marker = opening[1];
      while (end < lines.length) {
        const closing = lines[end++].match(fence);
        if (closing && closing[1].startsWith(marker) && !closing[2].trim()) break;
      }
      break;
    }
    case "list":
      return groupEnd(lines, end, line => !rule.test(line) && (listItem.test(line) || listContinuation.test(line)));
    case "quote":
      while (end < lines.length && quote.test(lines[end])) end++;
      break;
    case "table":
      end++;
      while (blockType(lines, end) === "paragraph" && tableCells(lines[end])) end++;
      break;
    case "paragraph":
      while (blockType(lines, end) === "paragraph") end++;
      break;
  }
  return end;
}

const blockKey = ({ type, text }) => type + "\n" + text;

function uniqueBlocks(blocks) {
  const result = new Map();
  for (const block of blocks) {
    const key = blockKey(block);
    result.set(key, result.has(key) ? null : block.id);
  }
  return result;
}

export function splitMarkdown(markdown, previousBlocks = null) {
  const source = Array.from(markdown.matchAll(/([^\r\n]*)(?:\r\n|[\r\n])|([^\r\n]+)$/g), match => ({
    text: match[1] ?? match[2], start: match.index,
  }));
  const lines = source.map(line => line.text);
  const blocks = [];
  let lastEnd = 0;
  for (let start = 0; start < source.length;) {
    const type = blockType(lines, start);
    if (!type) {
      start++;
      continue;
    }
    const end = blockEnd(lines, start, type);
    const offset = source[start].start;
    const last = source[end - 1];
    const text = markdown.slice(offset, last.start + last.text.length);
    const id = (previousBlocks ? "R" : "B") + String(blocks.length + 1).padStart(7, "0");
    blocks.push({ id, type, text, separator: markdown.slice(lastEnd, offset) });
    lastEnd = last.start + last.text.length;
    start = end;
  }

  if (previousBlocks) {
    // 只复用两版中可唯一定位的原样块。已改写的块或重复块不会成为覆盖人工内容的目标。
    const previous = uniqueBlocks(previousBlocks);
    const current = uniqueBlocks(blocks);
    for (const block of blocks) {
      const key = blockKey(block);
      if (current.get(key) && previous.get(key)) block.id = previous.get(key);
    }
  }
  const prefix = blocks.length ? blocks[0].separator : markdown;
  const eol = markdown.match(/\r\n|[\r\n]/)?.[0] ?? "\n";
  blocks.forEach((block, index) => { block.previousId = blocks[index - 1]?.id; });
  return { blocks, prefix, suffix: blocks.length ? markdown.slice(lastEnd) : "", eol };
}

export function joinMarkdown({ blocks, prefix, suffix, eol }) {
  let markdown = prefix;
  for (const [index, block] of blocks.entries()) {
    if (index) markdown += blocks[index - 1].id === block.previousId ? block.separator : eol.repeat(2);
    markdown += block.text;
  }
  return markdown + suffix;
}

export function workHeading(block) {
  return block?.type === "heading" ? /^#{1,3}[ \t]+([^\r\n]+)/.exec(block.text)?.[1].trim() : undefined;
}

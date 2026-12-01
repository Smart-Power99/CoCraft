import { createHash, randomInt } from "node:crypto";

export const BLOCK_TYPES = ["heading", "paragraph", "list", "quote", "table", "code"];
export const LIMITS = { maxBlocks: 400, maxText: 8000, maxTitle: 60 };

const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
const headingPrefix = /^#{1,3} /;

export class BlockError extends Error {
  constructor(message) {
    super(message);
    this.name = "BlockError";
    this.code = "block_invalid";
  }
}

export function normalizeText(text) {
  return text.replace(/\r\n?/g, "\n").trim();
}

export function blockHash(type, text) {
  return createHash("sha256").update(`${type}\n${normalizeText(text)}`).digest("hex");
}

export function newBlockId() {
  return Array.from({ length: 8 }, () => alphabet[randomInt(alphabet.length)]).join("");
}

export function isBlockId(id) {
  return typeof id === "string" && /^[0-9A-Za-z]{8}$/.test(id);
}

export function validateBlocks(blocks, limits = LIMITS) {
  const { maxBlocks = LIMITS.maxBlocks, maxText = LIMITS.maxText } = limits;
  if (!Array.isArray(blocks)) throw new BlockError("块列表必须是数组");
  if (blocks.length > maxBlocks) throw new BlockError(`作品最多包含 ${maxBlocks} 块`);

  const seen = new Set();
  const normalized = [];
  for (const block of blocks) {
    if (!block || typeof block !== "object") throw new BlockError("每个块必须是对象");
    const { id, type, text } = block;
    if (!isBlockId(id)) throw new BlockError("块 id 必须是 8 位字母或数字");
    if (seen.has(id)) throw new BlockError(`块 id 重复（${id}）`);
    if (!BLOCK_TYPES.includes(type)) throw new BlockError(`块类型无效（${id}）`);
    if (typeof text !== "string") throw new BlockError(`块文本必须是字符串（${id}）`);
    const content = normalizeText(text);
    if (type === "heading" && !headingPrefix.test(content)) {
      throw new BlockError(`标题块必须以「# 」「## 」或「### 」开头（${id}）`);
    }
    if (Array.from(content).length > maxText) throw new BlockError(`单块最多 ${maxText} 个字符（${id}）`);
    seen.add(id);
    normalized.push({ id, type, text: content });
  }
  return normalized;
}

export function validateTitle(title) {
  if (typeof title !== "string") throw new BlockError("作品标题必须是字符串");
  const normalized = title.trim();
  if (!normalized || Array.from(normalized).length > LIMITS.maxTitle) {
    throw new BlockError(`作品标题须为 1–${LIMITS.maxTitle} 个字符`);
  }
  return normalized;
}

const headingLine = /^ {0,3}#{1,3} \s*\S/;
const listItem = /^ {0,3}(?:[-+*]|\d+[.)])[ \t]/;
const listContinuation = /^(?: {2}|\t).*\S/;
const quoteLine = /^ {0,3}>/;
const openingFence = /^ {0,3}(`{3,})[^`]*$/;
const closingFence = /^ {0,3}(`{3,})[ \t]*$/;

function tableCells(line) {
  if (!line) return null;
  // 转义的竖线留在单元格里。
  const row = line.trim().replace(/\\[\\|]/g, "_");
  if (!row.includes("|")) return null;
  const cells = row.split("|");
  if (cells[0] === "") cells.shift();
  if (cells.at(-1) === "") cells.pop();
  return cells.length ? cells : null;
}

function lineType(lines, index) {
  const line = lines[index];
  if (!line.trim()) return null;
  if (headingLine.test(line)) return "heading";
  if (openingFence.test(line)) return "code";
  if (listItem.test(line)) return "list";
  if (quoteLine.test(line)) return "quote";

  const columns = tableCells(line);
  const alignment = columns && tableCells(lines[index + 1]);
  if (alignment && alignment.length === columns.length && alignment.every(cell => /^:?-+:?$/.test(cell.trim()))) {
    return "table";
  }
  return "paragraph";
}

function blockEnd(lines, start, type) {
  let end = start + 1;
  switch (type) {
    case "code": {
      const width = lines[start].match(openingFence)[1].length;
      while (end < lines.length) {
        const closing = lines[end++].match(closingFence);
        if (closing && closing[1].length >= width) break;
      }
      break;
    }
    case "list":
      while (end < lines.length && (listItem.test(lines[end]) || listContinuation.test(lines[end]))) end++;
      break;
    case "quote":
      while (end < lines.length && quoteLine.test(lines[end])) end++;
      break;
    case "table":
      end++; // 表头的分隔行属于表格。
      while (end < lines.length && lineType(lines, end) === "paragraph" && tableCells(lines[end])) end++;
      break;
    case "paragraph":
      while (end < lines.length && lineType(lines, end) === "paragraph") end++;
      break;
  }
  return end;
}

export function splitMarkdown(md) {
  const lines = md.replace(/\r\n?/g, "\n").split("\n");
  const blocks = [];
  const seen = new Set();
  let start = 0;
  while (start < lines.length) {
    const type = lineType(lines, start);
    if (!type) {
      start++;
      continue;
    }
    const end = blockEnd(lines, start, type);
    let id = newBlockId();
    while (seen.has(id)) id = newBlockId();
    seen.add(id);
    blocks.push({ id, type, text: normalizeText(lines.slice(start, end).join("\n")) });
    start = end;
  }
  return blocks;
}

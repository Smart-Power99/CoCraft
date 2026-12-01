import type { Block, DiffEntry } from "../api/artifacts";

export const MAX_BLOCKS = 400;
export const MAX_BLOCK_LENGTH = 8_000;
export const MAX_TITLE_LENGTH = 60;
export const HEADING_PREFIX = /^#{1,3} /;

export function isValidHeadingText(text: string): boolean {
  return HEADING_PREFIX.test(text.replace(/\r\n?/g, "\n").trim());
}

export function sameBlock(a: Block | null, b: Block | null): boolean {
  return a === b || (!!a && !!b && a.type === b.type && a.text === b.text);
}

// A longest increasing subsequence of the old positions leaves shifted neighbors unmarked.
function movedBlocks(before: Block[], after: Block[]): Set<string> {
  const positions = new Map(before.map((block, index) => [block.id, index]));
  const common = after.flatMap(({ id }) => (positions.has(id) ? [{ id, index: positions.get(id)! }] : []));
  if (common.every(({ index }, i) => i === 0 || common[i - 1]!.index < index)) return new Set();
  const lengths = common.map(() => 1);
  const parents = common.map(() => -1);
  let longest = -1;
  for (let i = 0; i < common.length; i++) {
    for (let j = 0; j < i; j++) {
      if (common[j]!.index < common[i]!.index && lengths[j]! + 1 > lengths[i]!) {
        lengths[i] = lengths[j]! + 1;
        parents[i] = j;
      }
    }
    if (longest < 0 || lengths[i]! > lengths[longest]!) longest = i;
  }
  const moved = new Set(common.map(({ id }) => id));
  for (let i = longest; i >= 0; i = parents[i]!) moved.delete(common[i]!.id);
  return moved;
}

export function compareBlocks(before: Block[], after: Block[]): DiffEntry[] {
  const old = new Map(before.map((block) => [block.id, block]));
  const current = new Set(after.map(({ id }) => id));
  const moved = movedBlocks(before, after);
  const removedBefore = new Map<string | null, DiffEntry[]>();
  let removed: DiffEntry[] = [];
  for (const block of before) {
    if (current.has(block.id)) {
      if (removed.length) removedBefore.set(block.id, removed);
      removed = [];
    } else {
      removed.push({ id: block.id, status: "removed", from: block, to: null });
    }
  }

  const entries = after.flatMap((block): DiffEntry[] => {
    const from = old.get(block.id) ?? null;
    let status: DiffEntry["status"] = "same";
    if (!from) status = "added";
    else if (!sameBlock(from, block)) status = "changed";
    else if (moved.has(block.id)) status = "moved";
    return [...(removedBefore.get(block.id) ?? []), { id: block.id, status, from, to: block }];
  });
  return [...entries, ...removed];
}

export function restoreBlock(blocks: Block[], baseline: Block[], entry: DiffEntry): Block[] {
  const original = entry.from;
  if (!original) return blocks.filter(({ id }) => id !== entry.id);
  if (entry.status === "changed") return blocks.map((block) => (block.id === entry.id ? original : block));

  const result = blocks.filter(({ id }) => id !== original.id);
  const index = baseline.findIndex(({ id }) => id === original.id);
  for (const next of baseline.slice(index + 1)) {
    const insertion = result.findIndex(({ id }) => id === next.id);
    if (insertion < 0) continue;
    result.splice(insertion, 0, original);
    return result;
  }
  result.push(original);
  return result;
}

export function newBlockId(blocks: Block[]): string {
  const alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz";
  const existing = new Set(blocks.map(({ id }) => id));
  for (;;) {
    let id = "";
    while (id.length < 8) {
      for (const byte of crypto.getRandomValues(new Uint8Array(12))) {
        if (byte < 248) id += alphabet[byte % alphabet.length];
        if (id.length === 8) break;
      }
    }
    if (!existing.has(id)) return id;
  }
}

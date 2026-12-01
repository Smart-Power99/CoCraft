function readBlock(id, hash, blockOf) {
  const { type, text } = blockOf(hash);
  return { id, type, text };
}

function longestCommonSubsequence(from, to) {
  if (from.every((id, index) => id === to[index])) return new Set(from);

  const lengths = Array.from({ length: from.length + 1 }, () => new Uint16Array(to.length + 1));
  for (let i = from.length - 1; i >= 0; i--) {
    for (let j = to.length - 1; j >= 0; j--) {
      lengths[i][j] = from[i] === to[j]
        ? 1 + lengths[i + 1][j + 1]
        : Math.max(lengths[i + 1][j], lengths[i][j + 1]);
    }
  }

  const ids = new Set();
  let i = 0;
  let j = 0;
  while (i < from.length && j < to.length) {
    if (from[i] === to[j]) {
      ids.add(from[i]);
      i++;
      j++;
    } else if (lengths[i + 1][j] >= lengths[i][j + 1]) {
      // 等长时优先匹配目标版本中靠前的块。
      i++;
    } else {
      j++;
    }
  }
  return ids;
}

export function diffTrees({ from, to, blockOf }) {
  const fromTree = from?.tree ?? [];
  const fromHashes = new Map(fromTree.map(({ id, hash }) => [id, hash]));
  const toIds = new Set(to.tree.map(({ id }) => id));
  const fromCommon = [];
  const removedAfter = new Map();
  let previous = null;
  for (const { id, hash } of fromTree) {
    if (toIds.has(id)) {
      fromCommon.push(id);
      previous = id;
      continue;
    }
    // 连续删除的块共享同一个前驱，组内沿用旧版本的顺序。
    const removed = removedAfter.get(previous) ?? [];
    removed.push({ id, status: "removed", from: readBlock(id, hash, blockOf), to: null });
    removedAfter.set(previous, removed);
  }

  const toCommon = to.tree.map(({ id }) => id).filter(id => fromHashes.has(id));
  const inOrder = longestCommonSubsequence(fromCommon, toCommon);
  const stats = { added: 0, removed: fromTree.length - fromCommon.length, changed: 0 };
  const entries = removedAfter.get(null) ?? [];
  for (const { id, hash } of to.tree) {
    const oldHash = fromHashes.get(id);
    const after = readBlock(id, hash, blockOf);
    let before = null;
    let status;
    if (oldHash === undefined) {
      status = "added";
      stats.added++;
    } else if (oldHash !== hash) {
      status = "changed";
      before = readBlock(id, oldHash, blockOf);
      stats.changed++;
    } else {
      status = inOrder.has(id) ? "same" : "moved";
      before = { ...after };
    }
    entries.push({ id, status, from: before, to: after }, ...(removedAfter.get(id) ?? []));
  }
  return { entries, stats };
}

export function changedCount(stats) {
  return stats.added + stats.removed + stats.changed;
}

export function describeChange({ entries, blockOf }) {
  const changes = entries.filter(({ status }) => status === "added" || status === "removed" || status === "changed");
  const count = changes.length;
  if (count === 0) {
    const moved = entries.filter(({ status }) => status === "moved").length;
    return moved ? `调整了 ${moved} 块的顺序` : "没有块改动";
  }
  if (changes.every(({ status }) => status === "added")) return `新增 ${count} 块`;
  if (changes.every(({ status }) => status === "removed")) return `删了 ${count} 块`;

  const blocks = changes.map(({ from, to }) => to ?? from);
  const heading = blocks.find(({ type }) => type === "heading");
  const excerpt = heading
    ? heading.text.replace(/^#{1,3} /, "")
    : Array.from(blocks[0].text).slice(0, 12).join("");
  const label = excerpt.replace(/\s+/g, " ").trim();
  if (!label) return `改了 ${count} 块`;
  return count === 1 ? `改了「${label}」` : `改了「${label}」等 ${count} 块`;
}

export function blame({ headVersionId, getVersion }) {
  const head = headVersionId == null ? null : getVersion(headVersionId);
  if (!head) return new Map();

  const pending = new Map(head.tree.map(({ id, hash }) => [id, hash]));
  const byId = new Map();
  let current = head;
  while (pending.size > 0) {
    const parent = current.parentId == null ? null : getVersion(current.parentId);
    const parentHashes = new Map(parent?.tree.map(({ id, hash }) => [id, hash]));
    // 尚未归属的块在已遍历版本中的 hash 都与主线相同。
    for (const [id, hash] of pending) {
      if (parentHashes.get(id) === hash) continue;
      byId.set(id, {
        n: current.n,
        versionId: current.id,
        authorKind: current.authorKind,
        authorId: current.authorId,
        at: current.createdAt,
      });
      pending.delete(id);
    }
    current = parent;
  }
  return new Map(head.tree.map(({ id }) => [id, byId.get(id)]));
}

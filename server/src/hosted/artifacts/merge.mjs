import { BlockError, blockHash, validateBlocks } from "./blocks.mjs";

function hashesOf(tree) {
  return new Map(tree.map(({ id, hash }) => [id, hash]));
}

function readBlock(id, hash, blockOf) {
  if (hash === null) return null;
  const { type, text } = blockOf(hash);
  return { id, type, text };
}

function resolveHash(id, resolution, mine, theirs, newBlocks) {
  if (resolution === "mine") return mine;
  if (resolution === "theirs") return theirs;
  if (!resolution || typeof resolution !== "object" || Array.isArray(resolution)) {
    throw new BlockError(`块冲突处理选项无效（${id}）`);
  }
  const [{ type, text }] = validateBlocks([{ id, type: resolution.type, text: resolution.text }]);
  const hash = blockHash(type, text);
  newBlocks.push({ hash, type, text });
  return hash;
}

function reordered(basePositions, hashes) {
  let previous = -1;
  for (const id of hashes.keys()) {
    const position = basePositions.get(id);
    if (position === undefined) continue;
    if (position < previous) return true;
    previous = position;
  }
  return false;
}

function mergeOrder(base, mine, theirs, chosen) {
  const order = [...theirs.keys()].filter(id => chosen.has(id));
  const basePositions = new Map([...base.keys()].map((id, index) => [id, index]));
  if (!reordered(basePositions, theirs) && reordered(basePositions, mine)) {
    // 只重排共同块的槽位，对方独有的块保留在骨架里。
    const shared = [...mine.keys()].filter(id => theirs.has(id) && chosen.has(id));
    let index = 0;
    for (let slot = 0; slot < order.length; slot++) {
      if (mine.has(order[slot])) order[slot] = shared[index++];
    }
  }

  // 先排好骨架，再按草稿中的前驱插入骨架里缺少的块。
  let previous = null;
  for (const id of mine.keys()) {
    if (!chosen.has(id)) continue;
    if (!theirs.has(id)) {
      const index = previous === null ? 0 : order.indexOf(previous) + 1;
      order.splice(index, 0, id);
    }
    previous = id;
  }
  return order.map(id => ({ id, hash: chosen.get(id) }));
}

export function merge3({ base, ours, theirs, blockOf, resolutions }) {
  const baseHashes = hashesOf(base.tree);
  const mineHashes = hashesOf(ours.tree);
  const theirHashes = hashesOf(theirs.tree);
  const ids = new Set([...baseHashes.keys(), ...mineHashes.keys(), ...theirHashes.keys()]);
  const chosen = new Map();
  const conflicts = [];
  const newBlocks = [];

  for (const id of ids) {
    const b = baseHashes.get(id) ?? null;
    const o = mineHashes.get(id) ?? null;
    const t = theirHashes.get(id) ?? null;
    let hash;
    if (o === t || t === b) {
      hash = o;
    } else if (o === b) {
      hash = t;
    } else if (resolutions && Object.hasOwn(resolutions, id)) {
      hash = resolveHash(id, resolutions[id], o, t, newBlocks);
    } else {
      let kind = "both_changed";
      if (o === null) kind = "deleted_changed";
      else if (t === null) kind = "changed_deleted";
      conflicts.push({
        blockId: id,
        kind,
        base: readBlock(id, b, blockOf),
        mine: readBlock(id, o, blockOf),
        theirs: readBlock(id, t, blockOf),
      });
      hash = t;
    }
    if (hash !== null) chosen.set(id, hash);
  }

  const title = theirs.title === base.title ? ours.title : theirs.title;
  const tree = mergeOrder(baseHashes, mineHashes, theirHashes, chosen);
  return { title, tree, conflicts, newBlocks };
}

export function sameTree(a, b) {
  return a.length === b.length && a.every(({ id, hash }, index) => id === b[index].id && hash === b[index].hash);
}

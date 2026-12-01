import assert from "node:assert/strict";
import { test } from "node:test";
import { blockHash } from "../src/hosted/artifacts/blocks.mjs";
import { blame } from "../src/hosted/artifacts/diff.mjs";

const idOf = token => token.split(":", 1)[0].padStart(8, "0");

function treeOf(tokens) {
  return tokens.map(token => ({ id: idOf(token), hash: blockHash("paragraph", token) }));
}

function version(n, parentId, tokens, fields = {}) {
  return {
    id: `v${n}`, n, parentId, tree: treeOf(tokens), authorKind: "user", authorId: `作者${n}`,
    createdAt: new Date(Date.UTC(2026, 0, n)).toISOString(), ...fields,
  };
}

function history(...versions) {
  const byId = new Map(versions.map(item => [item.id, item]));
  const visited = [];
  const getVersion = id => {
    visited.push(id);
    return byId.get(id) ?? null;
  };
  return { getVersion, visited };
}

function attributions(...pairs) {
  return pairs.map(([token, item]) => [idOf(token), {
    n: item.n, versionId: item.id, authorKind: item.authorKind, authorId: item.authorId, at: item.createdAt,
  }]);
}

test("线性历史中的新增和修改归给最近变更的作者，移动和改标题保留归属", () => {
  const v1 = version(1, null, ["a", "b", "x"]);
  const v2 = version(2, v1.id, ["a", "b", "c"]);
  const v3 = version(3, v2.id, ["a", "b:更新", "c"], { authorKind: "ai", authorId: null });
  const v4 = version(4, v3.id, ["b:更新", "a", "c"], { title: "新标题" });
  const { getVersion, visited } = history(v1, v2, v3, v4);
  const result = blame({ headVersionId: v4.id, getVersion });
  assert.deepEqual([...result], attributions(["b", v3], ["a", v1], ["c", v2]));
  assert.deepEqual(visited, [v4.id, v3.id, v2.id, v1.id]);
});

test("合并的新内容归到并入主线的版本，沿 parentId 遍历", () => {
  const v1 = version(1, null, ["a", "b", "c"]);
  const v2 = version(2, v1.id, ["a:主线更新", "b", "c"]);
  const branch = version(3, v1.id, ["a", "b:分支更新", "c"]);
  const merged = version(4, v2.id, ["a:主线更新", "b:分支更新", "c"], { mergedFrom: branch.id });
  const { getVersion, visited } = history(v1, v2, branch, merged);
  const result = blame({ headVersionId: merged.id, getVersion });
  assert.deepEqual([...result], attributions(["a", v2], ["b", merged], ["c", v1]));
  assert.deepEqual(visited, [merged.id, v2.id, v1.id]);
});

test("回到旧版本后，恢复的内容及重新出现的块归到回滚版本", () => {
  const v1 = version(1, null, ["a:旧内容", "b:将删内容", "d"]);
  const v2 = version(2, v1.id, ["a:新内容", "c", "d"]);
  const reverted = version(3, v2.id, ["a:旧内容", "b:将删内容", "d"], { revertedFrom: v1.n });
  const next = version(4, reverted.id, ["a:旧内容", "b:将删内容", "d", "e"]);
  const { getVersion } = history(v1, v2, reverted, next);
  assert.deepEqual([...blame({ headVersionId: reverted.id, getVersion })],
    attributions(["a", reverted], ["b", reverted], ["d", v1]));
  assert.deepEqual([...blame({ headVersionId: next.id, getVersion })],
    attributions(["a", reverted], ["b", reverted], ["d", v1], ["e", next]));
});

test("所有块均已找到作者时结束遍历，空作品直接返回", () => {
  const v1 = version(1, null, ["a"]);
  const v2 = version(2, v1.id, ["b"]);
  const v3 = version(3, v2.id, ["c"]);
  const empty = version(4, v3.id, []);
  const { getVersion, visited } = history(v1, v2, v3, empty);
  assert.deepEqual([...blame({ headVersionId: v3.id, getVersion })], attributions(["c", v3]));
  assert.deepEqual(visited, [v3.id, v2.id]);
  assert.deepEqual(blame({ headVersionId: empty.id, getVersion }), new Map());
  assert.deepEqual(visited, [v3.id, v2.id, empty.id]);
  assert.deepEqual(blame({ headVersionId: "missing", getVersion }), new Map());
});

test("12,000 条版本的历史只按父链读取一遍", () => {
  const first = version(1, null, ["a", "b", "c"]);
  const last = version(12_000, "v11999", ["a", "b:末次更新", "c"]);
  let next = last.n;
  const result = blame({
    headVersionId: last.id,
    getVersion(id) {
      assert.equal(id, `v${next}`);
      const n = next--;
      if (n === last.n) return last;
      return { ...first, id, n, parentId: n === 1 ? null : `v${n - 1}` };
    },
  });
  assert.equal(next, 0);
  assert.deepEqual([...result], attributions(["a", first], ["b", last], ["c", first]));
});

import assert from "node:assert/strict";
import { test } from "node:test";
import { BlockError, blockHash } from "../src/hosted/artifacts/blocks.mjs";
import { merge3, sameTree } from "../src/hosted/artifacts/merge.mjs";

function block(token) {
  const [key] = token.split(":");
  return { id: key.padStart(8, "0"), type: "paragraph", text: token };
}

function fixtures() {
  const contents = new Map();
  function snapshot(tokens, title = "活动方案") {
    const tree = tokens.map(token => {
      const { id, type, text } = block(token);
      const hash = blockHash(type, text);
      contents.set(hash, { type, text });
      return Object.freeze({ id, hash });
    });
    return Object.freeze({ title, tree: Object.freeze(tree) });
  }
  const blockOf = hash => contents.get(hash);
  return { snapshot, blockOf };
}

const merges = [
  {
    name: "快进时保留草稿中的改动、删除、重排和插入",
    base: ["a", "b", "c", "d"],
    ours: ["c:我改", "x", "a", "b", "y"],
    theirs: ["a", "b", "c", "d"],
    expected: ["c:我改", "x", "a", "b", "y"],
  },
  {
    name: "两人改不同块",
    base: ["a", "b", "c"],
    ours: ["a:我改", "b", "c"],
    theirs: ["a", "b:他改", "c"],
    expected: ["a:我改", "b:他改", "c"],
  },
  {
    name: "两人做同样的修改和删除",
    base: ["a", "b", "c"],
    ours: ["a:已改", "c"],
    theirs: ["a:已改", "c"],
    expected: ["a:已改", "c"],
  },
  {
    name: "一边新增连续块，一边删除新增位置前的块",
    base: ["a", "b", "c"],
    ours: ["a", "b", "x", "y", "c"],
    theirs: ["a", "c", "z"],
    expected: ["a", "x", "y", "c", "z"],
  },
  {
    name: "新增位置前面没有可用的块",
    base: ["a", "b"],
    ours: ["x", "a", "y", "b"],
    theirs: ["z", "b"],
    expected: ["x", "y", "z", "b"],
  },
  {
    name: "我调整顺序，对方增删的块不影响共同块重排",
    base: ["a", "b", "c", "d", "e"],
    ours: ["c", "x", "b", "a", "d", "e"],
    theirs: ["a", "t", "b", "c:他改", "e"],
    expected: ["c:他改", "x", "t", "b", "a", "e"],
  },
  {
    name: "两边都调整顺序时按对方顺序插入我的块",
    base: ["a", "b", "c"],
    ours: ["b", "a", "x", "c"],
    theirs: ["c", "b", "a"],
    expected: ["c", "b", "a", "x"],
  },
  {
    name: "从空基线合并两边新增且只保留一份相同的新块",
    base: [],
    ours: ["x", "s", "y"],
    theirs: ["z", "s"],
    expected: ["x", "z", "s", "y"],
  },
];

for (const fixture of merges) {
  test(`合并：${fixture.name}`, () => {
    const { snapshot, blockOf } = fixtures();
    const result = merge3({
      base: snapshot(fixture.base), ours: snapshot(fixture.ours), theirs: snapshot(fixture.theirs), blockOf,
    });
    assert.deepEqual(result, { ...snapshot(fixture.expected), conflicts: [], newBlocks: [] });
  });
}

for (const [name, ours, theirs, expected] of [
  ["我改", "我的标题", "活动方案", "我的标题"],
  ["对方改", "活动方案", "他的标题", "他的标题"],
  ["双方改成一样", "新标题", "新标题", "新标题"],
  ["双方改成不同的标题", "我的标题", "他的标题", "他的标题"],
]) {
  test(`标题三方合并：${name}`, () => {
    const { snapshot, blockOf } = fixtures();
    const base = snapshot(["a"]);
    const result = merge3({ base, ours: snapshot(["a"], ours), theirs: snapshot(["a"], theirs), blockOf });
    assert.deepEqual(result, { ...base, title: expected, conflicts: [], newBlocks: [] });
  });
}

const conflictCases = [
  ["both_changed", "b:我改", "b:他改"],
  ["changed_deleted", "b:我改", null],
  ["deleted_changed", null, "b:他改"],
];

for (const [kind, mine, theirs] of conflictCases) {
  const withMiddle = middle => ["a", ...(middle === null ? [] : [middle]), "c"];
  const blockId = block("b").id;

  test(`冲突 ${kind} 返回原块和两边全文`, () => {
    const { snapshot, blockOf } = fixtures();
    const base = snapshot(["a", "b", "c"]);
    const ours = snapshot(withMiddle(mine));
    const head = snapshot(withMiddle(theirs));
    const result = merge3({ base, ours, theirs: head, blockOf });
    assert.deepEqual(result, {
      ...head,
      conflicts: [{ blockId, kind, base: block("b"), mine: mine && block(mine), theirs: theirs && block(theirs) }],
      newBlocks: [],
    });
  });

  for (const [choice, kept] of [["mine", mine], ["theirs", theirs]]) {
    test(`冲突 ${kind} 采用 ${choice}（${kept === null ? "删除" : "保留"}）`, () => {
      const { snapshot, blockOf } = fixtures();
      const result = merge3({
        base: snapshot(["a", "b", "c"]), ours: snapshot(withMiddle(mine)), theirs: snapshot(withMiddle(theirs)),
        blockOf, resolutions: { [blockId]: choice },
      });
      assert.deepEqual(result, { ...snapshot(withMiddle(kept)), conflicts: [], newBlocks: [] });
    });
  }

  test(`冲突 ${kind} 采用新内容并保留块 id 与位置`, () => {
    const { snapshot, blockOf } = fixtures();
    const base = snapshot(["a", "b", "c"]);
    const after = { type: "heading", text: "## 合并\n新内容" };
    const hash = blockHash(after.type, after.text);
    const result = merge3({
      base, ours: snapshot(withMiddle(mine)), theirs: snapshot(withMiddle(theirs)), blockOf,
      resolutions: { [blockId]: { type: "heading", text: "  ## 合并\r\n新内容  " } },
    });
    assert.deepEqual(result, {
      title: base.title, tree: [base.tree[0], { id: blockId, hash }, base.tree[2]],
      conflicts: [], newBlocks: [{ hash, ...after }],
    });
  });
}

test("只返回未处理的冲突，忽略继承属性和无冲突的处理项", () => {
  const { snapshot, blockOf } = fixtures();
  const resolutions = Object.create({ toString: "mine" });
  resolutions[block("a").id] = "mine";
  resolutions[block("b").id] = "theirs";
  const result = merge3({
    base: snapshot(["a", "b", "toString"]),
    ours: snapshot(["a:我改", "b:我改", "toString:我改"]),
    theirs: snapshot(["a:他改", "b", "toString:他改"]),
    blockOf, resolutions,
  });
  assert.deepEqual(result.tree, snapshot(["a:我改", "b:我改", "toString:他改"]).tree);
  assert.deepEqual(result.conflicts.map(conflict => conflict.blockId), ["toString"]);
  assert.deepEqual(result.newBlocks, []);
});

test("两个来源为同一新 id 给出不同内容时返回无基线冲突", () => {
  const { snapshot, blockOf } = fixtures();
  const result = merge3({
    base: snapshot([]), ours: snapshot(["x:我改"]), theirs: snapshot(["x:他改"]), blockOf,
  });
  assert.deepEqual(result.conflicts, [{
    blockId: block("x").id, kind: "both_changed", base: null, mine: block("x:我改"), theirs: block("x:他改"),
  }]);
});

test("冲突处理拒绝非法选项及非法新块", () => {
  const { snapshot, blockOf } = fixtures();
  const input = { base: snapshot(["a"]), ours: snapshot(["a:我改"]), theirs: snapshot(["a:他改"]), blockOf };
  for (const resolution of ["other", null, { type: "heading", text: "没有井号" }]) {
    assert.throws(() => merge3({ ...input, resolutions: { [block("a").id]: resolution } }), BlockError);
  }
});

test("sameTree 同时比较长度、id 顺序和哈希", () => {
  const { snapshot } = fixtures();
  const { tree } = snapshot(["a", "b"]);
  assert.equal(sameTree(tree, snapshot(["a", "b"], "无关标题").tree), true);
  assert.equal(sameTree([], []), true);
  for (const tokens of [["a"], ["b", "a"], ["a:改动", "b"], ["a", "c"]]) {
    assert.equal(sameTree(tree, snapshot(tokens).tree), false);
  }
});

function seededRandom(seed) {
  let state = seed;
  return max => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor(state / 2 ** 32 * max);
  };
}

function randomEdit(tokens, prefix, random) {
  const edited = [];
  for (const token of tokens) {
    const choice = random(5);
    if (choice === 0) continue;
    edited.push(choice < 3 ? `${token}:修改${random(3)}` : token);
  }
  const insertions = random(5);
  for (let index = 0; index < insertions; index++) {
    edited.splice(random(edited.length + 1), 0, `${prefix}${index}`);
  }
  if (random(2)) {
    for (let index = edited.length - 1; index > 0; index--) {
      const other = random(index + 1);
      [edited[index], edited[other]] = [edited[other], edited[index]];
    }
  }
  return edited;
}

test("固定种子随机编辑验证两种快进、id 唯一性和双方仍保留的块", () => {
  const random = seededRandom(0xc0c4af7);
  let withoutConflicts = 0;
  for (let trial = 0; trial < 600; trial++) {
    const { snapshot, blockOf } = fixtures();
    const tokens = Array.from({ length: random(12) }, (_, index) => `b${index}`);
    const base = snapshot(tokens);
    const ours = snapshot(randomEdit(tokens, "x", random), random(2) ? "我的标题" : base.title);
    const theirs = snapshot(randomEdit(tokens, "y", random), random(2) ? "他的标题" : base.title);
    assert.deepEqual(merge3({ base, ours, theirs: base, blockOf }), { ...ours, conflicts: [], newBlocks: [] }, `第 ${trial} 组`);
    assert.deepEqual(merge3({ base, ours: base, theirs, blockOf }), { ...theirs, conflicts: [], newBlocks: [] }, `第 ${trial} 组`);

    const result = merge3({ base, ours, theirs, blockOf });
    const ids = new Set(result.tree.map(({ id }) => id));
    if (result.conflicts.length === 0) {
      withoutConflicts++;
      assert.equal(ids.size, result.tree.length, `第 ${trial} 组`);
    }
    const theirIds = new Set(theirs.tree.map(({ id }) => id));
    for (const { id } of ours.tree) {
      if (theirIds.has(id)) assert.ok(ids.has(id), `第 ${trial} 组缺少块 ${id}`);
    }
  }
  assert.ok(withoutConflicts > 0);
});

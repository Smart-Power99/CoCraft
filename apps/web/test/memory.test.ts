import { test } from "node:test";
import assert from "node:assert/strict";
import { consolidate } from "@cocraft/protocol";
import {
  canExpand,
  expandQuery,
  chooseMemory,
  forRun,
  type Preferences,
} from "../src/lib/memory.ts";
const p: Preferences = {
  enabled: true,
  semantic: true,
  relevantOnly: true,
  historyTurns: -1,
  autoCompact: true,
  thresholdPercent: 80,
  memory: "* 简洁明了\n偏好紫色插画\n技术栈：Rust\nOutput charts",
};
test("uses the original query and expansion independently and respects pins, caps and opt-out", () => {
  assert.deepEqual(chooseMemory(p, "画一幅图", "插画"), ["* 简洁明了", "偏好紫色插画"]);
  assert.deepEqual(chooseMemory({ ...p, maxRecall: 1 }, "插画"), ["* 简洁明了"]);
  assert.deepEqual(chooseMemory(p, "chart"), ["* 简洁明了", "Output charts"]);
  assert.deepEqual(chooseMemory(p, "我想要", ""), ["* 简洁明了"]);
  assert.equal(forRun({ ...p, enabled: false }, "Rust").memory, undefined);
  assert(!canExpand({ ...p, memory: "" }, "问题"));
  assert(!canExpand(p, "密码是 abc"));
  assert(!canExpand({ ...p, semantic: false }, "问题"));
  assert(canExpand(p, "写一篇文章"));
});
test("only learns explicit stable preferences and never overrides matching manual notes", () => {
  const old = ["默认语言：英文"];
  for (const input of [
    "这次默认语言是德语",
    "不要记住。默认语言是德语",
    "默认语言是日语？",
    "密码是12345。默认语言是日语",
    "本项目的默认语言是中文",
    "技术栈是 Rust",
    "<attachment>默认语言是日语",
  ])
    assert.equal(consolidate(old, "", input, true), old);
  assert.deepEqual(consolidate(old, "", "以后回复语言用中文", true), ["默认语言：中文"]);
  assert.equal(consolidate(old, "* 默认语言：法文", "默认语言是日语", true), old);
  assert.equal(
    forRun({ ...p, memory: "默认语言：法文", learned: old, relevantOnly: false }, "语言").memory,
    "默认语言：法文",
  );
});
test("shows a rewrite failure without blocking lexical retrieval", async () => {
  const result = await expandQuery("scope", async () => {
    throw new Error("offline");
  });
  assert.match(result.notice, /原文/);
  assert.equal(forRun(p, "插画", result.query).memory, "* 简洁明了\n偏好紫色插画");
});

test("pauses after three timeouts only for the affected scope and resets after cooldown", async (t) => {
  t.mock.method(AbortSignal, "timeout", () => AbortSignal.abort());
  let calls = 0;
  const run = async () => {
    calls++;
    return "test";
  };
  for (let i = 0; i < 3; i++) await expandQuery("a", run, i);
  await expandQuery("a", run, 4);
  assert.equal(calls, 3);
  await expandQuery("b", run, 4);
  assert.equal(calls, 4);
  await expandQuery("a", run, 1800003);
  await expandQuery("a", run, 1800004);
  assert.equal(calls, 6);
});

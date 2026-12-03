import assert from "node:assert/strict";
import { test } from "node:test";
import { executionMetrics } from "../src/hosted/execution-metrics.mjs";

test("M1-21 首模型输出与首正文分离；多步实际用量相加，记录不接受内容", () => {
  let clock = 100;
  const metrics = executionMetrics("harness", () => clock);
  clock = 120; metrics.token();
  clock = 135; metrics.text();
  metrics.usage({ outputTokens: 2 }); metrics.usage({ outputTokens: 7 });
  clock = 160;
  assert.deepEqual(metrics.finish(true), { path: "harness", durationMs: 60, firstTokenMs: 20, firstTextMs: 35, outputTokens: 9 });
  assert.equal(metrics.finish(false).outputTokens, undefined, "cancelled second step cannot report a complete total");
});

test("M1-21 缺失用量与未开始输出保持未知，真实零可保留", () => {
  const metrics = executionMetrics("legacy", () => 1);
  assert.deepEqual(metrics.finish(true), { path: "legacy", durationMs: 0 });
  metrics.usage({ outputTokens: 0 });
  assert.equal(metrics.finish(true).outputTokens, 0);
  metrics.usage(undefined);
  assert.equal(metrics.finish(true).outputTokens, undefined);
});

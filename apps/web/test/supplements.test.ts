import { splitTurn } from "../src/lib/split-turn.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import {
  applyEvent,
  enqueueSupplement,
  emptyReply,
  turnsFromMessages,
} from "../src/conversation.ts";
const runId = "run",
  createdAt = new Date().toISOString();
const input = { id: "a".repeat(32), text: "请调整时间" };
const original = { runId, createdAt, id: "q", role: "user" as const, text: "起草邀请函" };
test("steering receipts survive replay without phantom steps or duplicate messages", () => {
  const queued = { runId, createdAt, type: "input.queued" as const, seq: 1, data: input };
  const waiting = applyEvent(emptyReply(runId), queued);
  const optimistic = enqueueSupplement(emptyReply(runId), input);
  assert.deepEqual(applyEvent(optimistic, queued), waiting);
  assert.equal(waiting.steps.length, 0);
  assert.deepEqual(waiting.supplements, [input]);
  const applied = applyEvent(waiting, {
    ...queued,
    type: "input.applied",
    seq: 2,
    data: { id: input.id },
  });
  assert.equal(enqueueSupplement(applied, input), applied);
  assert.deepEqual(applyEvent(applied, queued).supplements, [{ ...input, step: 0 }]);
  assert.deepEqual(waiting.supplements, [input]);
});
test("history keeps original input and all subsequent steps in one exchange", () => {
  const reply = {
    runId,
    createdAt,
    id: "r",
    role: "assistant" as const,
    text: "草稿",
    thinking: "",
    toolCalls: [],
    stopReason: "stop",
  };
  const turns = turnsFromMessages([
    original,
    reply,
    { ...original, ...input, supplementId: input.id },
    { ...reply, id: "r2" },
  ]);
  assert.equal(turns.length, 2);
  assert.equal(turns[0].text, original.text);
  assert.equal(turns[1].steps.length, 2);
  assert.deepEqual(turns[1].supplements, [{ ...input, step: 1 }]);
});
test("undelivered text stays with the interrupted run even without an assistant message", () => {
  const turns = turnsFromMessages(
    [original, { ...original, id: "new", runId: "next" }],
    [{ runId, input }],
  );
  assert.equal(turns[1].state, "cancelled");
  assert.deepEqual(turns[1].supplements, [input]);
  assert.equal(turns[2].runId, "next");
});

test("live steering separates each step, batches simultaneous inputs and survives history replay", () => {
  let turn = emptyReply(runId);
  let seq = 0;
  const emit = (type, data = {}) => {
    turn = applyEvent(turn, { runId, createdAt, type, data, seq: ++seq });
  };
  emit("step.started");
  emit("message.delta", { text: "原稿" });
  emit("input.queued", input);
  emit("step.completed");
  emit("step.started");
  emit("input.applied", { id: input.id });
  emit("input.queued", { id: "b", text: "再补充" });
  emit("input.applied", { id: "b" });
  emit("thinking.delta", { text: "new" });
  let view = splitTurn(turn, true);
  assert.deepEqual(
    view.earlier.map((s) => s.step),
    [1],
  );
  assert.equal(view.earlier[0].items[0].text, "原稿");
  assert.equal(view.process[0].kind, "thinking");
  assert.equal(view.process[0].streaming, true);
  emit("message.delta", { text: "二稿" });
  emit("step.completed");
  emit("step.started");
  emit("input.queued", { id: "c", text: "最后" });
  emit("input.applied", { id: "c" });
  emit("message.delta", { text: "定稿" });
  view = splitTurn(turn, false);
  assert.deepEqual(
    view.earlier.map((s) => s.items.map((i) => i.text)),
    [["原稿"], ["二稿"]],
  );
  assert.deepEqual(
    view.answer.map((i) => i.text),
    ["定稿"],
  );
});

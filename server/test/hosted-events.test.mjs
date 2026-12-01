import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createEvents } from "../src/hosted/events.mjs";

class Response extends EventEmitter {
  frames = [];
  writableLength = 0;
  writeHead() {}
  write(frame) { this.frames.push(frame); }
  end() { this.emit("close"); }
}

test("快照分别补齐思考和正文的增量，心跳每 20 秒发送一次", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = createEvents({ replay: () => [] }, { sessionActive: () => true });
  t.after(() => events.close());
  const original = new Response();
  const resumed = new Response();
  events.subscribe("room", { user: { id: "one" }, idHash: "one" }, original, 0);
  events.subscribe("room", { user: { id: "two" }, idHash: "two" }, resumed, 0,
    [{ id: "ai", text: "甲乙", reasoning: "先想", reasoningMs: 100 }]);
  assert.equal(resumed.frames.at(-1), 'event: snapshot\ndata: {"id":"ai","text":"甲乙","reasoning":"先想"}\n\n');
  events.delta("room", "ai", "reasoning", "先", 0);
  assert.equal(original.frames.at(-1), 'event: reasoning\ndata: {"id":"ai","text":"先"}\n\n');
  assert.equal(resumed.frames.length, 2);
  events.delta("room", "ai", "text", "甲乙丙", 0);
  assert.equal(original.frames.at(-1), 'event: delta\ndata: {"id":"ai","text":"甲乙丙"}\n\n');
  assert.equal(resumed.frames.at(-1), 'event: delta\ndata: {"id":"ai","text":"丙"}\n\n');
  events.delta("room", "ai", "reasoning", "想再答", 1);
  assert.equal(original.frames.at(-1), 'event: reasoning\ndata: {"id":"ai","text":"想再答"}\n\n');
  assert.equal(resumed.frames.at(-1), 'event: reasoning\ndata: {"id":"ai","text":"再答"}\n\n');
  t.mock.timers.tick(19_999);
  assert.equal(resumed.frames.length, 4);
  t.mock.timers.tick(1);
  assert.equal(original.frames.at(-1), ": ping\n\n");
  assert.equal(resumed.frames.at(-1), ": ping\n\n");
});

test("定向即时事件只发给同一个房间内的目标用户连接", t => {
  const events = createEvents({ replay: () => [] }, { sessionActive: () => true });
  t.after(() => events.close());
  const subscribe = (roomId, id) => {
    const res = new Response();
    events.subscribe(roomId, { user: { id }, idHash: id }, res, 0);
    return res;
  };
  const receivers = [subscribe("room", "one"), subscribe("room", "one")];
  const others = [subscribe("room", "two"), subscribe("other-room", "one")];
  events.instant("room", "private", { text: "本人可见" }, { userId: "one" });
  for (const res of receivers) {
    assert.deepEqual(res.frames, ["retry: 3000\n\n", 'event: private\ndata: {"text":"本人可见"}\n\n']);
  }
  for (const res of others) assert.deepEqual(res.frames, ["retry: 3000\n\n"]);
});

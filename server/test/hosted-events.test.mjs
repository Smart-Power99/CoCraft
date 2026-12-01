import assert from "node:assert/strict";
import { EventEmitter } from "node:events";
import { test } from "node:test";
import { createEvents } from "../src/hosted/events.mjs";

test("快照覆盖下一段增量时只推未见文本，心跳每 20 秒发送一次", t => {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const events = createEvents({ replay: () => [] }, { sessionActive: () => true });
  t.after(() => events.close());
  class Response extends EventEmitter {
    frames = [];
    writableLength = 0;
    writeHead() {}
    write(frame) { this.frames.push(frame); }
    end() { this.emit("close"); }
  }
  const original = new Response();
  const resumed = new Response();
  events.subscribe("room", { user: { id: "one" }, idHash: "one" }, original, 0);
  events.subscribe("room", { user: { id: "two" }, idHash: "two" }, resumed, 0, [{ id: "ai", text: "甲乙" }]);
  assert.equal(resumed.frames.at(-1), 'event: snapshot\ndata: {"id":"ai","text":"甲乙"}\n\n');
  events.delta("room", "ai", "甲乙丙", 0);
  assert.equal(original.frames.at(-1), 'event: delta\ndata: {"id":"ai","text":"甲乙丙"}\n\n');
  assert.equal(resumed.frames.at(-1), 'event: delta\ndata: {"id":"ai","text":"丙"}\n\n');
  t.mock.timers.tick(19_999);
  assert.equal(resumed.frames.length, 3);
  t.mock.timers.tick(1);
  assert.equal(original.frames.at(-1), ": ping\n\n");
  assert.equal(resumed.frames.at(-1), ": ping\n\n");
});

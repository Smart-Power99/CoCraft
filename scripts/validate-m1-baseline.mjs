// Controlled same-input HTTP/SSE baseline. No paid models or production database.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { resolve } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { hosted } from "../server/test/hosted-helpers.mjs";
import { fakeUpstream } from "../server/test/hosted-upstream.mjs";

const report = { clock: "server monotonic milliseconds from admitted execution to terminal projection",
  workload: "5 completed + 1 gateway failure + 1 user cancellation per path; 25ms first chunk + 25ms finish",
  firstToken: "first observed model output, including reasoning; not vendor tokenizer or browser paint time",
  errorRate: "failed / non-cancelled requests; controlled fault injection, not production reliability",
  paths: {} };
for (const flag of ["0", "1"]) {
  const cleanup = [];
  const t = { after: callback => cleanup.push(callback) };
  try {
    const upstream = await fakeUpstream(t);
    const app = await hosted(t, { ...upstream.env, HARNESS_ENABLED: flag, COCRAFT_AUTO_DAILY_LIMIT: "0" });
    await app.start();
    const owner = await app.setup();
    const rows = [];
    for (let index = 0; index < 7; index++) {
      const chat = (await app.call("/api/me/chats", "POST", {}, owner.cookie)).data.chat;
      const path = `/api/rooms/${chat.id}`;
      const stream = await app.events(path + "/events?after=0", owner.cookie);
      const posted = await app.call(path + "/messages", "POST", { clientId: `baseline-${index}`, text: "一起建一间共享工作室", skill: "none" }, owner.cookie);
      assert.equal(posted.status, 201);
      const id = posted.data.aiMessage.id;
      const request = await upstream.next();
      assert.deepEqual(request.body.messages.map(m => m.content), ["这是 CoCraft 的个人对话，直接回答用户。", "一起建一间共享工作室"]);
      await pause(25);
      if (index === 5) request.reject(429);
      else {
        request.write("共同建造的回答");
        if (index === 6) {
          // Wait for the actual committed/SSE prefix before cancellation.
          for (;;) { const frame = await stream.next(); if (frame.event === "delta" && frame.data.id === id) break; }
          assert.equal((await app.call(`${path}/ai/${id}/stop`, "POST", {}, owner.cookie)).status, 202);
        } else {
          await pause(25);
          request.done("stop", { prompt_tokens: 13, completion_tokens: 7, total_tokens: 20 });
        }
      }
      let final;
      for (;;) { const frame = await stream.next(); if (frame.event === "message" && frame.data.id === id && frame.data.status !== "streaming") { final = frame.data; break; } }
      const expected = index === 5 ? "failed" : index === 6 ? "stopped" : "done";
      assert.equal(final.status, expected);
      const metrics = final.data.executionMetrics;
      assert.equal(metrics.path, flag === "1" ? "harness" : "legacy");
      assert.ok(metrics.durationMs >= 25);
      if (expected === "done") {
        assert.equal(metrics.outputTokens, 7);
        assert.ok(metrics.firstTokenMs >= 25 && metrics.firstTokenMs <= metrics.durationMs);
        assert.ok(metrics.firstTextMs >= metrics.firstTokenMs && metrics.firstTextMs <= metrics.durationMs);
      } else assert.equal(metrics.outputTokens, undefined, "incomplete usage stays unknown");
      assert.ok(Object.keys(metrics).every(key => ["path", "durationMs", "firstTokenMs", "firstTextMs", "outputTokens"].includes(key)));
      assert.equal((await app.call(path, "GET", undefined, owner.cookie)).data.messages.at(-1).data.executionMetrics.durationMs, metrics.durationMs);
      rows.push({ outcome: final.status, ...metrics });
      await stream.close();
    }
    assert.equal(upstream.requestCount, 7);
    const median = key => rows.filter(r => r.outcome === "done").map(r => r[key]).sort((a,b) => a-b)[2];
    report.paths[flag === "1" ? "harness" : "legacy"] = { rows, summary: {
      successful: 5, failed: 1, cancelled: 1, errorRate: 1 / 6,
      medianDurationMs: median("durationMs"), medianFirstTokenMs: median("firstTokenMs"), outputTokensPerCompleted: 7,
    } };
  } finally { for (const callback of cleanup.reverse()) await callback(); }
}
await writeFile(resolve(process.argv[2] ?? "docs/validation/m1-baseline-result.json"), JSON.stringify(report, null, 2) + "\n");
console.log("PASS: both paths, 14 actual Hosted requests; complete usage=7, cancelled/failed usage unknown");

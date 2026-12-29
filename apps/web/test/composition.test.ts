import assert from "node:assert/strict";
import test from "node:test";
import { agentMention, agentBody, planTargets, type AgentRoster } from "@cocraft/protocol";
import { prepareComposition, matchesGroup } from "../src/components/composition.ts";
const roster: AgentRoster = {
  revision: 5,
  agents: [{ name: "主编", face: "🦊", instructions: "编辑", skillIds: ["word"] }],
};
test("an empty side does not create a placeholder or silently select a team", () => {
  assert.deepEqual(prepareComposition(roster, [], ["text"], "润色"), {
    agent: undefined,
    label: undefined,
    update: undefined,
  });
  const solo = prepareComposition(roster, ["主编"], [], "");
  assert.equal(solo.label, "🦊 主编");
  assert.equal(solo.update, undefined);
  assert.equal(matchesGroup({ name: "写作", ids: [], team: solo.label }, solo.label, []), true);
  assert.equal(matchesGroup({ name: "写作", ids: [], team: solo.label }, undefined, []), false);
});
test("fixed teams retain the roster revision, avoid name collisions and are reusable", () => {
  const names = ["✦需求分析", "✦体验审核"];
  const mix = prepareComposition(roster, names, ["user-layout", "text"], "主编");
  assert.equal(mix.update?.revision, 5);
  assert.deepEqual(mix.agent?.members, names);
  assert.equal(roster.agents.length, 1);
  assert.equal(mix.label, "🦉 主编_2");
  const input = "@【" + mix.label + "】 原文";
  assert.equal(agentMention(input), mix.label);
  assert.equal(agentBody(input), "原文");
  const again = prepareComposition(mix.update!, names.toReversed(), [], "");
  assert.equal(again.label, mix.label);
  assert.equal(again.update, undefined);
  assert.throws(
    () =>
      planTargets(
        { jobs: [{ member: "外部角色", title: "检查", task: "核对", material: "", needs: [] }] },
        [roster.agents[0]!],
        false,
      ),
    /已选/,
  );
});
test("invalid members, unsupported MCP and excess methods fail before saving", () => {
  assert.throws(() => prepareComposition(roster, ["失效"], [], ""), /变更/);
  assert.throws(() => prepareComposition(roster, ["✦需求分析"], ["mcp-remote"], ""), /MCP/);
  assert.throws(
    () =>
      prepareComposition(
        roster,
        ["主编"],
        Array.from({ length: 32 }, (_, i) => "user-" + i),
        "",
      ),
    /32/,
  );
});

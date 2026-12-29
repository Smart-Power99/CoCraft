import type { AssistantTurn } from "../conversation.ts";
import { isTeamTool } from "../team.ts";
import type { Item } from "./tool-process.ts";

/** Flatten Pi's ordered steps. The answer is the trailing run of text after the last activity. */
export function splitTurn(turn: AssistantTurn, live: boolean) {
  const items: Item[] = [];
  const earlier: { items: Item[]; step: number }[] = [];
  const breaks = new Set(turn.supplements?.map((s) => s.step));
  let lastActivity = 0;
  turn.steps.forEach((step, stepIndex) => {
    if (breaks.has(stepIndex)) {
      earlier.push({ items: items.splice(0), step: stepIndex });
      lastActivity = 0;
    }
    const active = live && stepIndex === turn.steps.length - 1 && !step.done;
    if (step.thinking && ((active && step.thinkingMs === undefined) || !step.blocks.length))
      items.push({
        kind: "thinking",
        key: `t${stepIndex}`,
        step,
        streaming: active && step.thinkingMs === undefined,
      });
    step.blocks.forEach((block, blockIndex) => {
      if (block.kind === "tool") {
        lastActivity = items.length;
        if (block.tool.name === "update_tasks" && block.tool.done && !block.tool.isError) return;
        // A running call is told by the live status line; it joins the list once it ends.
        if (isTeamTool(block.tool) || !(live && !block.tool.done))
          items.push({ kind: "tool", key: block.tool.id, tool: block.tool });
      } else if (block.text.trim()) {
        items.push({
          kind: "text",
          key: `x${stepIndex}-${blockIndex}`,
          text: block.text,
          streaming: active && step.textOpen && blockIndex === step.blocks.length - 1,
        });
      }
    });
  });
  if (breaks.has(turn.steps.length))
    earlier.push({ items: items.splice(0), step: turn.steps.length });
  let cut = items.length;
  while (cut > lastActivity && items[cut - 1]!.kind === "text") cut--;
  return {
    earlier,
    process: items.slice(0, cut),
    answer: items.slice(cut) as Extract<Item, { kind: "text" }>[],
  };
}

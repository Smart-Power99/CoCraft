import { agentBody } from "@cocraft/protocol";
import { splitInput, type Turn } from "../conversation.ts";

// Match the rendered text literally. Preserve UTF-16 offsets for DOM Range.
export function* threadHits(text: string, query: string) {
  if (!query) return;
  const pattern = new RegExp(query.replace(/[.*+?^$()|[\]\\]/g, "\\$&"), "giu");
  for (const hit of text.matchAll(pattern))
    yield { start: hit.index, end: hit.index + hit[0].length };
}

export function questionList(turns: Turn[]) {
  const items: { value: string; label: string }[] = [];
  function add(value: string, text: string) {
    const label = text.replace(/\s+/gu, " ").trim();
    if (!label) return;
    items.push({
      value,
      label: items.length + 1 + " · " + (label.length > 64 ? label.slice(0, 64) + "…" : label),
    });
  }
  for (const turn of turns) {
    if (turn.kind === "user") {
      const { text, files } = splitInput(agentBody(turn.text));
      add(turn.id, text || files.map((f) => f.name).join("、"));
    } else {
      for (const input of turn.supplements ?? []) add(input.id, "补充 · " + input.text);
    }
  }
  return items;
}

export function quoteMessage(text: string) {
  // Keep quoted prompts and memory instructions inside the quotation.
  return (
    text
      .trim()
      .split(/\r\n?|\n/u)
      .map((line) => "> " + line)
      .join("\n") + "\n\n"
  );
}

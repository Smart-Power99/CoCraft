// Textarea selection offsets are UTF-16 indices. Don't include surrounding whitespace in a rewrite.
export type DraftRange = [number, number];

export function draftTarget(text: string, [start, end]: DraftRange) {
  const selected = start !== end;
  const source = selected ? text.slice(start, end) : text;
  const prompt = source.trim();
  const from = (selected ? start : 0) + source.length - source.trimStart().length;
  return { selected, prompt, from, to: from + prompt.length };
}

export function replaceDraft(text: string, part: ReturnType<typeof draftTarget>, answer: string) {
  const end = part.from + answer.length;
  const range: DraftRange = [part.selected ? part.from : end, end];
  return { text: text.slice(0, part.from) + answer + text.slice(part.to), range };
}

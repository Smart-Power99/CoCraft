export type TextRun = { kind: "same" | "added" | "removed"; text: string };
const tokenize = (text: string) =>
  text.match(/\p{Script=Han}\p{M}*|[\p{Script=Latin}\p{N}\p{M}_]+|[ \t]+|\r\n|[\s\S]/gu) ?? [];

// Hirschberg's LCS keeps one row of scores in memory even for 8,000-character blocks.
function scores(a: string[], b: string[], reverse: boolean): Uint32Array {
  const row = new Uint32Array(b.length + 1);
  for (let i = 0; i < a.length; i++) {
    const token = a[reverse ? a.length - 1 - i : i];
    let diagonal = 0;
    for (let j = 1; j <= b.length; j++) {
      const above = row[j]!;
      row[j] =
        token === b[reverse ? b.length - j : j - 1]
          ? diagonal + 1
          : Math.max(row[j - 1]!, above);
      diagonal = above;
    }
  }
  return row;
}

function findMatches(
  a: string[],
  b: string[],
  startA: number,
  startB: number,
  matches: [number, number][],
) {
  if (!a.length || !b.length) return;
  if (a.length === 1) {
    const match = b.indexOf(a[0]!);
    if (match >= 0) matches.push([startA, startB + match]);
    return;
  }
  const tokens = new Set(a);
  if (!b.some((token) => tokens.has(token))) return;

  const middle = Math.floor(a.length / 2);
  const left = a.slice(0, middle);
  const right = a.slice(middle);
  const forward = scores(left, b, false);
  const backward = scores(right, b, true);
  let cut = 0;
  for (let j = 1; j <= b.length; j++) {
    if (forward[j]! + backward[b.length - j]! > forward[cut]! + backward[b.length - cut]!) cut = j;
  }
  findMatches(left, b.slice(0, cut), startA, startB, matches);
  findMatches(right, b.slice(cut), startA + middle, startB + cut, matches);
}

export function textDiff(before: string, after: string): TextRun[] {
  if (before === after) return before ? [{ kind: "same", text: before }] : [];
  const a = tokenize(before);
  const b = tokenize(after);
  let start = 0;
  let endA = a.length;
  let endB = b.length;
  while (start < endA && start < endB && a[start] === b[start]) start++;
  while (endA > start && endB > start && a[endA - 1] === b[endB - 1]) {
    endA--;
    endB--;
  }
  const matches: [number, number][] = [];
  findMatches(a.slice(start, endA), b.slice(start, endB), start, start, matches);
  const runs: TextRun[] = [];
  const append = (kind: TextRun["kind"], text: string) => {
    if (!text) return;
    const last = runs.at(-1);
    if (last?.kind === kind) last.text += text;
    else runs.push({ kind, text });
  };

  append("same", a.slice(0, start).join(""));
  let i = start;
  let j = start;
  for (const [posA, posB] of matches) {
    append("removed", a.slice(i, posA).join(""));
    append("added", b.slice(j, posB).join(""));
    append("same", a[posA]!);
    i = posA + 1;
    j = posB + 1;
  }
  append("removed", a.slice(i, endA).join(""));
  append("added", b.slice(j, endB).join(""));
  append("same", a.slice(endA).join(""));
  return runs;
}

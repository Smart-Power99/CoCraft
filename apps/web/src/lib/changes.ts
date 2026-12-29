import { diffWordsWithSpace, diffLines } from "diff";

export function changes(before: string, after: string) {
  if (before === after) return [];
  if (before.length + after.length > 1_000_000) return undefined;
  const options = { timeout: 75, maxEditLength: 1500 };
  // A compact single-line HTML file benefits from token-level highlights.
  if (before.length + after.length <= 20000) {
    const fine = diffWordsWithSpace(before, after, options);
    if (fine) return fine;
  }
  return diffLines(before, after, options);
}

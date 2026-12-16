// Explicit one-line memories. Pin enduring instructions with a leading *.
const segmenter = new Intl.Segmenter("zh", { granularity: "word" });
function terms(value: string) {
  const words = new Set<string>();
  for (const word of segmenter.segment(value.normalize("NFKC").toLowerCase())) {
    if (word.isWordLike && word.segment.length > 1) words.add(word.segment);
    if (words.size >= 80) break;
  }
  return words;
}
export function recall(notes: string, query: string) {
  const wanted = terms(query.slice(0, 4000));
  return notes
    .split("\n")
    .map((raw, index) => {
      const line = raw.trim();
      const words = terms(line);
      let score = line.startsWith("*") ? 100 : 0;
      for (const word of wanted)
        if (words.has(word)) score += 2;
        else if (line.toLowerCase().includes(word)) score++;
      return { line: index + 1, text: line.slice(0, 400), score };
    })
    .filter((item) => item.score && item.text)
    .sort((a, b) => b.score - a.score)
    .slice(0, 5)
    .map(({ line, text }) => ({ line, text }));
}

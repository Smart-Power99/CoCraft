// Ported from yetone/alma 975c362 server-go/internal/memories/words.go (MIT, see LICENSE).
const stopWords = new Set(
  `the a an and or but of to in on at by for from with without as is are was were be been being am do does did
		done have has had this that these those it its he she they them his her their we us our you your my me mine what which who whom how why
		when where there here can could will would should may might must shall not no yes if then than so too very just also about into over
		user users please ok okay
		用户 什么 怎么 这个 那个 一个 我们 你们 他们 可以 没有 不是 就是 还是 但是 因为 所以 如果 一下 知道 现在 时候
		ユーザー する です ます した して いる こと これ それ`
    .trim()
    .split(/\s+/),
);
const stopChars = new Set(
  "的了是在我你他她它们和与及或就都而也很不有这那个一上下来去到说要会着没好吗呢吧啊呀么什怎请把被让给对从为以用户のはがをにでとてもしたすいるんだなかられ",
);
const cjk = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
function textWords(text: string) {
  const weights = new Map<string, number>();
  const add = (w: string, n: number) => weights.set(w, Math.max(n, weights.get(w) ?? 0));
  let run: string[] = [],
    asian = false;
  const flush = () => {
    if (!run.length) return;
    const word = run.join("");
    if (!stopWords.has(word)) {
      if (!asian) {
        if (run.length > 1 || /\p{Nd}/u.test(word))
          add(word.length > 3 && /[^s]s$/.test(word) ? word.slice(0, -1) : word, 1);
      } else
        for (const [i, ch] of run.entries()) {
          const b = stopChars.has(ch);
          if (!b) add(ch, 0.3);
          if (i === 0) continue;
          const prev = run[i - 1]!,
            a = stopChars.has(prev),
            pair = prev + ch;
          if (!stopWords.has(pair) && !(a && b)) add(pair, a || b ? 0.5 : 1);
        }
    }
    run = [];
  };
  for (const ch of text.normalize("NFKC").toLowerCase()) {
    const next = cjk.test(ch);
    if (!next && !/[\p{L}\p{Nd}\p{M}]/u.test(ch)) {
      flush();
      continue;
    }
    if (next !== asian) flush();
    asian = next;
    run.push(ch);
  }
  flush();
  return weights;
}

export function rankByWords(query: string, rows: string[]) {
  const q = textWords(query);
  const held = rows.map(textWords);
  const frequency = new Map<string, number>();
  for (const words of held)
    for (const key of words.keys())
      if (q.has(key)) frequency.set(key, (frequency.get(key) ?? 0) + 1);
  const weights = new Map<string, number>();
  let total = 0,
    baseTotal = 0;
  for (const [word, base] of q) {
    const df = frequency.get(word);
    const weight = df ? (base * Math.log1p(rows.length / df)) / Math.log1p(rows.length) : base;
    weights.set(word, weight);
    total += weight;
    baseTotal += base;
  }
  return held.map((words) => {
    let shared = 0,
      sum = 0;
    for (const key of words.keys()) {
      shared += q.get(key) ?? 0;
      sum += weights.get(key) ?? 0;
    }
    return total && shared >= Math.min(baseTotal, 0.5) ? Math.min(1, sum / Math.min(total, 4)) : 0;
  });
}

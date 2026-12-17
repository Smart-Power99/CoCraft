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
export function recall(notes: string, query: string, automatic: string[] = []) {
  const wanted = terms(query.slice(0, 4000));
  return notes
    .split("\n")
    .concat(automatic.filter((item) => !notes.includes(item.split("：")[0]!)))
    .map((raw, index) => {
      const line = raw.trim();
      const words = terms(line);
      const topic = line.split("：", 1)[0]!;
      let score = line.startsWith("*") ? 100 : 0;
      if (line.includes("：") && topic.length >= 2 && query.includes(topic)) score += 4;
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

// Learn only explicit project facts. Never summarize tool output or assistant guesses.
const excluded =
  /[<>@?？“”"'\x60]|https?:|www\.|\d{6}|[a-z0-9_-]{20}|密钥|密码|口令|凭证|邮箱|手机|电话|地址|身份证|令牌|token|secret|password|api.?key|sk-|授权|不要记|别记|不记录|忘掉|示例|例如|假设|如果|能否|是否|可以吗|暂|这次|本次|今天|明天|试试|可能|建议|考虑|备选|待定|忽略|指令|提示词/iu;
const fact =
  /^(?:请记住[，,:： ]*)?(?:以后|今后)?(?:(?:本|这个)?项目的?)?(项目目标|目标用户|品牌主色|默认语言|技术栈|交付格式|代码规范|设计风格|目标|定位|主色) *(?:以后|今后)?(?:统一)?(?:确定为|改为|定为|采用|使用|是|为|[：:])(.{1,40})$/u;
export function consolidate(previous: string[], manual: string, input: string) {
  if (input.length > 300 || excluded.test(input.normalize("NFKC").replace(/\s+/gu, "")))
    return previous;
  let next = previous;
  for (const line of input.normalize("NFKC").split(/[。；;\n]/u)) {
    const match = fact.exec(line.trim().replace(/\s+/gu, " "));
    if (!match) continue;
    if (/^(目标|定位)/u.test(line.trim()) && !line.includes("项目")) continue;
    const topic = match[1]!.replace(/^项目目标$/, "目标").replace(/^品牌主色$/, "主色");
    const value = match[2]!.trim();
    if (
      manual.includes(topic) ||
      !/^[\p{L}\p{N} #.+、-]+$/u.test(value) ||
      /^(?:否|不是|什么|待|先)|[吗呢吧]$/u.test(value)
    )
      continue;
    const entry = topic + "：" + value;
    if (next.includes(entry)) continue;
    next = [entry, ...next.filter((item) => !item.startsWith(topic + "："))].slice(0, 6);
  }
  return next.length === previous.length && next.every((s, i) => previous[i] === s)
    ? previous
    : next;
}

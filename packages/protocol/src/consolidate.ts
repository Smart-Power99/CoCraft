// Learn only explicit project facts. Never summarize tool output or assistant guesses.
const excluded =
  /[<>@?？“”"'\x60]|https?:|www\.|\d{6}|[a-z0-9_-]{20}|密钥|密码|口令|凭证|邮箱|手机|电话|地址|身份证|令牌|token|secret|password|api.?key|sk-|授权|不要记|别记|不记录|忘掉|示例|例如|假设|如果|能否|是否|可以吗|暂|这次|本次|今天|明天|试试|可能|建议|考虑|备选|待定|忽略|指令|提示词/iu;
const fact =
  /^(?:请记住[，,:： ]*)?(?:以后|今后)?(?:(?:本|这个)?项目的?)?(项目目标|目标用户|品牌主色|默认语言|技术栈|交付格式|代码规范|设计风格|目标|定位|主色) *(?:以后|今后)?(?:统一)?(?:确定为|改为|定为|采用|使用|是|为|[：:])(.{1,40})$/u;
// Local preference learning deliberately excludes project identifiers and arbitrary agent instructions.
const preference =
  /^(?:请记住[，,:： ]*)?(?:以后|今后)?(?:我的?|我希望|我习惯)?(默认语言|回复语言|输出语言|交付格式|回复格式|输出格式|回复风格|写作风格|设计风格|代码规范|称呼) *(?:以后|今后)?(?:统一)?(?:确定为|改为|采用|使用|用|是|为|[：:])(.{1,40})$/u;
export function consolidate(previous: string[], manual: string, input: string, local = false) {
  if (
    local &&
    /项目|公司|银行|账号|帐号|住址|姓名|身份证|证件|密码|\d{4}|不要|无需|不必|别再|取消|请勿|删除|仅限|本轮|临时|只在/.test(
      input.normalize("NFKC"),
    )
  )
    return previous;
  if (input.length > 300 || excluded.test(input.normalize("NFKC").replace(/\s+/gu, "")))
    return previous;
  let next = previous;
  for (const line of input.normalize("NFKC").split(/[。；;\n]/u)) {
    const match = (local ? preference : fact).exec(line.trim().replace(/\s+/gu, " "));
    if (!match) continue;
    if (/^(目标|定位)/u.test(line.trim()) && !line.includes("项目")) continue;
    const topic = match[1]!
      .replace(/^项目目标$/, "目标")
      .replace(/^品牌主色$/, "主色")
      .replace(/^(回复|输出)语言$/, "默认语言")
      .replace(/^(回复|输出)格式$/, "交付格式");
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

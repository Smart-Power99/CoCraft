import { startsNewTopic } from "@cocraft/harness";
import type { CreateRunBody } from "@cocraft/protocol";
import type { PostgresStore } from "./db/store.ts";

const deliverable =
  /生成|制作|写一|写成|帮我写|做一|做成|创建|新建|保存|导出|下载|发给|修改|编辑|更新|替换|删除|补充到|追加|文件|附件|文档|表格|脚本|代码|海报|画一|图片|报告|演示稿|pdf|word|excel|ppt|\.\w{2,5}\b/i;
const question =
  /查询|查一下|帮我查|查一查|查查|帮我搜|搜索|搜一下|有哪些|有哪几|多少钱|几点|怎么走|时刻表|余票|车次|中转方案|天气如何|价格如何|查找|多少人|介绍一下|我想知道|天气怎么样|天气预报|查天气|查票|查价格|查库存|查订单|^(?:look up|search for|find out)\b/i;
const restart =
  /^(?:请|帮我)?(?:重新开始|重新来|从头开始|再来一次|重来|重新查(?:询)?|再查一次)[。！!？?\s]*$/;
const refinement =
  /^(?:那|换成|改成|只看|再查|查查|帮我查)?(?:今天|明天|后天|周[一二三四五六日]|(?:\d{4}年)?\d{1,2}月\d{1,2}[号日]?|\d{4}-\d\d?-\d\d?|早上|上午|下午|晚上|直达|最早|最晚|最快|最便宜|二等座|一等座)(?:的|出发|有吗|呢|还有吗|怎么样|可以吗)*[？?！!。]*$/;
const follow =
  /^(?:还有|那|再查|换个|换成|其他|有没有|只看|对比|比较|详细|继续|改成|再来|同样|上面|刚才|再看|接着|再试|再帮我|what about\b|how about\b|continue\b)|(?:呢|呢[？?])$/i;
const switchTopic =
  /^(?:换个话题|换个问题|另一个问题|另外|新问题|不聊|不查|算了|不用|别用|不要用|不调用|不要查|不要联网|从零开始)/;
export const offline =
  /不(?:要|用|许)?(?:再)?(?:联网|上网|调用外部|用外部)|仅用本地|离线回答|别联网/;

const noFiles =
  /(?:别|不要|不需要|不用|禁止)(?:再)?(?:生成|写入|创建|输出|导出|保存)\s*(?:任何)?\s*(?:文件|文档|附件|pdf|表格)|只(?:需|要)?(?:用文字|在对话中|回答)/i;

// Previous selections are hints, never grants. Only walk contiguous requests in this session.
export async function conversationScope(
  store: PostgresStore,
  sessionId: string,
  input: CreateRunBody,
) {
  const text = input.input.trim();
  const reset = restart.test(text);
  const continuation = (t: string) => restart.test(t) || follow.test(t) || refinement.test(t);
  const plain = noFiles.test(text) || (question.test(text) && !deliverable.test(text));
  const empty = {
    prior: [] as string[],
    recent: [] as string[],
    query: plain,
    reset: false,
    fresh: startsNewTopic(text),
  };
  if (input.context?.historyTurns === 0 || switchTopic.test(text) || !continuation(text))
    return empty;
  const rows = await store.recentRequests(sessionId, Math.min(input.context?.historyTurns ?? 8, 8));
  const prior: string[] = [];
  let recent: string[] = [];
  let query = plain;
  for (const row of rows) {
    const old = row.text.trim();
    if (row.isolated) break;
    prior.push(row.runId);
    if (!recent.length) recent = row.skills;
    if (deliverable.test(old)) break;
    if (question.test(old) || row.skills.some((id) => id.startsWith("mcp-"))) query = true;
    if (switchTopic.test(old) || !continuation(old)) break;
  }
  return {
    prior,
    recent,
    query: noFiles.test(text) || (query && !deliverable.test(text)),
    fresh: false,
    reset: reset && prior.length > 0,
  };
}

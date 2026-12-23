import { mcpDescriptor } from "@cocraft/harness";
import type { CreateRunBody } from "@cocraft/protocol";
import type { Extensions } from "./extensions.ts";
import type { PostgresStore } from "./db/store.ts";

const deliverable =
  /生成|制作|写一|写成|帮我写|做一|做成|创建|新建|保存|导出|下载|发给|修改|编辑|更新|替换|删除|补充到|追加|文件|附件|文档|表格|脚本|代码|海报|画一|图片|报告|演示稿|pdf|word|excel|ppt|\.\w{2,5}\b/i;
const rail = /高铁|火车|动车|列车|车票|抢票|余票|车次|12306|中转|换乘/;
const question =
  /查询|查一下|帮我查|查一查|搜索|搜一下|有哪些|有哪几|还有哪些|多少钱|几点|怎么走|时刻表/;
const restart =
  /^(?:请|帮我)?(?:重新开始|重新来|从头开始|再来一次|重来|重新查(?:询)?|再查一次)[。！!？?\s]*$/;
const refinement =
  /^(?:那|换成|改成|只看|再查|查查|帮我查)?(?:今天|明天|后天|周[一二三四五六日]|(?:\d{4}年)?\d{1,2}月\d{1,2}[号日]?|\d{4}-\d\d?-\d\d?|早上|上午|下午|晚上|直达|最早|最晚|最快|最便宜|二等座|一等座)(?:的|出发|有吗|呢|呢还有|还有吗|怎么样|可以吗|的呢|的有吗)*[？?！!。]*$/;
const follow =
  /^(?:还有|那|再查|换个|换成|其他|有没有|能否|可以|只看|对比|比较|详细|继续|改成|明天|后天|周[一二三四五六日]|\d{1,2}月|\d{4}-)|[呢吗嘛？?]$/;

// Read only the contiguous user requests. Never infer a service from generated content.
export async function queryScope(
  store: PostgresStore,
  extensions: Extensions | undefined,
  sessionId: string,
  input: CreateRunBody,
) {
  const text = input.input.trim();
  if (
    !input.interactive ||
    input.planMode ||
    input.checkpointRunId ||
    input.advanceGoal ||
    input.executePlanId ||
    input.skillId ||
    input.skillIds?.length ||
    deliverable.test(text)
  )
    return;
  const reset = restart.test(text);
  const related = rail.test(text);
  const refine = refinement.test(text);
  if (!related && !reset && !refine && !question.test(text)) return;
  const recent = await store.recentRequests(
    sessionId,
    Math.min(input.context?.historyTurns ?? 8, 8),
  );
  const prior: string[] = [];
  let service: string | undefined;
  let railway = related;
  for (const row of recent) {
    const old = row.text.trim();
    if (deliverable.test(old)) break;
    if (!restart.test(old) && !rail.test(old) && !refinement.test(old)) break;
    if (rail.test(old)) railway = true;
    prior.push(row.runId);
    if (row.skills.length) {
      const first = row.skills[0];
      if (row.skills.length === 1 && first?.startsWith("mcp-")) service = first.slice(4);
      break;
    }
  }
  const same = railway && prior.length > 0 && (reset || related || refine);
  if (
    !same &&
    !(
      question.test(text) ||
      (related && (follow.test(text) || /车票|余票|车次|时刻|换乘|中转方案/.test(text)))
    )
  )
    return;
  if (/不用|别用|不要用|不调用|不要查|不要联网/.test(text)) service = undefined;
  const connected =
    same && service
      ? extensions?.list().find((s) => s.id === service && s.enabled && s.connected)
      : undefined;
  const tools = (connected ? extensions!.tools() : []).filter((tool) => {
    const spec = mcpDescriptor(tool);
    return (
      connected?.tools.includes(tool.name) &&
      !spec?.annotations?.destructiveHint &&
      spec?.annotations?.readOnlyHint !== false &&
      /^(?:get_current_date|get_stations?_code_(?:in_city|by_names|of_citys)|get_station_by_telecode|get_tickets|get_interline_tickets|get_train_route_stations)$/.test(
        spec?.name ?? "",
      )
    );
  });
  return { tools, prior: same ? prior : [], reset: reset && same };
}

import { agentBody } from "@cocraft/protocol";

function clean(text: string) {
  return text
    .replace(/\[([^\]\n]+)\]\([^)\n]*\)/g, "$1")
    .replace(/https?:\/\/\S+/gi, "链接")
    .replace(/(?:Bearer\s+|(?:sk|ms)-)[\w.-]{8,}/gi, "[已隐藏]")
    .replace(/[\x60*#]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

// Keep complete words and emoji together when a short topic still needs trimming.
const words = new Intl.Segmenter("zh", { granularity: "word" });
function compact(text: string) {
  let out = "",
    width = 0;
  for (const { segment } of words.segment(text)) {
    const size = [...segment].reduce((n, c) => n + (c.charCodeAt(0) < 128 ? 1 : 2), 0);
    if (width + size > 42) break;
    out += segment;
    width += size;
  }
  return out.trim().replace(/[，、：；,;:。！？?!\s]+$/u, "") || [...text].slice(0, 21).join("");
}

export function sessionTitle(input: string, answer = "") {
  const first = answer.trim().split("\n", 1)[0]!.slice(0, 180);
  const heading = /^(?:#{1,3}\s+(.+)|\*\*(.+)\*\*)$/.exec(first);
  if (heading) {
    const topic = clean(heading[1] ?? heading[2]!).replace(/^(?:标题|主题)[:：]\s*/, "");
    if (
      topic.length >= 4 &&
      topic.length <= 48 &&
      !/[<>]/.test(topic) &&
      !/^(?:第[一二三四五六七八九十\d]+[天章步部分]|[一二三四五六七八九十\d]+[.、]|以下|好的|方案[一二三\d]|执行计划|任务清单|最终答复|检查结果|详细说明|注意事项|总结|概述|答案)/.test(
        topic,
      )
    )
      return compact(topic);
  }
  const raw = agentBody(input.trim());
  const file =
    /<(?:attachment name="([^"]*)"|(?:session|office)-file id="[a-f0-9]{32}">([^<]*))/.exec(raw);
  const filename = (file?.[1] || file?.[2] || "")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
  const original = clean(raw.slice(0, file?.index).slice(0, 2048));
  const request = original
    .replace(/^(?:你好|您好|嗨)[，,！!\s]*/, "")
    .replace(
      /^(?:请问|麻烦|请(?!假|求|款|示|帖)|能不能|能否|可以|能(?=帮我)|帮我|帮助我|给我|为我|我想要|我想|我希望|我需要|一下|\s)+/,
      "",
    );
  const text = (
    request === original
      ? request
      : request.replace(
          /^(?:写|撰写|做|制作|生成|设计|规划|安排|策划|创建|整理|查询|查一下|画)(?:一下)?(?:一[份个篇封张场首套]|个)?\s*(?:关于)?(?=.{3})/,
          "",
        )
  ).replace(/([\u4e00-\u9fff])\s+(?=[\u4e00-\u9fff])/g, "$1");
  const topic = text.split(
    /[。！？!?；;]|[，,](?=要求|需要|请|只|不要|并|最后|包含|使用|完成|输出|希望|帮|注意)/,
    1,
  )[0]!;
  return compact(topic || filename || text || original || "新对话") || "新对话";
}

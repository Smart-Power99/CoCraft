import type { AgentTool } from "@earendil-works/pi-agent-core";
import { Parser } from "htmlparser2";
import Type from "typebox";
import { boundedResponse, invalid } from "./external.ts";

const clean = (s: string) => s.replace(/\s+/g, " ").trim();
const response = (data: unknown) => ({
  content: [{ type: "text" as const, text: JSON.stringify(data) }],
  details: undefined,
});

export function searchResults(xml: string) {
  const results: { title: string; url: string; snippet: string }[] = [];
  let item: Record<string, string> | undefined,
    field = "";
  const parser = new Parser(
    {
      onopentag(name) {
        if (name === "item") item = {};
        field = name;
      },
      ontext(chunk) {
        if (item && ["link", "title", "description"].includes(field))
          item[field] = (item[field] ?? "") + chunk;
      },
      onclosetag(name) {
        if (name === "item" && item) {
          const url = URL.parse(item.link ?? "");
          if (
            results.length < 5 &&
            url?.protocol === "https:" &&
            !url.username &&
            !url.password &&
            url.href.length <= 2048 &&
            item.title &&
            !results.some((r) => r.url === url.href)
          )
            results.push({
              title: clean(item.title).slice(0, 160),
              url: url.href,
              snippet: clean(item.description ?? "").slice(0, 360),
            });
          item = undefined;
        }
        field = "";
      },
    },
    { xmlMode: true },
  );
  parser.end(xml);
  if (!/<rss\b/i.test(xml)) throw invalid("搜索服务未返回有效结果，请稍后重试。");
  return results;
}

export function pageText(html: string) {
  const skip = new Set([
    "script",
    "style",
    "noscript",
    "template",
    "svg",
    "nav",
    "footer",
    "iframe",
    "canvas",
    "form",
  ]);
  let title = "",
    inTitle = false,
    depth = 0,
    body = "",
    head = false;
  const block = /^(p|div|li|br|section|article|h[1-6]|tr|td)$/;
  new Parser({
    onopentag(name) {
      if (name === "title") inTitle = true;
      if (name === "head") head = true;
      if (skip.has(name)) depth++;
      if (!depth && block.test(name)) body += " ";
    },
    ontext(t) {
      if (depth) return;
      if (inTitle) title += t;
      else if (!head) body += t;
    },
    onclosetag(name) {
      if (name === "title") inTitle = false;
      if (name === "head") head = false;
      if (skip.has(name)) depth--;
      if (!depth && block.test(name)) body += " ";
    },
  }).end(html);
  return { title: clean(title).slice(0, 200), text: clean(body) };
}

const query = Type.Object(
  { query: Type.String({ minLength: 1, maxLength: 240, pattern: "\\S" }) },
  { additionalProperties: false },
);
const search: AgentTool<typeof query> = {
  name: "web_search",
  label: "联网搜索",
  parameters: query,
  description:
    "通过 Bing 搜索公开网页，最多五条。摘要不是正文，需要时使用 web_read。不得发送隐私。",
  async execute(_id, { query }, signal) {
    const url = new URL("https://cn.bing.com/search?format=rss");
    url.searchParams.set("q", query);
    const { bytes: xml } = await boundedResponse(
      url.href,
      512000,
      signal,
      undefined,
      undefined,
      true,
    );
    return response({ source: "Bing", results: searchResults(xml.toString("utf8")) });
  },
};
const page = Type.Object(
  { url: Type.String({ minLength: 9, maxLength: 2048 }) },
  { additionalProperties: false },
);
const read: AgentTool<typeof page> = {
  name: "web_read",
  label: "阅读网页",
  parameters: page,
  description:
    "读取公开 HTTPS 静态网页或文本，返回来源和前 10000 字符。仅跟随同源跳转，不执行脚本。",
  async execute(_id, { url }, signal) {
    const target = URL.parse(url);
    if (
      !target ||
      target.port ||
      target.protocol !== "https:" ||
      target.username ||
      target.password
    )
      throw invalid("请提供标准 HTTPS 网页地址。");
    const { bytes, type } = await boundedResponse(
      target.href,
      1500000,
      signal,
      { Accept: "text/html,text/plain" },
      ["text/html", "text/plain"],
      true,
    );
    const raw = bytes.toString("utf8");
    const { title, text } = type === "text/plain" ? { title: "", text: raw.trim() } : pageText(raw);
    if (!text) throw invalid("没有可读取的静态正文。");
    return response({
      url: target.href,
      title,
      text: text.slice(0, 10000),
      truncated: text.length > 10000,
    });
  },
};
export const webTools: AgentTool[] = [search, read];

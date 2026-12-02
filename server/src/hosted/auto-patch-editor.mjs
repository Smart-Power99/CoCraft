import { isStepCount, parsePartialJson, streamText, tool } from "ai";
import { z } from "zod";
import { joinMarkdown, markdownType, workHeading } from "./auto-markdown.mjs";
import { createChatModel } from "./gateway.mjs";

export const autoSummaryMarker = "[COCRAFT_AUTO_SUMMARY]";

const submit = tool({
  description: "一次交回本轮所有改动。没有可记录的信息时只填 no_change。",
  inputSchema: z.object({
    no_change: z.string().optional().describe("不需要修改方案的原因"),
    title: z.string().optional().describe("新建方案的标题，或聊天明确要求更改的标题"),
    ops: z.array(z.looseObject({
      op: z.enum(["replace", "insert", "delete"]),
      id: z.string().optional().describe("待替换或删除的块 id，插入时可为新块取临时 id"),
      after: z.string().nullable().optional().describe("插到该块或临时 id 之后，null 表示正文最前面"),
      text: z.string().optional().describe("新块或替换块的完整 Markdown"),
    })).optional().describe("按顺序执行的全部改动"),
    summary: z.string().optional().describe("一句话说明改了什么"),
  }),
});

const aliases = new Map(Object.entries({
  replace: "replace", update: "replace", edit: "replace", modify: "replace", set: "replace",
  insert: "insert", add: "insert", append: "insert", create: "insert", new: "insert",
  delete: "delete", remove: "delete", del: "delete",
}));
const typeAliases = new Map(Object.entries({
  h1: "heading", h2: "heading", h3: "heading", title: "heading", section: "heading",
  bullet: "list", bullets: "list", ul: "list", ol: "list", list_item: "list", item: "list", todo: "list",
  text: "paragraph", p: "paragraph", para: "paragraph",
}));
const blockTypes = new Set(["heading", "paragraph", "list", "quote", "table", "code", "rule"]);
const topAliases = new Set(["", "null", "none", "root", "__root__", "top", "start", "begin", "beginning", "head", "0"]);
const maxMarkdown = 30_000;
const maxArguments = 256 * 1024;

function line(value, max) {
  return typeof value === "string" ? Array.from(value.trim().replace(/\s+/g, " ")).slice(0, max).join("") : "";
}

function reference(value) {
  return typeof value === "string" || typeof value === "number" ? String(value).trim() : "";
}

function editType(raw, text) {
  const type = reference(raw.type).toLowerCase();
  return typeAliases.get(type) ?? (blockTypes.has(type) ? type : markdownType(text));
}

function splitHeading(type, text, eol) {
  if (type !== "heading") return { text, body: "" };
  const [first, ...rest] = text.split(eol);
  const heading = first.trim();
  const atx = /^#{1,6}[ \t]/.test(heading);
  if (!atx && /^(?:=+|-+)$/.test(rest[0]?.trim() ?? "")) {
    return { text: first + eol + rest[0], body: rest.slice(1).join(eol) };
  }
  return {
    text: atx ? heading : `## ${heading.replace(/^#+\s*/, "")}`,
    body: rest.join(eol).trim() ? rest.join(eol) : "",
  };
}

function editSummary(before, after, title) {
  const older = new Map(before.blocks.map(block => [block.id, block.text]));
  const newer = new Map(after.map(block => [block.id, block.text]));
  const added = after.filter(block => !older.has(block.id)).length;
  const updated = after.filter(block => older.has(block.id) && older.get(block.id) !== block.text).length;
  const removed = before.blocks.filter(block => !newer.has(block.id)).length;
  return [
    added && `新增 ${added} 段内容`, updated && `修改 ${updated} 段内容`, removed && `删除 ${removed} 段内容`,
    before.title && before.title !== title && `将标题改为「${title}」`,
  ].filter(Boolean).join("，") || "更新了方案";
}

export function applyPatch(snapshot, patch, { idPrefix = "N", rebase = false } = {}) {
  const before = snapshot ?? { title: "", blocks: [], prefix: "", suffix: "", eol: "\n" };
  const reason = line(patch?.no_change, 4000);
  const requestedTitle = rebase ? "" : line(patch?.title, 80);
  const unchanged = { ...before, changed: false, typingId: null, summary: null, reason: reason || "方案没有变化" };
  if (reason) return unchanged;

  const ops = Array.isArray(patch?.ops) ? patch.ops.filter(op => op && typeof op === "object" && !Array.isArray(op)) : [];
  if (!ops.length && !requestedTitle) return unchanged;

  const blocks = [...before.blocks];
  const originalIds = new Set(blocks.map(block => block.id));
  const names = new Map();
  const tails = new Map();
  const top = Symbol("开头"), end = Symbol("末尾");
  const titleBlock = workHeading(blocks[0]) ? blocks[0].id : null;
  const resolve = ref => names.get(ref) ?? ref;
  const indexOf = id => blocks.findIndex(block => block.id === id);
  let sequence = 0;
  const newBlock = (type, text) => ({ id: idPrefix + String(++sequence).padStart(7, "0"), type, text });
  let typingId = null;

  function insert(raw, text, forceEnd = false) {
    const type = editType(raw, text);
    const ref = reference(raw.after);
    let anchor = forceEnd ? end : topAliases.has(ref.toLowerCase()) ? top : resolve(ref);
    let index = tails.has(anchor) ? indexOf(tails.get(anchor)) + 1 : 0;
    if (!index) {
      if (anchor === top) index = blocks[0]?.id === titleBlock ? 1 : 0;
      else {
        index = indexOf(anchor) + 1;
        if (!index) {
          index = blocks.length;
          anchor = end;
        }
      }
    }
    // 新小节标题放在当前小节的原有正文之后。
    if (type === "heading" && (anchor !== top || index > 0)) {
      while (index < blocks.length && blocks[index].type !== "heading" && originalIds.has(blocks[index].id)) index++;
    }
    const heading = splitHeading(type, text, before.eol);
    const block = newBlock(type, heading.text);
    const inserted = heading.body ? [block, newBlock(markdownType(heading.body), heading.body)] : [block];
    const previous = blocks[index - 1]?.id;
    blocks.splice(index, 0, ...inserted);
    const last = inserted.at(-1).id;
    for (const [key, tail] of tails) if (tail === previous) tails.set(key, last);
    tails.set(anchor, last);
    if (reference(raw.id)) names.set(reference(raw.id), block.id);
    return last;
  }

  for (const raw of ops) {
    typingId = null;
    const ref = reference(raw.id);
    const op = aliases.get(reference(raw.op).toLowerCase()) ?? (ref ? "replace" : "insert");
    const index = ref ? indexOf(resolve(ref)) : -1;
    const text = typeof raw.text === "string" ? raw.text
      .replace(/^(?:[^\S\r\n]*(?:\r\n|[\r\n]))+|(?:(?:\r\n|[\r\n])[^\S\r\n]*)+$/g, "")
      .replace(/\r\n|[\r\n]/g, before.eol) : "";
    if (op === "delete") {
      if (index !== -1) blocks.splice(index, 1);
      continue;
    }
    if (!text.trim() || /^#+$/.test(text.trim())) continue;
    if (op === "insert" || index === -1) {
      typingId = insert(op === "insert" ? raw : {}, text, op === "replace");
      continue;
    }
    const block = blocks[index];
    const heading = splitHeading(block.type, text, before.eol);
    blocks[index] = { ...block, text: heading.text };
    typingId = block.id;
    if (heading.body) {
      const body = newBlock(markdownType(heading.body), heading.body);
      blocks.splice(index + 1, 0, body);
      typingId = body.id;
    }
  }

  if (!snapshot && !blocks.length) return unchanged;
  const firstTitle = Array.from(workHeading(blocks[0]) ?? "").slice(0, 80).join("");
  const title = requestedTitle || before.title || firstTitle || "方案";
  let markdown = joinMarkdown({ ...before, blocks });
  if ((!snapshot || requestedTitle || titleBlock || firstTitle) && title !== firstTitle) {
    if (blocks[0]?.id === titleBlock) {
      const prefix = blocks[0].text.match(/^#{1,3}[ \t]+/)?.[0] ?? "# ";
      blocks[0] = { ...blocks[0], text: prefix + title };
      markdown = joinMarkdown({ ...before, blocks });
    } else {
      markdown = `# ${title}` + (markdown ? before.eol.repeat(2) + markdown : "");
    }
  }
  if (!markdown.trim() || markdown.length > maxMarkdown) throw new Error("AI 总结后的方案长度无效");
  if (snapshot && title === before.title && markdown === joinMarkdown(before)) return unchanged;
  return { ...before, blocks, title, markdown, changed: true, typingId,
    summary: line(patch?.summary, 4000) || editSummary(before, blocks, title), reason: null };
}

function parseText(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start < 0 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); }
  catch { return null; }
}

const isPatch = value => value && typeof value === "object" && !Array.isArray(value);

export async function runPatchEditor({ settings, snapshot, system, messages, signal, reasoningEffort, onPhase, onPartial }) {
  const current = snapshot && { title: snapshot.title, blocks: snapshot.blocks.map(({ id, type, text }) => ({ id, type, text })) };
  const result = streamText({
    model: createChatModel(settings), system,
    messages: [{ role: "user", content: `当前方案（JSON）\n${JSON.stringify(current)}` }, ...messages],
    tools: { submit }, stopWhen: isStepCount(1),
    temperature: settings.temperature, maxOutputTokens: settings.maxOutputTokens,
    providerOptions: reasoningEffort ? { litellm: { reasoningEffort } } : undefined,
    abortSignal: signal, maxRetries: 0,
    onError: () => {}, telemetry: { isEnabled: false },
  });
  let submitId, patch, phase;
  let input = "", text = "", failed = false;
  function advance(next) {
    if (phase === next || phase === "writing") return;
    phase = next;
    onPhase?.(phase);
  }
  async function preview(raw) {
    if (raw.length > maxArguments) throw new Error("AI 总结的改动参数过长");
    if (!onPartial) return;
    const start = raw.indexOf("{");
    if (start < 0) return;
    const { value } = await parsePartialJson(raw.slice(start));
    if (!signal?.aborted && isPatch(value)) onPartial(value);
  }
  for await (const part of result.fullStream) {
    if (signal?.aborted) continue;
    if (part.type === "error" || part.type === "abort" || part.finishReason === "error") failed = true;
    if (part.type === "reasoning-delta" && part.text) advance("thinking");
    if (part.type === "text-delta" && part.text) {
      advance("writing");
      text += part.text;
      if (!submitId) await preview(text);
    }
    if (part.type === "tool-input-start" && part.toolName === "submit") submitId ??= part.id;
    if (part.type === "tool-input-delta" && part.id === submitId && part.delta) {
      advance("writing");
      input += part.delta;
      await preview(input);
    }
    if (part.type === "tool-call" && part.toolName === "submit" && patch === undefined) {
      advance("writing");
      patch = typeof part.input === "string" ? parseText(part.input) : part.input;
      if (isPatch(patch)) onPartial?.(patch);
    }
  }
  signal?.throwIfAborted();
  if (failed) throw new Error("模型未能完成 AI 总结");
  patch ??= parseText(text);
  if (!isPatch(patch)) throw new Error("模型没有交回改动");
  return patch;
}

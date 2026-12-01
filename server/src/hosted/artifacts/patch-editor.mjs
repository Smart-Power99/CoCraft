import { parsePartialJson, streamText, tool } from "ai";
import { z } from "zod";
import { createChatModel } from "../gateway.mjs";
import { describeEdit, hasChanges, isTopAlias, singleLine, splitHeading } from "./ai-editor.mjs";
import { BLOCK_TYPES, LIMITS, newBlockId, validateBlocks, validateTitle } from "./blocks.mjs";

// 单请求编辑：模型一次调用 submit 交回全部改动，服务端一次性应用。
// 实测同一条「明天去上海」：多步工具链（建文档→插块→再插块→结束）来回 5 次请求、42 秒；
// 一次请求 deepseek-v4.1-flash 约 4 秒、glm-5.3-flash 约 11 秒。
// 没有逐步纠错的机会，所以应用改动时尽量宽容：认不出的操作跳过，自造的 id 尽量对上。

const opSchema = z.object({
  op: z.enum(["replace", "insert", "delete"]).describe("replace 改写已有块；insert 插入新块；delete 删除块"),
  id: z.string().optional().describe("replace/delete：目标块 id。insert：可选，给新块起个临时名（如 n1），后面的 insert 可以把它当 after"),
  after: z.string().nullable().optional().describe("insert：放在哪个块（或临时名）后面；null 表示放在最前面"),
  type: z.enum(BLOCK_TYPES).optional().describe("insert：块类型，标题用 heading（text 以 ## 开头）"),
  text: z.string().optional().describe("replace/insert：块的完整内容"),
});

export const submitSchema = z.object({
  no_change: z.string().optional().describe("不需要修改方案时写原因，并省略其余字段"),
  title: z.string().optional().describe("方案标题。新建方案时必填；已有方案只有需要改名时才填"),
  ops: z.array(opSchema).optional().describe("按顺序执行的全部改动"),
  summary: z.string().optional().describe("一句话说明改了什么"),
});

const opAliases = {
  replace: "replace", update: "replace", edit: "replace", modify: "replace", set: "replace",
  insert: "insert", add: "insert", append: "insert", create: "insert", new: "insert",
  delete: "delete", remove: "delete", del: "delete",
};
const typeAliases = {
  h1: "heading", h2: "heading", h3: "heading", title: "heading", section: "heading",
  bullet: "list", bullets: "list", ul: "list", ol: "list", list_item: "list", item: "list", todo: "list",
  text: "paragraph", p: "paragraph", para: "paragraph",
};

function blockType(type, text) {
  const name = typeof type === "string" ? type.trim().toLowerCase() : "";
  if (BLOCK_TYPES.includes(name)) return name;
  if (typeAliases[name]) return typeAliases[name];
  return /^#{1,3}\s/.test(text.trim()) ? "heading" : "paragraph";
}

const clip = (text, max) => Array.from(text.trim()).slice(0, max).join("");

// 把模型交回的 patch 应用到工作副本上，返回和 runBlockEditor 相同的结构
export function applyPatch(snapshot, patch, { newId = newBlockId, onTypingId } = {}) {
  const original = snapshot
    ? { title: validateTitle(snapshot.title), blocks: validateBlocks(snapshot.blocks) }
    : { title: "", blocks: [] };
  const ops = Array.isArray(patch?.ops) ? patch.ops.filter(op => op && typeof op === "object") : [];
  const reason = typeof patch?.no_change === "string" ? patch.no_change.trim() : "";
  if (!ops.length) return noChange(original, reason);

  let title = original.title;
  let typingId = null;
  const blocks = [...original.blocks];
  const used = new Set(blocks.map(({ id }) => id));
  const fresh = () => {
    let id = newId();
    while (used.has(id)) id = newId();
    used.add(id);
    return id;
  };
  const names = new Map();       // 模型给新块起的临时名 → 真实 id
  const tails = new Map();       // 插入位置 → 该位置最近插入的块，保证同一位置的多块按顺序排列
  const resolve = ref => names.get(String(ref).trim()) ?? String(ref).trim();
  const indexOf = id => blocks.findIndex(block => block.id === id);
  const originalIds = new Set(blocks.map(({ id }) => id));

  for (const raw of ops) {
    typingId = null;
    const op = opAliases[String(raw.op ?? "").trim().toLowerCase()] ?? (raw.id == null ? "insert" : "replace");
    let text = typeof raw.text === "string" ? clip(raw.text, LIMITS.maxText) : "";
    // 只有 # 的文本没有内容（流式参数里常见：标题名还没写出来）
    if (/^#+$/.test(text)) text = "";
    if (op === "delete") {
      const index = raw.id == null ? -1 : indexOf(resolve(raw.id));
      if (index !== -1) blocks.splice(index, 1);
      continue;
    }
    if (op === "replace") {
      const index = raw.id == null ? -1 : indexOf(resolve(raw.id));
      // 找不到目标时当作新增，信息不丢
      if (index === -1) {
        if (text) typingId = insert({ ...raw, after: undefined, id: undefined }, text, "$end");
        continue;
      }
      if (!text) continue;
      const heading = splitHeading(blocks[index].type, text);
      blocks[index] = { ...blocks[index], text: heading.text };
      typingId = blocks[index].id;
      if (heading.body) {
        typingId = fresh();
        blocks.splice(index + 1, 0, { id: typingId, type: "paragraph", text: heading.body });
      }
      continue;
    }
    if (text) typingId = insert(raw, text);
  }

  function insert(raw, text, forced) {
    const type = blockType(raw.type, text);
    let anchor = forced ?? (isTopAlias(raw.after) ? "$top" : resolve(raw.after));
    let index;
    const tail = tails.has(anchor) ? indexOf(tails.get(anchor)) : -1;
    if (tail !== -1) index = tail + 1;
    else if (anchor === "$top") index = 0;
    else {
      const found = anchor === "$end" ? -1 : indexOf(anchor);
      // 引用了不存在的块：追加到末尾
      if (found === -1) anchor = "$end";
      index = found === -1 ? blocks.length : found + 1;
    }
    // 实测（glm-5.3-flash）：模型把「集合」插在「## 地点」正下方，再把新小节「## 分工」接在它后面，
    // 原来「地点」下的「上海」就被挤到了文档末尾。新小节标题不能切开已有小节的正文：顺延到正文之后。
    if (type === "heading" && anchor !== "$top") {
      while (index < blocks.length && blocks[index].type !== "heading" && originalIds.has(blocks[index].id)) index++;
    }
    const heading = splitHeading(type, text);
    const id = fresh();
    const inserted = [{ id, type, text: heading.text }];
    if (heading.body) inserted.push({ id: fresh(), type: "paragraph", text: heading.body });
    const previous = blocks[index - 1]?.id;
    blocks.splice(index, 0, ...inserted);
    // 插在某个位置的最后一块后面时，那个位置的末尾也跟着后移：
    // 「## 时间」后面补了正文，再往最前面插「## 集合」时会排在正文之后
    const last = inserted.at(-1).id;
    for (const [key, id] of tails) if (id === previous) tails.set(key, last);
    tails.set(anchor, last);
    if (raw.id != null && String(raw.id).trim()) names.set(String(raw.id).trim(), id);
    return last;
  }

  if (typeof patch.title === "string" && patch.title.trim()) title = validateTitle(clip(patch.title, LIMITS.maxTitle));
  if (!snapshot && !title) {
    const heading = blocks.find(block => block.type === "heading");
    title = heading ? clip(heading.text.replace(/^#+\s*/, ""), LIMITS.maxTitle) : "方案";
  }
  const after = { title, blocks: validateBlocks(blocks) };
  onTypingId?.(typingId);
  const changed = snapshot ? hasChanges(original, after) : after.blocks.length > 0;
  if (!changed) return noChange(original, reason);
  let summary = "";
  if (typeof patch.summary === "string" && patch.summary.trim()) summary = singleLine(patch.summary);
  summary ||= describeEdit(original, after) || "更新了方案";
  return { changed: true, ...after, summary, noChangeReason: null };
}

function noChange(original, reason) {
  return { changed: false, ...original, summary: "", noChangeReason: reason ? singleLine(reason) : "方案没有变化" };
}

// 模型没调用工具、直接在正文里写了 JSON 时也认
function parseText(text) {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start === -1 || end <= start) return null;
  try { return JSON.parse(text.slice(start, end + 1)); }
  catch { return null; }
}

export async function runPatchEditor({ settings, snapshot, system, messages, signal, reasoningEffort, onReasoning, onPhase, onPartial }) {
  const description = snapshot
    ? "一次交回对方案的全部改动；不需要修改时只填 no_change"
    : "目前还没有方案。有值得记录的信息时填 title 并用 insert 写入内容；没有时只填 no_change";
  const result = streamText({
    model: createChatModel(settings), system,
    messages: [{ role: "user", content: `当前方案（JSON）\n${JSON.stringify(snapshot ? { title: snapshot.title, blocks: snapshot.blocks } : null)}` }, ...messages],
    tools: { submit: tool({ description, inputSchema: submitSchema }) },
    providerOptions: reasoningEffort ? { litellm: { reasoningEffort } } : undefined,
    abortSignal: signal, maxRetries: 0,
    // Provider errors can contain the request body and gateway credentials.
    onError: () => {}, telemetry: { isEnabled: false },
  });
  let failed = false;
  let patch;
  let text = "";
  let submitId;
  let input = "";
  let phase;
  const advancePhase = next => {
    if (phase === next || phase === "writing") return;
    phase = next;
    onPhase?.(phase);
  };
  for await (const part of result.fullStream) {
    if (signal?.aborted) continue;
    if (part.type === "reasoning-delta" && part.text) {
      advancePhase("thinking");
      onReasoning?.(part.text);
    }
    if (part.type === "error" || part.type === "abort" || part.finishReason === "error") failed = true;
    if (part.type === "text-delta" && part.text) {
      advancePhase("writing");
      text += part.text;
    }
    if (part.type === "tool-input-start" && part.toolName === "submit") submitId ??= part.id;
    if (part.type === "tool-input-delta" && part.delta) {
      advancePhase("writing");
      if (onPartial && part.id === submitId) {
        input += part.delta;
        const { value } = await parsePartialJson(input);
        if (!signal?.aborted && value && typeof value === "object" && !Array.isArray(value)) onPartial(value);
      }
    }
    // 参数不完全符合 schema 的调用也会带着原始输入到这里，交给 applyPatch 宽容处理
    if (part.type === "tool-call" && part.toolName === "submit" && patch === undefined) {
      patch = typeof part.input === "string" ? parseText(part.input) : part.input;
    }
  }
  signal?.throwIfAborted();
  if (failed) throw new Error("模型未能完成方案编辑");
  patch ??= parseText(text);
  if (!patch || typeof patch !== "object") throw new Error("模型没有交回改动");
  return applyPatch(snapshot, patch);
}

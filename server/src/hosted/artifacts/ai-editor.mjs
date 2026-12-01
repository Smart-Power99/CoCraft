import { isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { createChatModel } from "../gateway.mjs";
import { BLOCK_TYPES, BlockError, blockHash, newBlockId, validateBlocks, validateTitle } from "./blocks.mjs";
import { describeChange, diffTrees } from "./diff.mjs";

const blockIdInput = z.object({ id: z.string() });
const textInput = z.string();
const previewLength = 60;

export function singleLine(value) {
  const line = value.trim().replace(/\s+/g, " ");
  if (!line) throw new BlockError("请填写一句话说明");
  return Array.from(line).slice(0, 4000).join("");
}

// 实测（glm-5.3-flash）：插到最前面时 after 会写成 "null"、""、"root"、"__root__" 或干脆不传
const topAliases = new Set(["", "null", "none", "root", "__root__", "top", "start", "begin", "beginning", "head", "0"]);
export const isTopAlias = after => after == null || topAliases.has(String(after).trim().toLowerCase());

// 标题块必须以 # 开头；模型常常只写标题文字，这里补上二级标题前缀
function normalizeHeading(text) {
  return /^#{1,3} /.test(text.trim()) ? text : `## ${text.trim().replace(/^#+\s*/, "")}`;
}

// 实测：模型会把「## 时间\n2026年12月2日」整段写进一个标题块，之后改日期时连小节名一起覆盖掉。
// 标题块只保留第一行，其余内容拆成紧跟其后的段落块。
export function splitHeading(type, text) {
  if (type !== "heading" || typeof text !== "string") return { text, body: null };
  const [first, ...rest] = text.trim().split("\n");
  const body = rest.join("\n").trim();
  return { text: normalizeHeading(first), body: body || null };
}

export function hasChanges(original, { title, blocks }) {
  return title !== original.title || blocks.length !== original.blocks.length || blocks.some((block, index) => {
    const previous = original.blocks[index];
    return block.id !== previous.id || block.type !== previous.type || block.text !== previous.text;
  });
}

// The editor operates on a private working copy. Auto-organize, the console and
// queued tasks own their prompts, persistence, conflict policy and room events.
// A null snapshot enables create_doc. Creation stays in memory until the caller
// commits the result. Callers that stream reasoning can opt in with onReasoning.
export async function runBlockEditor({ settings, snapshot, system, messages, signal, allowNoChange = false, onReasoning }) {
  const original = snapshot
    ? { title: validateTitle(snapshot.title), blocks: validateBlocks(snapshot.blocks) }
    : { title: "", blocks: [] };
  let { title, blocks } = original;
  const usedIds = new Set(blocks.map(({ id }) => id));
  let hasDocument = Boolean(snapshot);
  let outcome;

  function indexOfBlock(id) {
    const index = blocks.findIndex(block => block.id === id);
    if (index === -1) throw new BlockError(missingId(id));
    return index;
  }

  // 告诉模型有哪些 id 可用，它才能在下一步自己改正
  function missingId(id) {
    const known = blocks.map(block => block.id);
    return `没有找到块 id「${id}」。` + (known.length ? `现有的块 id：${known.join("、")}。` : "方案还没有任何块。")
      + "要插到最前面，after 传 null。";
  }

  // 一次并行插入多块时模型会引用自己编出来、实际不存在的 id（如 "h-1"）：
  // 追加到末尾，并在结果里说明，避免整条链失败。
  function insertIndex(after) {
    if (isTopAlias(after)) return { index: 0 };
    const index = blocks.findIndex(block => block.id === after);
    if (index !== -1) return { index: index + 1 };
    return { index: blocks.length, note: `没有找到块 id「${after}」，已追加到末尾。插入新块后请使用返回的 id。` };
  }

  function freshId() {
    let id = newBlockId();
    while (usedIds.has(id)) id = newBlockId();
    usedIds.add(id);
    return id;
  }

  function checkedTool(description, inputSchema, apply, requiresDocument = true) {
    return tool({
      description, inputSchema,
      execute(input) {
        signal?.throwIfAborted();
        if (outcome) return { ok: false, error: "编辑已经结束" };
        if (requiresDocument && !hasDocument) return { ok: false, error: "请先调用 create_doc 创建方案" };
        try { return { ok: true, ...apply(input) }; }
        catch (error) {
          if (error instanceof BlockError) return { ok: false, error: error.message };
          throw error;
        }
      },
    });
  }

  const tools = {
    replace_block: checkedTool("改写指定的块，保留原有类型", blockIdInput.extend({ text: textInput }), ({ id, text }) => {
      const index = indexOfBlock(id);
      const heading = splitHeading(blocks[index].type, text);
      let next = blocks.with(index, { ...blocks[index], text: heading.text });
      if (heading.body) next = next.toSpliced(index + 1, 0, { id: freshId(), type: "paragraph", text: heading.body });
      blocks = validateBlocks(next);
    }),
    insert_block: checkedTool(
      "插入一块，放在 after 指定的块之后；after 传 null 时插到最前面。after 只能用当前方案里已有的块 id，或之前 insert_block 返回的 id。heading 类型的 text 以 ## 开头",
      z.object({ after: z.string().nullable().optional(), type: z.enum(BLOCK_TYPES), text: textInput }),
      ({ after, type, text }) => {
        const { index, note } = insertIndex(after);
        const heading = splitHeading(type, text);
        const id = freshId();
        const inserted = [{ id, type, text: heading.text }];
        if (heading.body) inserted.push({ id: freshId(), type: "paragraph", text: heading.body });
        blocks = validateBlocks(blocks.toSpliced(index, 0, ...inserted));
        // 拆出来的正文块也把 id 告诉模型，之后改内容时改这一块，不碰标题
        const result = inserted.length > 1 ? { id, bodyId: inserted[1].id } : { id };
        return note ? { ...result, note } : result;
      },
    ),
    delete_block: checkedTool("删除指定的块", blockIdInput, ({ id }) => {
      blocks = validateBlocks(blocks.toSpliced(indexOfBlock(id), 1));
    }),
    set_title: checkedTool("修改方案标题", z.object({ title: textInput }), input => {
      title = validateTitle(input.title);
    }),
    finish: checkedTool("结束编辑，用一句话说明改了什么", z.object({ summary: textInput }), ({ summary }) => {
      if (!snapshot && !blocks.length) throw new BlockError("请先给新方案写入内容");
      outcome = { summary: singleLine(summary) };
    }),
  };
  if (!hasDocument) {
    tools.create_doc = checkedTool("创建一份块列表为空的方案，再用块工具写入内容", z.object({ title: textInput }), input => {
      if (hasDocument) throw new BlockError("已经创建方案");
      title = validateTitle(input.title);
      hasDocument = true;
    }, false);
  }
  if (allowNoChange) {
    tools.no_change = checkedTool("结束任务，保留原方案并说明不用修改的原因", z.object({ reason: textInput }), ({ reason }) => {
      outcome = { reason: singleLine(reason) };
    }, false);
  }

  const result = streamText({
    model: createChatModel(settings), system,
    messages: [{ role: "user", content: `当前方案（JSON）\n${JSON.stringify(snapshot ? original : null)}` }, ...messages],
    tools, stopWhen: [isStepCount(8), () => Boolean(outcome)], abortSignal: signal, maxRetries: 0,
    // Provider errors can contain the request body and gateway credentials.
    onError: () => {}, telemetry: { isEnabled: false },
  });
  let failed = false;
  let stepText = "";
  let lastText = "";
  for await (const part of result.fullStream) {
    // Keep draining after abort so the SDK can release both sides of its stream.
    if (signal?.aborted) continue;
    if (part.type === "reasoning-delta") onReasoning?.(part.text);
    if (part.type === "error" || part.type === "abort" || part.finishReason === "error") failed = true;
    // Invalid tool calls are tool results the model can correct on the next step.
    if (part.type === "start-step") stepText = "";
    if (part.type === "text-delta") {
      stepText = Array.from((stepText + part.text).trimStart()).slice(0, previewLength).join("");
    }
    if (part.type === "finish-step" && stepText.trim()) lastText = stepText.trim();
  }
  signal?.throwIfAborted();
  if (failed) throw new Error("模型未能完成方案编辑");

  const changed = !outcome?.reason && (snapshot ? hasChanges(original, { title, blocks }) : blocks.length > 0);
  if (!changed) return { changed: false, ...original, summary: "", noChangeReason: outcome?.reason ?? "方案没有变化" };
  // 模型没调 finish 时，按实际改动生成说明（如「改了「时间」等 2 块」），不用空泛的「更新了方案」
  const summary = outcome?.summary ?? (describeEdit(original, { title, blocks }) || lastText || "更新了方案");
  return { changed: true, title, blocks, summary, noChangeReason: null };
}

export function describeEdit(before, after) {
  const byHash = new Map();
  const snapshot = ({ title, blocks }) => ({
    title,
    tree: blocks.map(block => {
      const hash = blockHash(block.type, block.text);
      byHash.set(hash, block);
      return { id: block.id, hash };
    }),
  });
  const blockOf = hash => byHash.get(hash);
  const { entries } = diffTrees({ from: before.blocks.length ? snapshot(before) : null, to: snapshot(after), blockOf });
  const text = describeChange({ entries, blockOf });
  return text === "没有块改动" ? (after.title !== before.title ? `把标题改为「${after.title}」` : "") : text;
}

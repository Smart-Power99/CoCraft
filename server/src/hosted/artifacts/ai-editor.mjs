import { isStepCount, streamText, tool } from "ai";
import { z } from "zod";
import { createChatModel } from "../gateway.mjs";
import { BLOCK_TYPES, BlockError, blockHash, newBlockId, validateBlocks, validateTitle } from "./blocks.mjs";
import { describeChange, diffTrees } from "./diff.mjs";

const blockIdInput = z.object({ id: z.string() });
const textInput = z.string();
const previewLength = 60;

function singleLine(value) {
  const line = value.trim().replace(/\s+/g, " ");
  if (!line) throw new BlockError("请填写一句话说明");
  return Array.from(line).slice(0, 4000).join("");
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
    if (index === -1) throw new BlockError("没有找到指定的块 id");
    return index;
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
      blocks = validateBlocks(blocks.with(index, { ...blocks[index], text }));
    }),
    insert_block: checkedTool("插到指定块之后。after 为 null 时插到最前面", z.object({
      after: z.string().nullable(), type: z.enum(BLOCK_TYPES), text: textInput,
    }), ({ after, type, text }) => {
      const index = after === null ? 0 : indexOfBlock(after) + 1;
      let id = newBlockId();
      while (usedIds.has(id)) id = newBlockId();
      blocks = validateBlocks(blocks.toSpliced(index, 0, { id, type, text }));
      usedIds.add(id);
      return { id };
    }),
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

  const changed = !outcome?.reason && (snapshot
    ? title !== original.title || blocks.length !== original.blocks.length || blocks.some((block, index) => {
      const previous = original.blocks[index];
      return block.id !== previous.id || block.type !== previous.type || block.text !== previous.text;
    })
    : blocks.length > 0);
  if (!changed) return { changed: false, ...original, summary: "", noChangeReason: outcome?.reason ?? "方案没有变化" };
  // 模型没调 finish 时，按实际改动生成说明（如「改了「时间」等 2 块」），不用空泛的「更新了方案」
  const summary = outcome?.summary ?? (describeEdit(original, { title, blocks }) || lastText || "更新了方案");
  return { changed: true, title, blocks, summary, noChangeReason: null };
}

function describeEdit(before, after) {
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

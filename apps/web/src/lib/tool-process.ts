import type { AgentStep, ToolStep } from "../conversation.ts";

export type Call = { kind: "tool"; key: string; tool: ToolStep };
export type Item =
  | { kind: "thinking"; key: string; step: AgentStep; streaming: boolean }
  | { kind: "text"; key: string; text: string; streaming: boolean }
  | Call;

// Keep the original transcript intact for the next model call.
export function visibleProcess(items: Item[], live: boolean) {
  return items.filter(
    (item) => item.kind !== "tool" || (!item.tool.isError && (live || item.tool.done)),
  );
}

function category(name: string) {
  if (name === "skill_resource" || name === "load_skill") return "查阅技能资料";
  if (
    /^(read|ls|find|grep|view_attachment|read_attachment|list_attachments|excel_read|word_read)$/.test(
      name,
    )
  )
    return "查看文件";
  if (/^(edit|text_replace|word_replace_text|excel_update_cells)$/.test(name)) return "编辑文件";
  if (/^(write|text_create|word_create|excel_create|pdf_write)$/.test(name)) return "创建文件";
  if (name.startsWith("web_")) return "检索资料";
  const server = /^mcp__(.+?)__/.exec(name)?.[1];
  if (server) return "MCP · " + server;
  return "";
}
export type Group = { kind: "group"; key: string; label: string; calls: Call[] };
export function groupCalls(items: Item[]) {
  const rows: (Item | Group)[] = [];
  for (let i = 0; i < items.length;) {
    const item = items[i++]!;
    const label = item.kind === "tool" && item.tool.done ? category(item.tool.name) : "";
    if (item.kind !== "tool" || !label) {
      rows.push(item);
      continue;
    }
    const calls = [item];
    while (i < items.length) {
      const next = items[i]!;
      if (next.kind !== "tool" || !next.tool.done || category(next.tool.name) !== label) break;
      calls.push(next);
      i++;
    }
    if (calls.length < 3) rows.push(...calls);
    else rows.push({ kind: "group", key: "group-" + item.key, label, calls });
  }
  return rows;
}

// Only link successful workspace outputs to the exact file approved for delivery in this run.
export function outputId(tool: ToolStep) {
  if (
    !tool.done ||
    tool.isError ||
    !tool.result ||
    !/^(write|edit|text_create|text_replace|word_create|word_replace_text|excel_create|excel_update_cells|pdf_write|image_gen)$/.test(
      tool.name,
    )
  )
    return;
  try {
    const file = JSON.parse(tool.result);
    if (typeof file?.id === "string") return file.id as string;
  } catch {
    /* No link for a truncated result. */
  }
}

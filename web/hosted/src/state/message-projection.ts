import type { Message } from "../api/types";

export function normalizeMessage(m: Message): Message {
  return {
    ...m,
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    reasoning: typeof m.reasoning === "string" ? m.reasoning : "",
    reasoningMs: typeof m.reasoningMs === "number" ? m.reasoningMs : null,
  };
}

export function upsertMessage(list: Message[], rawIncoming: Message, modelChat = false): Message[] {
  const incoming = normalizeMessage(rawIncoming);
  const idx = list.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const existing = list[idx]!;
    if (incoming.rev < existing.rev || (incoming.rev === existing.rev &&
      incoming.status === "streaming" && existing.status === "streaming" &&
      existing.text.length > incoming.text.length && existing.reasoning.length > incoming.reasoning.length)) {
      return list;
    }
    let merged = incoming;
    if (existing.status === "streaming" && incoming.status === "streaming") {
      merged = {
        ...incoming,
        text: existing.text.length > incoming.text.length ? existing.text : incoming.text,
        reasoning: existing.reasoning.length > incoming.reasoning.length ? existing.reasoning : incoming.reasoning,
        reasoningMs: incoming.reasoningMs ?? existing.reasoningMs,
      };
    }
    const next = list.slice();
    next[idx] = existing.branches && !merged.branches ? { ...merged, branches: existing.branches } : merged;
    return next.sort((a, b) => a.seq - b.seq);
  }
  if (modelChat && incoming.replyTo !== (list.at(-1)?.id ?? null)) return list;
  const next = [...list, incoming];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

export function mergeOlderMessages(existing: Message[], older: Message[]): Message[] {
  if (older.length === 0) return existing;
  const map = new Map<string, Message>();
  for (const m of older) map.set(m.id, m);
  for (const m of existing) {
    const prev = map.get(m.id);
    if (!prev || m.rev >= prev.rev) {
      map.set(m.id, m);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
}

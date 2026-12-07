export type Member = '林舟' | '乔一';
export type Piece = { title: string; kind: '网页' | '图片' | '手记'; notes: string[] };
export type Snapshot = { id: string; work: string; base: string | null; source: string | null; author: Member; piece: Piece };
export type Room = { versions: Snapshot[]; history: Record<string, string[]>; chat: { author: Member; text: string; version?: string }[] };
export const id = () => crypto.randomUUID();
export const head = (room: Room, work: string) => room.history[work]?.at(-1) ?? null;
export function seed(empty: boolean): Room {
  const room: Room = { versions: [], history: {}, chat: [] };
  if (empty) return room;
  const pieces: Piece[] = [
    { kind: '网页', title: '河岸步行指南', notes: [] },
    { kind: '图片', title: '沿河路线图', notes: [] },
    { kind: '手记', title: '岸边采集手记', notes: ['从旧码头出发，沿北岸向东走。', '桥下有长椅，适合留作沿途的第一个休息点。'] },
  ];
  for (const [i, piece] of pieces.entries()) {
    const work = `work-${i}`, version = `first-${i}`;
    room.versions.push({ id: version, work, base: null, source: null, author: '林舟', piece });
    room.history[work] = [version];
  }
  room.chat.push({ author: '乔一', text: '沿河走一遍吧，我想把桥下的休息点也标出来。' });
  return room;
}
export function share(room: Room, draft: Snapshot): Room {
  if (room.versions.some(v => v.id === draft.id)) return room;
  return { ...room, versions: [...room.versions, draft], chat: [...room.chat, { author: draft.author, text: '分享了候选', version: draft.id }] };
}
export function adopt(room: Room, versionId: string, member: Member): Room {
  const version = room.versions.find(v => v.id === versionId);
  if (!version || member !== '林舟') return room;
  if (head(room, version.work) !== version.base || room.history[version.work]?.includes(version.id)) return room;
  return { ...room, history: { ...room.history, [version.work]: [...(room.history[version.work] ?? []), version.id] } };
}

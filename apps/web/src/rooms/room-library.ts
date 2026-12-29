import type { SessionFile } from "@cocraft/protocol";
import { fileSeries } from "../components/fileSeries.ts";
import type { Item, Room } from "./Board.tsx";
import { roomFile } from "./room-file-info.ts";

export type PersonalFiles = { sessionId: string; files: SessionFile[] };
export type Selection = Item | { sessionId: string; file: SessionFile };
export type FileScope = "all" | "canvas" | "removed" | "private";
export const nameOf = (entry: Selection) => ("file" in entry ? entry.file.name : entry.title);
export const keyOf = (entry: Selection) =>
  "file" in entry ? entry.sessionId + ":" + entry.file.id : entry.id;
export const kindOf = (entry: Selection) => ("file" in entry ? entry.file.kind : entry.kind);

export function roomLibrary(
  room: Pick<Room, "people" | "cards">,
  personal: PersonalFiles | undefined,
  query: string,
  scope: FileScope,
  sort: "recent" | "name" = "recent",
) {
  const { replaced, revisions } = fileSeries(personal?.files ?? []);
  const terms = query.toLowerCase().trim().split(/\s+/u).filter(Boolean);
  const authors = new Map(room.people.map((p) => [p.id, p.name]));
  const groups = new Map<string, Item[]>();
  const hints = new Map<string, string>();
  const privateFiles: Selection[] = [];
  const names = new Map<string, number>();
  const canvas = room.cards.filter((i) => i.onCanvas);
  function matches(entry: Selection) {
    const title = nameOf(entry);
    const { group, label } = roomFile(kindOf(entry), title);
    const author = "file" in entry ? "" : (authors.get(entry.author) ?? "");
    const body = "file" in entry ? "" : entry.body;
    const fields = [title, group, label, author].join(" ").toLowerCase();
    const content = terms.length ? body.toLowerCase() : "";
    const missing = terms.filter((term) => !fields.includes(term));
    if (!missing.every((term) => content.includes(term))) return;
    const key = keyOf(entry);
    if (missing.length) {
      const start = Math.max(0, content.indexOf(missing[0]!) - 8);
      hints.set(
        key,
        (start ? "…" : "") +
          body
            .slice(start, start + 80)
            .replace(/^\s*(?:#{1,6}|[-*>])\s+/gm, "")
            .replace(/\*\*|__|~~/g, "")
            .replace(/\s+/gu, " ")
            .trim(),
      );
    } else if (terms.length && author && terms.some((term) => author.toLowerCase().includes(term)))
      hints.set(key, author);
    const name = ("file" in entry ? "private:" : "shared:") + title;
    names.set(name, (names.get(name) ?? 0) + 1);
    return group;
  }
  if (scope !== "private")
    for (const item of [...room.cards].reverse()) {
      if ((scope === "canvas" && !item.onCanvas) || (scope === "removed" && item.onCanvas))
        continue;
      const group = matches(item);
      if (!group) continue;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group)!.push(item);
    }
  if (personal && (scope === "private" || scope === "all")) {
    for (const file of [...personal.files].reverse()) {
      if (!terms.length && replaced.has(file.id)) continue;
      const entry = { file, sessionId: personal.sessionId };
      if (matches(entry)) privateFiles.push(entry);
    }
  }
  const stacks = new Map<string, Item[][]>();
  const compare = (a: Selection, b: Selection) =>
    nameOf(a).localeCompare(nameOf(b), "zh-CN", { numeric: true });
  if (sort === "name") privateFiles.sort(compare);
  for (const [group, entries] of groups) {
    const byTitle = new Map<string, Item[]>();
    for (const item of entries) {
      // Only group display rows. Shared publications have no parent/version relationship.
      const key = JSON.stringify([item.kind, item.title, item.kind ? null : item.id]);
      const list = byTitle.get(key);
      if (list) list.push(item);
      else byTitle.set(key, [item]);
    }
    const rows = [...byTitle.values()];
    if (sort === "name") rows.sort((a, b) => compare(a[0]!, b[0]!));
    stacks.set(group, rows);
  }
  const shared = Array.from(stacks.values()).flat(2);
  const duplicate = (entry: Selection) =>
    (names.get(("file" in entry ? "private:" : "shared:") + nameOf(entry)) ?? 0) > 1;
  return {
    groups,
    stacks,
    privateFiles,
    shared,
    canvas,
    authors,
    hints,
    duplicate,
    replaced,
    revisions,
  };
}

export type RoomLibrary = ReturnType<typeof roomLibrary>;

// Never advance from shared content into a personal file, even with an identical name.
export function previewSequence(library: RoomLibrary, current: Selection, fromFiles: boolean) {
  const list =
    "file" in current ? library.privateFiles : fromFiles ? library.shared : library.canvas;
  const index = list.findIndex((i) => keyOf(i) === keyOf(current));
  if (index < 0 || list.length < 2) return;
  return {
    index,
    total: list.length,
    previous: list[(index + list.length - 1) % list.length]!,
    next: list[(index + 1) % list.length]!,
  };
}

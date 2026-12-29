import type { SessionFile } from "@cocraft/protocol";

// Names are not identities. Only an explicit parent can make a file historical.
export function fileSeries<T extends Pick<SessionFile, "id" | "parentId">>(files: T[]) {
  const byId = new Map(files.map((file) => [file.id, file]));
  const replaced = new Set(files.flatMap((file) => (file.parentId ? [file.parentId] : [])));
  const revisions = new Map<string, T[]>();
  for (const file of files) {
    if (replaced.has(file.id)) continue;
    const previous: T[] = [];
    const seen = new Set([file.id]);
    let parent = file.parentId;
    while (parent && !seen.has(parent)) {
      const item = byId.get(parent);
      if (!item) break;
      previous.push(item);
      seen.add(parent);
      parent = item.parentId;
    }
    if (previous.length) revisions.set(file.id, previous);
  }
  return { replaced, revisions };
}

// Preserve the selected revision even when another file now has its name.
type NamedFile = Pick<SessionFile, "id" | "name" | "parentId">;
export function fileReference(file: NamedFile, files: NamedFile[]) {
  const identify = files.some(
    (other) => other.parentId === file.id || (other.id !== file.id && other.name === file.name),
  );
  return "「" + file.name + (identify ? "（附件 ID " + file.id + "）" : "") + "」";
}
export function fileIndex<T extends NamedFile>(files: T[]) {
  const { replaced, revisions } = fileSeries(files);
  const versions = new Map<string, number>();
  const names = new Map<string, number>();
  for (const item of files) names.set(item.name, (names.get(item.name) ?? 0) + 1);
  for (const [id, parents] of revisions) {
    versions.set(id, parents.length + 1);
    parents.forEach((parent, i) => versions.set(parent.id, parents.length - i));
  }
  return files.map((file) => ({
    file,
    old: replaced.has(file.id),
    version: versions.get(file.id),
    duplicate: (names.get(file.name) ?? 0) > 1,
  }));
}

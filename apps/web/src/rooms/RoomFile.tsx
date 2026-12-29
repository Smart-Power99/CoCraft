import "../components/file-mark.css";
import type { SessionFileKind } from "@cocraft/protocol";
import { roomFile } from "./room-file-info.ts";
export { roomFile };

export function FileMark({ kind, title }: { kind: SessionFileKind | null; title: string }) {
  const { type, icon: Glyph } = roomFile(kind, title);
  return (
    <span className="rfMark" data-format={type} aria-hidden="true">
      <Glyph strokeWidth={1.8} />
    </span>
  );
}

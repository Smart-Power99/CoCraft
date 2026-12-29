import { fileHistory, sessionFileKind, type SessionFile } from "@cocraft/protocol";
import { workTitle } from "../lib/stream-markdown.ts";
import { api, describeError } from "../api.ts";
import { generateClientId } from "../lib/id.ts";

export type CanvasSource = (
  | { inline: true; name: string; text: string }
  | { inline: false; session: string; file: SessionFile; version?: string }
) & { draft?: string; onPublished?: () => void };

export function selectedFile(session: string, files: SessionFile[], id: string) {
  const history = fileHistory(files, id);
  const index = history.findIndex((file) => file.id === id);
  const file = history[index];
  if (!file) throw new Error("找不到这份文件，请重新打开文件列表。");
  return {
    inline: false as const,
    session,
    file,
    version:
      history.length > 1
        ? "第 " + (index + 1) + " 版" + (index === history.length - 1 ? " · 最新" : "")
        : undefined,
  };
}

// Room storage receives a standalone snapshot. No lookup of other private assets.
export function canvasSnapshot(source: CanvasSource, modified: boolean) {
  const draft = modified ? source.draft : undefined;
  if (!source.inline && draft === undefined)
    return {
      name: source.file.name,
      kind: source.file.kind,
      ref: { session: source.session, file: source.file.id },
      size: source.file.size,
    };
  const text = draft ?? (source.inline ? source.text : "");
  const original = source.inline ? source.name : source.file.name;
  const ext = original.split(".").at(-1)?.toLowerCase() ?? "txt";
  const compile =
    source.inline && /^(tsx|jsx|react)$/.test(ext)
      ? "react"
      : source.inline && /^(mermaid|mmd)$/.test(ext)
        ? "diagram"
        : undefined;
  const web = source.inline
    ? !!compile || ext === "svg" || sessionFileKind(original) === "html"
    : source.file.kind === "html";
  const extension = web ? "html" : ext;
  const fallback =
    compile === "diagram"
      ? "流程图"
      : compile === "react"
        ? "交互作品"
        : ext === "svg"
          ? "矢量图"
          : "我的作品";
  const stem = source.inline ? workTitle(ext, text) || fallback : original.replace(/\.[^.]+$/, "");
  const safe = Array.from(stem)
    .map((char) =>
      char.charCodeAt(0) < 32 || char.charCodeAt(0) === 127 || /[\\/:*?"<>|]/.test(char)
        ? " "
        : char,
    )
    .join("")
    .replace(/\s+/g, " ")
    .trim();
  const name = source.inline
    ? Array.from(safe || fallback)
        .slice(0, 72)
        .join("") +
      "." +
      extension
    : original;
  return { name, kind: web ? ("html" as const) : ("text" as const), text, compile };
}

export async function uploadRoomCopy(
  file: File,
  send: (ref: { session: string; file: string }) => Promise<void>,
  cleanupError: (message: string) => void,
) {
  const temp = await api.createSession();
  try {
    const saved = await api.uploadFile(
      temp.id,
      generateClientId(),
      file,
      file.type === "text/plain",
    );
    await send({ session: temp.id, file: saved.id });
  } finally {
    // A failed cleanup must never cause a second publication.
    await api
      .deleteSession(temp.id)
      .catch((e) => cleanupError("临时文件未能清理，" + describeError(e)));
  }
}

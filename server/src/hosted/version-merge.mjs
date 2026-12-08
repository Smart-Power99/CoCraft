import { diff3Merge } from "node-diff3";

// Line merging is a review aid. It does not interpret HTML/code or merge media bytes.
export function mergeTextVersions(versions) {
  if (versions.some(({ text, mimeType }) => (mimeType && !mimeType.startsWith("text/"))
    || /^!\[[^\]]*\]\([^)]+\)$/.test(text.trim()) || /^```(?:image|video|audio)\b/.test(text.trim()))) {
    return { supported: false, reason: "图片、音视频及二进制作品请并排选择，或重新生成。" };
  }
  const lines = versions.map(({ text }) => text.split("\n"));
  if (versions.some(({ text }) => text.length > 30_000) || lines.reduce((sum, part) => sum + part.length, 0) > 2000) {
    return { supported: false, reason: "内容过长，请先并排查看，再手动整理新候选。" };
  }
  let conflictCount = 0;
  const result = diff3Merge(...lines, { excludeFalseConflicts: true }).flatMap(block => {
    if (block.ok) return block.ok;
    conflictCount++;
    const { a, o, b } = block.conflict;
    return ["<<<<<<< 当前采用版", ...a, "||||||| 共同来源版", ...o, "=======", ...b, ">>>>>>> 此候选"];
  });
  const proposedText = result.join("\n");
  if (proposedText.length > 30_000) return { supported: false, reason: "合并结果超过作品长度限制，请手动整理新候选。" };
  return { supported: true, proposedText, conflictCount };
}

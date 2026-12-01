import { useMemo } from "react";
import type { Block } from "../api/artifacts";
import type { AutoPreviewEvent } from "../api/types";
import { StageMarkdown } from "./StageMarkdown";

export type PreviewEntry = {
  id: string;
  status: "same" | "added" | "changed" | "removed";
  from: Block | null;
  to: Block | null;
  isTyping: boolean;
};

export function buildPreviewEntries(
  headBlocks: Block[],
  preview: AutoPreviewEvent,
): PreviewEntry[] {
  const headMap = new Map(headBlocks.map((b) => [b.id, b]));
  const newSet = new Set(preview.newIds);
  const changedSet = new Set(preview.changedIds);
  const removedSet = new Set(preview.removedIds);
  const previewIdSet = new Set(preview.blocks.map((b) => b.id));

  // Interleave removed blocks back in their original head order
  const removedBefore = new Map<string, PreviewEntry[]>();
  let pendingRemoved: PreviewEntry[] = [];
  for (const hb of headBlocks) {
    if (removedSet.has(hb.id) && !previewIdSet.has(hb.id)) {
      pendingRemoved.push({
        id: hb.id,
        status: "removed",
        from: hb,
        to: null,
        isTyping: false,
      });
    } else if (previewIdSet.has(hb.id)) {
      if (pendingRemoved.length > 0) {
        removedBefore.set(hb.id, pendingRemoved);
        pendingRemoved = [];
      }
    }
  }

  const entries: PreviewEntry[] = [];
  for (const block of preview.blocks) {
    const pre = removedBefore.get(block.id);
    if (pre) entries.push(...pre);
    const orig = headMap.get(block.id) ?? null;
    let status: PreviewEntry["status"] = "same";
    if (newSet.has(block.id) || !orig) {
      status = "added";
    } else if (changedSet.has(block.id)) {
      status = "changed";
    }
    entries.push({
      id: block.id,
      status,
      from: orig,
      to: block,
      isTyping: preview.typingId === block.id,
    });
  }
  if (pendingRemoved.length > 0) {
    entries.push(...pendingRemoved);
  }
  return entries;
}

export function AutoPreviewBlocks({
  headBlocks,
  preview,
  compactGutter = false,
}: {
  headBlocks: Block[];
  preview: AutoPreviewEvent;
  compactGutter?: boolean;
}) {
  const entries = useMemo(
    () => buildPreviewEntries(headBlocks, preview),
    [headBlocks, preview],
  );

  return (
    <div
      className={`cs-blocks cs-blocks--preview${compactGutter ? " cs-blocks--ghost-preview" : ""}`}
      aria-live="off"
    >
      {entries.map((entry) => {
        if (entry.status === "removed" && entry.from) {
          return (
            <article
              key={entry.id}
              className="cs-entry cs-entry--preview-removed"
              data-stage-block={entry.id}
            >
              <div className="cs-margin">
                <span className="cs-mark-static cs-mark-static--removed" aria-label="将删除">
                  <span>删</span>
                </span>
              </div>
              <div className="cs-block-body cs-preview-removed">
                <StageMarkdown text={entry.from.text} />
              </div>
            </article>
          );
        }

        const block = entry.to;
        if (!block) return null;
        const marked = entry.status === "added" || entry.status === "changed";

        return (
          <article
            key={entry.id}
            className="cs-entry cs-entry--preview"
            data-stage-block={entry.id}
          >
            <div className="cs-margin">
              {marked && (
                <span
                  className="cs-mark-static"
                  aria-label={entry.status === "added" ? "新增" : "修改"}
                >
                  <span>{entry.status === "added" ? "新" : "改"}</span>
                </span>
              )}
            </div>
            <div className="cs-block-body">
              {block.text.trim() ? (
                <StageMarkdown
                  text={block.text}
                  change={marked ? { before: entry.from?.text ?? "" } : undefined}
                  showCursor={entry.isTyping}
                />
              ) : (
                <p className="cs-blank">
                  {entry.isTyping ? (
                    <span className="cs-typing-cursor" aria-hidden="true" />
                  ) : (
                    "空白段落"
                  )}
                </p>
              )}
            </div>
          </article>
        );
      })}
    </div>
  );
}

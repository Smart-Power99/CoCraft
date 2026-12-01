import { useId, useLayoutEffect, useRef, useState } from "react";
import type { DiffEntry, VersionSummary } from "../api/artifacts";
import { StageMarkdown } from "./StageMarkdown";
import { authorName } from "./useStageDocument";

export type NotePosition = { entry: DiffEntry; trigger: HTMLElement; baseline: VersionSummary | null };

type Props = NotePosition & {
  onClose: () => void;
  onRestore?: () => void;
  onEdit?: () => void;
  fallback: () => HTMLElement | null;
};

export function OriginalNote({ entry, trigger, baseline, onClose, onRestore, onEdit, fallback }: Props) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const skipFocusRestoreRef = useRef(false);
  const labelId = useId();
  const [confirmDelete, setConfirmDelete] = useState(false);

  useLayoutEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const block = trigger.closest<HTMLElement>("[data-stage-block]") ?? trigger;
    if (!dialog.open) dialog.showModal();

    const position = () => {
      const anchor = block.getBoundingClientRect();
      const { width, height } = dialog.getBoundingClientRect();
      const viewport = document.documentElement.clientWidth;
      const gap = 12;
      let left = anchor.right + gap;
      if (left + width > viewport - gap) left = anchor.left - width - gap;
      if (left < gap) left = Math.max(gap, Math.min(anchor.right - width, viewport - width - gap));
      const top = Math.max(gap, Math.min(anchor.top + 8, window.innerHeight - height - gap));
      dialog.style.setProperty("--cs-note-left", `${left}px`);
      dialog.style.setProperty("--cs-note-top", `${top}px`);
    };
    position();
    const observer = new ResizeObserver(position);
    observer.observe(dialog);
    window.addEventListener("resize", position);
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", position);
      if (dialog.open) dialog.close();
      if (skipFocusRestoreRef.current) return;
      window.requestAnimationFrame(() => {
        if (dialog.isConnected && dialog.open) return;
        [trigger, block, fallback()]
          .find((target) => target?.isConnected && target.getClientRects().length)
          ?.focus({ preventScroll: true });
      });
    };
  }, [fallback, trigger]);

  const label =
    entry.status === "added" ? "删掉这块" : entry.status === "removed" ? "放回来" : "恢复原来的";
  const title = baseline
    ? `原来的方案（v${baseline.n}，${authorName(baseline.author, baseline.authorKind, baseline.origin)} 写的）`
    : "原来的方案";

  return (
    <dialog
      ref={dialogRef}
      className="cs-original"
      role="dialog"
      aria-labelledby={labelId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div className="cs-original-inner">
        <header className="cs-original-top">
          <h2 id={labelId}>{title}</h2>
          <button type="button" className="cs-button cs-quiet" onClick={onClose}>
            关闭
          </button>
        </header>
        <div className="cs-original-paper">
          {entry.from ? (
            <StageMarkdown text={entry.from.text} deletionsAgainst={entry.to?.text ?? ""} />
          ) : (
            <p>原来的方案里还没有这块。</p>
          )}
        </div>
        {(onRestore || onEdit) && (
          <div className="cs-actions cs-original-actions">
            {confirmDelete ? (
              <>
                <button type="button" className="cs-button cs-danger" onClick={onRestore}>
                  确认删掉
                </button>
                <button
                  type="button"
                  className="cs-button cs-quiet"
                  onClick={() => setConfirmDelete(false)}
                >
                  取消
                </button>
              </>
            ) : (
              <>
                {onEdit && (
                  <button
                    type="button"
                    className="cs-button cs-selected"
                    onClick={() => {
                      skipFocusRestoreRef.current = true;
                      onEdit();
                    }}
                  >
                    继续编辑
                  </button>
                )}
                {onRestore && (
                  <button
                    type="button"
                    className={`cs-button${entry.status === "added" ? " cs-danger" : ""}`}
                    onClick={entry.status === "added" ? () => setConfirmDelete(true) : onRestore}
                  >
                    {label}
                  </button>
                )}
              </>
            )}
          </div>
        )}
      </div>
    </dialog>
  );
}

import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import type { Block, BlockType, DiffEntry, Presence } from "../api/artifacts";
import { CopyFallback } from "../components/CopyFallback";
import { copyToClipboard } from "../lib/clipboard";
import { formatAiTime } from "../lib/time";
import { isValidHeadingText, MAX_BLOCK_LENGTH } from "./blocks";
import { StageAvatar } from "./StageAvatar";
import { StageMarkdown } from "./StageMarkdown";
import { authorName, type useStageDocument } from "./useStageDocument";

type FindAuthor = ReturnType<typeof useStageDocument>["findAuthor"];

type EditBlock = {
  active: boolean;
  disabled: boolean;
  canMoveUp: boolean;
  canMoveDown: boolean;
  canInsert: boolean;
  begin: () => void;
  finish: () => void;
  write: (text: string) => void;
  insert: () => void;
  remove: () => void;
  move: (step: -1 | 1) => void;
};

function BlockEditor({ block, edit }: { block: Block; edit: EditBlock }) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [confirm, setConfirm] = useState(false);
  useLayoutEffect(() => {
    const el = area.current;
    if (el) {
      el.style.height = "0px";
      el.style.height = `${el.scrollHeight + 2}px`;
    }
  }, [block.text]);
  useLayoutEffect(() => {
    const el = area.current;
    if (el) {
      el.focus();
      el.setSelectionRange(el.value.length, el.value.length);
    }
  }, []);

  const invalidHeading = block.type === "heading" && !isValidHeadingText(block.text);

  return (
    <div className="cs-editor">
      <textarea
        ref={area}
        className="cs-textarea"
        aria-label={block.type === "heading" ? "编辑标题" : "编辑块内容"}
        placeholder="写在这里…"
        rows={1}
        maxLength={MAX_BLOCK_LENGTH}
        readOnly={edit.disabled}
        value={block.text}
        onChange={(event) => edit.write(event.target.value)}
        onKeyDown={(event) => {
          if (
            !event.nativeEvent.isComposing &&
            (event.key === "Escape" || (event.key === "Enter" && (event.metaKey || event.ctrlKey)))
          ) {
            event.preventDefault();
            edit.finish();
          }
        }}
      />
      {invalidHeading && (
        <p className="cs-caption" role="status">
          标题块需以「# 」「## 」或「### 」开头。
        </p>
      )}
      <div className="cs-actions cs-editor-actions">
        {confirm ? (
          <>
            <span>删除这块内容？</span>
            <button
              type="button"
              className="cs-button cs-danger"
              disabled={edit.disabled}
              onClick={edit.remove}
            >
              确认删除
            </button>
            <button type="button" className="cs-button cs-quiet" onClick={() => setConfirm(false)}>
              取消
            </button>
          </>
        ) : (
          <>
            <button type="button" className="cs-button cs-selected" onClick={edit.finish}>
              完成
            </button>
            <button
              type="button"
              className="cs-button cs-quiet"
              disabled={edit.disabled || !edit.canInsert}
              onClick={edit.insert}
            >
              在下面加一块
            </button>
            <button
              type="button"
              className="cs-button cs-danger"
              disabled={edit.disabled}
              onClick={() => setConfirm(true)}
            >
              删除这块
            </button>
            <button
              type="button"
              className="cs-button cs-quiet"
              disabled={edit.disabled || !edit.canMoveUp}
              onClick={() => edit.move(-1)}
            >
              上移
            </button>
            <button
              type="button"
              className="cs-button cs-quiet"
              disabled={edit.disabled || !edit.canMoveDown}
              onClick={() => edit.move(1)}
            >
              下移
            </button>
          </>
        )}
      </div>
    </div>
  );
}

function BlockMenu({
  block,
  findAuthor,
  edit,
}: {
  block: Block;
  findAuthor: FindAuthor;
  edit?: () => void;
}) {
  const label = useId();
  const menu = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [status, setStatus] = useState("");
  const [manualCopy, setManualCopy] = useState(false);

  useEffect(() => {
    if (!open) return;
    const outside = (event: PointerEvent) => {
      if (event.target instanceof Node && !menu.current?.contains(event.target)) setOpen(false);
    };
    document.addEventListener("pointerdown", outside);
    return () => document.removeEventListener("pointerdown", outside);
  }, [open]);

  async function showAuthor() {
    setStatus("正在查找作者…");
    setManualCopy(false);
    try {
      const result = await findAuthor(block);
      const time = result ? formatAiTime(result.at) : "";
      setStatus(
        result
          ? `${authorName(result.author, result.authorKind)} · ${result.n === null ? "草稿" : `v${result.n}`}${time ? ` · ${time}` : ""}`
          : "暂无作者记录。",
      );
    } catch {
      setStatus("暂时查不到作者，请重试。");
    }
  }

  async function copy() {
    const ok = await copyToClipboard(block.text);
    setManualCopy(!ok);
    setStatus(ok ? "已复制" : "");
  }

  return (
    <div
      ref={menu}
      className="cs-block-menu"
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          event.stopPropagation();
          setOpen(false);
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="cs-button cs-quiet cs-ellipsis"
        aria-label="块操作"
        aria-expanded={open}
        aria-controls={open ? label : undefined}
        onClick={() => {
          setOpen(!open);
          setStatus("");
          setManualCopy(false);
        }}
      >
        …
      </button>
      {open && (
        <div id={label} className="cs-popover cs-menu-body">
          {edit && (
            <button
              type="button"
              className="cs-button cs-quiet"
              onClick={() => {
                setOpen(false);
                edit();
              }}
            >
              编辑这块
            </button>
          )}
          <button
            type="button"
            className="cs-button cs-quiet"
            onClick={() => void showAuthor()}
          >
            这段是谁写的
          </button>
          <button type="button" className="cs-button cs-quiet" onClick={() => void copy()}>
            复制
          </button>
          <div className="cs-caption" aria-live="polite">
            {status}
          </div>
          {manualCopy && (
            <CopyFallback
              multiline
              value={block.text}
              hint="一键复制失败，请手动复制。"
              onClose={() => setManualCopy(false)}
            />
          )}
        </div>
      )}
    </div>
  );
}

type BlockProps = {
  entry: DiffEntry;
  showChanges: boolean;
  flashing: boolean;
  presence?: Presence[];
  edit?: EditBlock;
  findAuthor: FindAuthor;
  onOriginal: (entry: DiffEntry, trigger: HTMLElement) => void;
};

export function StageBlock({
  entry,
  showChanges,
  flashing,
  presence,
  edit,
  findAuthor,
  onOriginal,
}: BlockProps) {
  const block = entry.to;
  const changed = showChanges && entry.status !== "same";
  if (!block && !changed) return null;
  const open = (trigger: HTMLElement) => onOriginal(entry, trigger);
  const startEdit = edit && !edit.active && !edit.disabled ? edit.begin : undefined;
  const label =
    entry.status === "moved" ? "这个块移动了位置，查看原来的方案" : "查看原来的方案";

  return (
    <article
      className={`cs-entry${presence?.length ? " cs-entry-editing" : ""}${flashing && changed ? " cs-entry-flash" : ""}`}
      tabIndex={-1}
      data-stage-block={entry.id}
    >
      {!block ? (
        <button
          type="button"
          className="cs-deleted"
          aria-haspopup="dialog"
          onClick={(event) => open(event.currentTarget)}
        >
          删掉了一段 · 点开看
        </button>
      ) : (
        <>
          <div className="cs-margin">
            {changed && (
              <button
                type="button"
                className="cs-mark"
                aria-label={`${entry.status === "added" ? "新" : "改"} · ${label}`}
                title={label}
                aria-haspopup="dialog"
                onClick={(event) => open(event.currentTarget)}
              >
                <span>{entry.status === "added" ? "新" : "改"}</span>
              </button>
            )}
            {presence?.map(({ userId, name }) => (
              <span key={userId} className="cs-presence" title={`${name} 在改`}>
                <StageAvatar id={userId} name={name} />
                <span>{name} 在改</span>
              </span>
            ))}
          </div>
          <div
            className={`cs-block-body${startEdit ? " cs-editable" : ""}`}
            onClick={
              startEdit &&
              ((event) => {
                const target = event.target;
                if (
                  target instanceof Element &&
                  target.closest("button,a,input,textarea,summary,[role=button]")
                ) {
                  return;
                }
                if (window.getSelection()?.isCollapsed === false) return;
                startEdit();
              })
            }
          >
            {edit?.active ? (
              <BlockEditor block={block} edit={edit} />
            ) : block.text.trim() ? (
              <StageMarkdown
                text={block.text}
                change={changed ? { before: entry.from?.text ?? "", open } : undefined}
              />
            ) : (
              <p className="cs-blank">空白段落</p>
            )}
          </div>
          <BlockMenu block={block} findAuthor={findAuthor} edit={startEdit} />
        </>
      )}
    </article>
  );
}

type GapProps = {
  after: string | null;
  open: boolean;
  onToggle: () => void;
  onOpen: () => void;
  onClose: () => void;
  onInsert: (type: Extract<BlockType, "paragraph" | "heading">) => void;
};

export function InsertGap({ after, open, onToggle, onOpen, onClose, onInsert }: GapProps) {
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const trigger = useRef<HTMLButtonElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const clear = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  useEffect(() => {
    if (open) panel.current?.querySelector("button")?.focus({ preventScroll: true });
  }, [open]);

  return (
    <div
      className={`cs-gap${open ? " cs-gap-open" : ""}`}
      onPointerDown={(event) => {
        if (event.pointerType !== "touch" || open || event.target !== event.currentTarget) return;
        clear();
        timer.current = setTimeout(onOpen, 420);
      }}
      onPointerUp={clear}
      onPointerMove={clear}
      onPointerCancel={clear}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => {
        if (event.key === "Escape" && open) {
          onClose();
          trigger.current?.focus();
        }
      }}
    >
      <button
        ref={trigger}
        type="button"
        className="cs-button cs-quiet cs-plus"
        aria-label={after ? "在这块后插入" : "在开头插入"}
        aria-expanded={open}
        onClick={onToggle}
      >
        ＋
      </button>
      {open && (
        <div className="cs-popover cs-insert-options" ref={panel}>
          <button
            type="button"
            className="cs-button cs-quiet"
            onClick={() => onInsert("paragraph")}
          >
            加一段
          </button>
          <button type="button" className="cs-button cs-quiet" onClick={() => onInsert("heading")}>
            加标题
          </button>
        </div>
      )}
    </div>
  );
}

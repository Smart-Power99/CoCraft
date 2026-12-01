import { useState } from "react";
import type { Block, Conflict, MergeText, Resolution, Resolutions } from "../api/artifacts";
import { isValidHeadingText, MAX_BLOCK_LENGTH } from "./blocks";
import { StageMarkdown } from "./StageMarkdown";
import type { ConflictState } from "./useArtifact";
import { authorName } from "./useStageDocument";

function ConflictPaper({ name, block }: { name: string; block: Block | null }) {
  return (
    <div className="cs-conflict-paper">
      <h3>{name}</h3>
      <ConflictText block={block} />
    </div>
  );
}

function ConflictText({ block }: { block: Block | null }) {
  return block ? (
    <StageMarkdown text={block.text} />
  ) : (
    <p className="cs-caption">这一块已删掉</p>
  );
}

type ConflictBlockProps = {
  conflict: Conflict;
  mineLabel: string;
  theirsLabel: string;
  baseLabel: string;
  chooseMineLabel: string;
  chooseTheirsLabel: string;
  choice?: Resolution;
  disabled: boolean;
  onChoose: (choice: Resolution) => void;
};

function ConflictBlock({
  conflict,
  mineLabel,
  theirsLabel,
  baseLabel,
  chooseMineLabel,
  chooseTheirsLabel,
  choice,
  disabled,
  onChoose,
}: ConflictBlockProps) {
  const defaultType = conflict.mine?.type ?? conflict.theirs?.type ?? conflict.base?.type ?? "paragraph";
  const [custom, setCustom] = useState<MergeText | null>(null);

  function openCustom() {
    if (custom) return;
    const initialText = conflict.mine?.text ?? conflict.theirs?.text ?? conflict.base?.text ?? "";
    setCustom({ type: defaultType, text: initialText });
  }

  const usedCustom = !!choice && typeof choice === "object";
  const adopted =
    usedCustom && !!custom && choice.text === custom.text && choice.type === custom.type;
  const invalidHeading = custom?.type === "heading" && !isValidHeadingText(custom.text);

  return (
    <article className="cs-conflict-row" data-stage-conflict={conflict.blockId}>
      <div className="cs-conflict-pair">
        <ConflictPaper name={mineLabel} block={conflict.mine} />
        <ConflictPaper name={theirsLabel} block={conflict.theirs} />
      </div>
      <details className="cs-conflict-base">
        <summary>{baseLabel}</summary>
        <ConflictText block={conflict.base} />
      </details>
      <div className="cs-actions">
        <button
          type="button"
          className={`cs-button${choice === "mine" ? " cs-selected" : ""}`}
          aria-pressed={choice === "mine"}
          disabled={disabled}
          onClick={() => onChoose("mine")}
        >
          {chooseMineLabel}
        </button>
        <button
          type="button"
          className={`cs-button${choice === "theirs" ? " cs-selected" : ""}`}
          aria-pressed={choice === "theirs"}
          disabled={disabled}
          onClick={() => onChoose("theirs")}
        >
          {chooseTheirsLabel}
        </button>
        <button
          type="button"
          className={`cs-button${usedCustom ? " cs-selected" : ""}`}
          aria-expanded={!!custom}
          disabled={disabled}
          onClick={openCustom}
        >
          手动合并
        </button>
      </div>
      {custom && (
        <div className="cs-merge-suggestion">
          <label>
            手动合并内容
            <textarea
              className="cs-textarea"
              rows={4}
              maxLength={MAX_BLOCK_LENGTH}
              disabled={disabled}
              value={custom.text}
              onChange={(event) => setCustom({ ...custom, text: event.target.value })}
            />
          </label>
          <div className="cs-actions">
            <button
              type="button"
              className="cs-button cs-selected"
              disabled={disabled || !!invalidHeading || adopted}
              onClick={() => onChoose(custom)}
            >
              {adopted ? "已采用" : "用这个"}
            </button>
            {invalidHeading && (
              <span className="cs-caption">标题需以「# 」「## 」或「### 」开头。</span>
            )}
          </div>
        </div>
      )}
    </article>
  );
}

type Props = {
  conflict: ConflictState;
  disabled: boolean;
  working: boolean;
  error: string | null;
  onSubmit: (resolutions: Resolutions) => void;
  onReturn: () => void;
};

export function ConflictPanel({ conflict, disabled, working, error, onSubmit, onReturn }: Props) {
  const [choices, setChoices] = useState<Resolutions>({});
  const unresolved = conflict.blocks.filter(({ blockId }) => !choices[blockId]).length;
  const isUndo = conflict.action === "undo";
  const theirs = `${authorName(conflict.head.author, conflict.head.authorKind, conflict.head.origin)} 的（v${conflict.head.n}）`;
  const heading = isUndo ? `撤回 v${conflict.versionN} 时有冲突` : "别人刚改过这里";
  const mineLabel = isUndo ? `撤回 v${conflict.versionN} 后` : "我的";
  const baseLabel = isUndo ? `v${conflict.versionN} 的内容` : "原来的";
  const chooseMineLabel = isUndo ? "用撤回后的" : "用我的";
  const chooseTheirsLabel = isUndo ? "保留当前主线" : "用他的";
  const submitLabel = working
    ? "处理中…"
    : isUndo
      ? "确认撤回"
      : conflict.action === "rebase"
        ? "合并主线"
        : "推上去";
  const returnLabel = isUndo ? "取消撤回" : "回到我的草稿";

  return (
    <>
      <div className="cs-stage-scroll">
        <section className="cs-sheet cs-conflict" aria-label="处理改动冲突">
          <h1>
            <span className="cs-swipe">{heading}</span>
          </h1>
          {isUndo && (
            <p className="cs-caption">
              撤回 v{conflict.versionN} 和当前主线 v{conflict.head.n} 改到了同一块，请逐块选择保留哪一份。
            </p>
          )}
          <p className="cs-conflict-progress" aria-live="polite">
            {unresolved ? `还有 ${unresolved} 处要处理` : "改动都已处理"}
          </p>
          {conflict.blocks.map((block) => (
            <ConflictBlock
              key={block.blockId}
              conflict={block}
              mineLabel={mineLabel}
              theirsLabel={theirs}
              baseLabel={baseLabel}
              chooseMineLabel={chooseMineLabel}
              chooseTheirsLabel={chooseTheirsLabel}
              choice={choices[block.blockId]}
              disabled={disabled}
              onChoose={(choice) =>
                setChoices((current) => ({ ...current, [block.blockId]: choice }))
              }
            />
          ))}
        </section>
      </div>
      <div className="cs-push-wrap">
        <div className="cs-push">
          {error && (
            <p role="alert" className="cs-error">
              {error}
            </p>
          )}
          <div className="cs-actions">
            <button
              type="button"
              className="cs-button cs-primary"
              disabled={disabled || unresolved > 0}
              onClick={() => onSubmit(choices)}
            >
              {submitLabel}
            </button>
            <button type="button" className="cs-button" disabled={working} onClick={onReturn}>
              {returnLabel}
            </button>
          </div>
        </div>
      </div>
    </>
  );
}

import type { FeedbackVote, ReplyBranches } from "../api/types";

export type ModelReplyAction =
  | { type: "select"; id: string }
  | { type: "regenerate" }
  | { type: "feedback"; vote: FeedbackVote | null };

export function ReplyBranchPicker({ branches, disabled, select, name = "回复" }: {
  branches: ReplyBranches;
  disabled: boolean;
  select: (id: string) => void;
  name?: string;
}) {
  const { previousId, nextId, index, count } = branches;
  return (
    <div className="model-branch-picker" role="group" aria-label={`${name}版本`}>
      <button type="button" className="btn model-reply-icon" aria-label={`上一个${name}版本`} title={`上一个${name}版本`}
        disabled={disabled || !previousId} onClick={() => { if (previousId) select(previousId); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m15 6-6 6 6 6" /></svg>
      </button>
      <span aria-live="polite" aria-label={`第 ${index} 个版本，共 ${count} 个`}>{index} / {count}</span>
      <button type="button" className="btn model-reply-icon" aria-label={`下一个${name}版本`} title={`下一个${name}版本`}
        disabled={disabled || !nextId} onClick={() => { if (nextId) select(nextId); }}>
        <svg viewBox="0 0 24 24" aria-hidden="true"><path d="m9 6 6 6-6 6" /></svg>
      </button>
    </div>
  );
}

export function ModelReplyControls({ vote, canVote, disabled, run }: {
  vote?: FeedbackVote;
  canVote: boolean;
  disabled: boolean;
  run: (action: ModelReplyAction) => void;
}) {
  return (
    <div className="model-reply-controls" role="group" aria-label="回复操作">
      <button type="button" className="btn model-reply-icon" aria-label="重新生成" title="重新生成"
        disabled={disabled} onClick={() => run({ type: "regenerate" })}>
        <svg viewBox="0 0 24 24" aria-hidden="true">
          <path d="M20 11a8 8 0 0 0-14-5L3 9m0-5v5h5m-4 4a8 8 0 0 0 14 5l3-3m0 5v-5h-5" />
        </svg>
      </button>
      {canVote && (["up", "down"] as const).map(value => {
        const label = value === "up" ? "有帮助" : "没帮助";
        return (
          <button key={value} type="button" className="btn model-reply-icon" aria-label={label} title={label}
            aria-pressed={vote === value} disabled={disabled}
            onClick={() => run({ type: "feedback", vote: vote === value ? null : value })}>
            <svg className={value === "down" ? "model-reply-icon--down" : undefined} viewBox="0 0 24 24" aria-hidden="true">
              <path d="M7 10 11 4a2 2 0 0 1 2 2v4h5a2 2 0 0 1 2 2l-1.2 6a2 2 0 0 1-2 1.6H7m0-9V20H4V10z" />
            </svg>
          </button>
        );
      })}
    </div>
  );
}

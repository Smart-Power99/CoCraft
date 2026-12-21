import type { Checkpoint } from "@cocraft/protocol";
import {
  ChevronRight,
  ListChecks,
  Circle,
  CircleCheck,
  CircleDot,
  CircleAlert,
  ArrowRight,
} from "lucide-react";
import type { AssistantTurn } from "../conversation.ts";

export function latestTasks(turn: AssistantTurn): Checkpoint | undefined {
  for (let i = turn.steps.length - 1; i >= 0; i--) {
    const block = turn.steps[i]!.blocks.findLast(
      (b) => b.kind === "tool" && b.tool.name === "update_tasks" && b.tool.done && !b.tool.isError,
    );
    if (block?.kind === "tool" && block.tool.result) {
      try {
        return JSON.parse(block.tool.result) as Checkpoint;
      } catch {
        return undefined;
      }
    }
  }
}
const states = {
  pending: [Circle, "待处理", "text-faint"],
  active: [CircleDot, "进行中", "text-accent"],
  blocked: [CircleAlert, "受阻", "text-danger"],
  done: [CircleCheck, "已完成", "text-emerald-600 dark:text-emerald-400"],
} as const;

export function TaskList({
  snapshot,
  live,
  onContinue,
}: {
  snapshot: Checkpoint;
  live: boolean;
  onContinue?: () => void;
}) {
  const done = snapshot.tasks.filter((t) => t.status === "done").length;
  const complete = done === snapshot.tasks.length;
  const blocked = snapshot.tasks.find((t) => t.status === "blocked");
  const current = blocked ?? snapshot.tasks.find((t) => t.status === "active");
  const failed = snapshot.review?.some((r) => !r.passed);
  const checks =
    snapshot.criteria?.length || snapshot.review?.length ? (
      <details
        open={snapshot.review?.some((r) => !r.passed)}
        className="mt-2 border-t border-line pt-2 text-xs text-muted wrap-anywhere"
      >
        <summary className="group/check flex cursor-pointer list-none items-center gap-1 [&::-webkit-details-marker]:hidden">
          <ChevronRight size={13} className="group-open/check:rotate-90" />
          {snapshot.review
            ? "文件验收 · " +
              snapshot.review.filter((r) => r.passed).length +
              "/" +
              snapshot.review.length +
              " 通过"
            : "验收标准 · " + snapshot.criteria?.length + " 个文件"}
        </summary>
        {(snapshot.review ?? snapshot.criteria)?.map((item) => {
          const rule = snapshot.criteria?.find((c) => c.filename === item.filename);
          return (
            <div key={item.filename} className="mt-2 leading-5">
              <span className="font-medium text-fg">{item.filename}</span>
              {rule?.reviewFocus && <p>独立复核 · {rule.reviewFocus}</p>}
              {rule?.contains && <p>必须包含「{rule.contains.join("、")}」</p>}
              {rule?.excludes && <p>不得包含「{rule.excludes.join("、")}」</p>}
              {"detail" in item && (
                <p className={item.passed ? "" : "text-danger"}>{item.detail}</p>
              )}
            </div>
          );
        })}
      </details>
    ) : null;
  return (
    <section aria-label="任务清单" className="min-w-0 w-full text-[13px] text-muted">
      <details className="group/plan">
        <summary className="flex cursor-pointer list-none items-center gap-2 rounded-lg py-1 hover:text-fg [&::-webkit-details-marker]:hidden">
          <ListChecks size={16} className="shrink-0" />
          <span className="shrink-0 font-medium">执行计划</span>
          <span className="shrink-0 tabular-nums">
            {done}/{snapshot.tasks.length}
          </span>
          <ChevronRight
            size={14}
            className="shrink-0 transition-transform group-open/plan:rotate-90"
          />
          {current && (
            <span className={"truncate group-open/plan:hidden " + (blocked ? "text-danger" : "")}>
              {blocked ? "受阻 · " : live ? "" : "待继续 · "}
              {current.title}
            </span>
          )}
        </summary>
        <div className="ml-2 mt-1 border-l border-line pl-4">
          <p className="mb-2 leading-5 wrap-anywhere">{snapshot.goal}</p>
          <ol className="space-y-2">
            {snapshot.tasks.map(({ title, status, note }) => {
              const [Icon, label, color] = states[status];
              return (
                <li key={title} className="flex items-start gap-2 text-fg">
                  <Icon aria-hidden className={"mt-0.5 size-3.5 shrink-0 " + color} />
                  <div className="min-w-0 flex-1 wrap-anywhere">
                    <span className={status === "done" ? "text-muted" : ""}>{title}</span>
                    {note && !(snapshot.review?.length && note.startsWith("验收未通过：")) && (
                      <p className="mt-0.5 text-xs leading-5 text-muted">{note}</p>
                    )}
                  </div>
                  <span
                    className={
                      status === "pending" || status === "done"
                        ? "sr-only"
                        : "shrink-0 text-xs leading-5 " + color
                    }
                  >
                    {status === "active" && !live ? "待继续" : label}
                  </span>
                </li>
              );
            })}
          </ol>
          {!failed && checks}
        </div>
      </details>
      {failed && checks}
      {!complete && onContinue && (
        <button
          type="button"
          onClick={onContinue}
          className="primary-action mt-3 inline-flex cursor-pointer items-center gap-1.5"
        >
          继续未完成的任务
          <ArrowRight size={15} />
        </button>
      )}
    </section>
  );
}

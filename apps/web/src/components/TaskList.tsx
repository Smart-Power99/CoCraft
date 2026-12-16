import type { Checkpoint } from "@cocraft/protocol";
import { Circle, CircleCheck, CircleDot, CircleAlert, ArrowRight } from "lucide-react";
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
  const complete = snapshot.tasks.every((t) => t.status === "done");
  return (
    <section
      aria-label="任务清单"
      className="max-w-xl rounded-2xl border border-line bg-panel px-4 py-3 text-sm"
    >
      <details open={!complete}>
        <summary className="cursor-pointer font-medium wrap-anywhere">{snapshot.goal}</summary>
        <ol className="mt-3 space-y-2.5">
          {snapshot.tasks.map(({ title, status, note }) => {
            const [Icon, label, color] = states[status];
            return (
              <li key={title} className="flex items-start gap-2">
                <Icon aria-hidden className={"mt-0.5 size-4 shrink-0 " + color} />
                <div className="min-w-0 flex-1 wrap-anywhere">
                  <span className={status === "done" ? "text-muted" : ""}>{title}</span>
                  {note && <p className="mt-0.5 text-xs leading-5 text-muted">{note}</p>}
                </div>
                <span className="shrink-0 text-xs leading-5 text-muted">
                  {status === "active" && !live ? "待继续" : label}
                </span>
              </li>
            );
          })}
        </ol>
      </details>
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

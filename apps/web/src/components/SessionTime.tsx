import type { Session } from "@cocraft/protocol";
import { sessionTime } from "../lib/session-list.ts";

export function SessionTime({ session }: { session: Session }) {
  return session.running ? (
    <span className="session-running" title="打开对话可继续补充">
      <span
        aria-hidden="true"
        className="size-1.5 rounded-full bg-current motion-safe:animate-pulse"
      />
      运行中
    </span>
  ) : (
    <time dateTime={session.updatedAt} className="shrink-0 text-xs tabular-nums text-muted">
      {sessionTime(session.updatedAt)}
    </time>
  );
}

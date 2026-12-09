import { useEffect, useState } from "react";
import { ThinkingOrb } from "thinking-orbs";
import { replyLabels, type ReplyState } from "../state/chat-projection";

export function PersonalRunStatus({ createdAt, thinking, state }: { createdAt: string; thinking: boolean; state: ReplyState }) {
  const [elapsed, setElapsed] = useState(0);

  useEffect(() => {
    const start = new Date(createdAt).getTime();
    const update = () => setElapsed(Math.max(0, Math.floor((Date.now() - start) / 1000)));
    update();
    const timer = window.setInterval(update, 1000);
    return () => window.clearInterval(timer);
  }, [createdAt]);

  return (
    <p className="personal-run" role="status">
      <span className="personal-run__orb" aria-hidden="true">
        <ThinkingOrb state={thinking ? "working" : "connecting"} size={20} theme="auto" />
      </span>
      <span>{state === "generating" ? thinking ? "正在思考" : "正在生成，等待模型响应" : replyLabels[state]}</span>
      <span className="personal-run__elapsed" aria-live="off">{elapsed} 秒</span>
    </p>
  );
}

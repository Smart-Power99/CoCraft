import { useCallback, useEffect, useRef, useState } from "react";
import { api } from "../api/client";

const NONE: ReadonlySet<string> = new Set();

/**
 * 房间里哪些消息已经被确认为结论。
 *
 * 时间线的快照只带聊天消息，确认记录要从「聊天笔记」接口读。笔记、确认、采用
 * 都会让房间的修订号变化，所以这里跟着修订号重读；连着来的一次事件合并成一次请求。
 * 第一次读到的只当作已有记录；之后新出现的那一条记在 `fresh` 里，用来播放盖章的动效。
 *
 * 自己刚盖的章不等重读：接口成功后调用 `markConfirmed`，章当场落下并播放动效，
 * 之后读回来的记录不会让它再播一遍。
 *
 * 读取失败不悄悄吞掉：`onError` 会收到原因，由调用方照常提示。
 * `roomId` 为 null 时不读（个人对话没有聊天笔记）。
 */
export function useConfirmations(
  roomId: string | null,
  revision: number,
  onError: (error: unknown) => void,
): { confirmed: ReadonlySet<string>; fresh: ReadonlySet<string>; markConfirmed: (id: string) => void } {
  const [confirmed, setConfirmed] = useState<ReadonlySet<string>>(NONE);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(NONE);
  // 上一次读到的记录；null 表示这个房间还没读到过。
  const seen = useRef<ReadonlySet<string> | null>(null);

  useEffect(() => {
    if (!roomId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.getNotes(roomId, controller.signal).then((notes) => {
        if (controller.signal.aborted) return;
        const next: ReadonlySet<string> = new Set(notes.confirmed.map((item) => item.id));
        const previous = seen.current;
        seen.current = next;
        setConfirmed(next);
        if (previous) {
          const added = [...next].filter((id) => !previous.has(id));
          if (added.length) setFresh((current) => new Set([...current, ...added]));
        }
        // 之前没读到的记录（比如断线期间别人盖的章）不算「刚落下」，但之后新出现的算。
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        onError(error);
      });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [roomId, revision, onError]);

  const markConfirmed = useCallback((id: string) => {
    seen.current = new Set([...(seen.current ?? []), id]);
    setConfirmed((current) => new Set([...current, id]));
    setFresh((current) => new Set([...current, id]));
  }, []);

  return { confirmed, fresh, markConfirmed };
}

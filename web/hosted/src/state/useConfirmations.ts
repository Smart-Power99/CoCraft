import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";

export type ConfirmationMeta = {
  id: string;
  confirmedBy?: string;
  confirmedAt?: string;
};

const EMPTY_MAP: ReadonlyMap<string, ConfirmationMeta> = new Map();
const EMPTY_SET: ReadonlySet<string> = new Set();
const PEEL_DURATION_MS = 260;

function prefersReducedMotion(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
}

/**
 * 房间里哪些消息已经被确认为结论（含确认人与时间）。
 *
 * 时间线的快照只带聊天消息，确认记录要从「聊天笔记」接口读。笔记、确认、取消确认、
 * 采用、取消采用都会让房间的修订号变化，所以这里跟着修订号重读；连着来的事件合并成一次请求。
 * 第一次读到的只当作已有记录；之后新出现的那一条记在 `fresh` 里，用来播放盖章动效；
 * 消失的那一条记在 `peeling` 里短暂停留，用来播放揭章动效（reduced-motion 下直接消失）。
 *
 * 自己刚盖的章 / 刚取消的章不等重读：立即更新本地状态并播放动效；取消失败时可回滚恢复。
 * 读取失败不悄悄吞掉：`onError` 会收到原因，由调用方照常提示。
 * `roomId` 为 null 时不读（个人对话没有聊天笔记）。
 */
export function useConfirmations(
  roomId: string | null,
  revision: number,
  onError: (error: unknown) => void,
): {
  confirmed: ReadonlySet<string>;
  confirmations: ReadonlyMap<string, ConfirmationMeta>;
  fresh: ReadonlySet<string>;
  peeling: ReadonlyMap<string, ConfirmationMeta>;
  markConfirmed: (id: string, meta?: { confirmedBy?: string; confirmedAt?: string }) => void;
  markUnconfirmed: (id: string) => ConfirmationMeta | undefined;
  restoreConfirmed: (meta: ConfirmationMeta) => void;
} {
  const [confirmations, setConfirmations] = useState<ReadonlyMap<string, ConfirmationMeta>>(EMPTY_MAP);
  const [fresh, setFresh] = useState<ReadonlySet<string>>(EMPTY_SET);
  const [peeling, setPeeling] = useState<ReadonlyMap<string, ConfirmationMeta>>(EMPTY_MAP);

  // 上一次读到的记录；null 表示这个房间还没读到过。
  const seen = useRef<ReadonlyMap<string, ConfirmationMeta> | null>(null);
  const peelTimers = useRef<Map<string, number>>(new Map());

  const cancelPeel = useCallback((id: string) => {
    const timer = peelTimers.current.get(id);
    if (timer !== undefined) {
      window.clearTimeout(timer);
      peelTimers.current.delete(id);
    }
    setPeeling((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
  }, []);

  const startPeel = useCallback((items: ConfirmationMeta[]) => {
    if (items.length === 0 || prefersReducedMotion()) return;
    setPeeling((current) => {
      const next = new Map(current);
      for (const item of items) next.set(item.id, item);
      return next;
    });
    for (const item of items) {
      const existingTimer = peelTimers.current.get(item.id);
      if (existingTimer !== undefined) window.clearTimeout(existingTimer);
      const timer = window.setTimeout(() => {
        peelTimers.current.delete(item.id);
        setPeeling((current) => {
          if (!current.has(item.id)) return current;
          const next = new Map(current);
          next.delete(item.id);
          return next;
        });
      }, PEEL_DURATION_MS);
      peelTimers.current.set(item.id, timer);
    }
  }, []);

  // 切换房间时重置状态与计时器。
  useEffect(() => {
    seen.current = null;
    for (const timer of peelTimers.current.values()) window.clearTimeout(timer);
    peelTimers.current.clear();
    setConfirmations(EMPTY_MAP);
    setFresh(EMPTY_SET);
    setPeeling(EMPTY_MAP);
  }, [roomId]);

  useEffect(() => () => {
    for (const timer of peelTimers.current.values()) window.clearTimeout(timer);
    peelTimers.current.clear();
  }, []);

  useEffect(() => {
    if (!roomId) return;
    const controller = new AbortController();
    const timer = window.setTimeout(() => {
      api.getNotes(roomId, controller.signal).then((notes) => {
        if (controller.signal.aborted) return;
        const next = new Map<string, ConfirmationMeta>();
        for (const item of notes.confirmed) {
          next.set(item.id, {
            id: item.id,
            confirmedBy: item.confirmedBy,
            confirmedAt: item.confirmedAt,
          });
        }
        const previous = seen.current;
        seen.current = next;
        setConfirmations(next);

        if (previous) {
          const added: string[] = [];
          for (const id of next.keys()) {
            if (!previous.has(id)) added.push(id);
          }
          const removed: ConfirmationMeta[] = [];
          for (const [id, meta] of previous.entries()) {
            if (!next.has(id)) removed.push(meta);
          }
          if (added.length > 0) {
            for (const id of added) cancelPeel(id);
            setFresh((current) => new Set([...current, ...added]));
          }
          if (removed.length > 0) {
            setFresh((current) => {
              let changed = false;
              const nextFresh = new Set(current);
              for (const item of removed) {
                if (nextFresh.delete(item.id)) changed = true;
              }
              return changed ? nextFresh : current;
            });
            startPeel(removed);
          }
        }
      }).catch((error: unknown) => {
        if (controller.signal.aborted) return;
        onError(error);
      });
    }, 300);
    return () => {
      window.clearTimeout(timer);
      controller.abort();
    };
  }, [roomId, revision, onError, cancelPeel, startPeel]);

  const markConfirmed = useCallback((id: string, meta?: { confirmedBy?: string; confirmedAt?: string }) => {
    cancelPeel(id);
    const entry: ConfirmationMeta = {
      id,
      confirmedBy: meta?.confirmedBy,
      confirmedAt: meta?.confirmedAt,
    };
    const nextSeen = new Map(seen.current ?? []);
    nextSeen.set(id, entry);
    seen.current = nextSeen;
    setConfirmations((current) => {
      const next = new Map(current);
      next.set(id, entry);
      return next;
    });
    setFresh((current) => new Set([...current, id]));
  }, [cancelPeel]);

  const markUnconfirmed = useCallback((id: string): ConfirmationMeta | undefined => {
    const prevMeta = seen.current?.get(id);
    if (seen.current?.has(id)) {
      const nextSeen = new Map(seen.current);
      nextSeen.delete(id);
      seen.current = nextSeen;
    }
    setConfirmations((current) => {
      if (!current.has(id)) return current;
      const next = new Map(current);
      next.delete(id);
      return next;
    });
    setFresh((current) => {
      if (!current.has(id)) return current;
      const next = new Set(current);
      next.delete(id);
      return next;
    });
    if (prevMeta) {
      startPeel([prevMeta]);
    }
    return prevMeta;
  }, [startPeel]);

  const restoreConfirmed = useCallback((meta: ConfirmationMeta) => {
    cancelPeel(meta.id);
    const nextSeen = new Map(seen.current ?? []);
    nextSeen.set(meta.id, meta);
    seen.current = nextSeen;
    setConfirmations((current) => {
      const next = new Map(current);
      next.set(meta.id, meta);
      return next;
    });
  }, [cancelPeel]);

  const confirmed = useMemo<ReadonlySet<string>>(() => new Set(confirmations.keys()), [confirmations]);

  return { confirmed, confirmations, fresh, peeling, markConfirmed, markUnconfirmed, restoreConfirmed };
}

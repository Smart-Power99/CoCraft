import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import {
  isApiError,
  type ApiError,
  type ChatBranch,
  type FeedbackVote,
  type LiveWorkEdit,
  type PendingAttachment,
  type Member,
  type Message,
  type PendingMessage,
  type ReasoningEffort,
  type Role,
  type RoomDetail,
} from "../api/types";
import { generateClientId } from "../lib/id";
import { navigate } from "../lib/router";
import { useApp } from "./AppContext";

export type ConnectionStatus = "connected" | "reconnecting" | "reconnected";

export type RevokedState = {
  reason: "removed" | "left" | "not_found";
  roomName?: string;
};

export type SendResult =
  | { ok: true }
  | { ok: false; networkError: true }
  | {
      ok: false;
      networkError: false;
      restoreDraft: { text: string; askAi: boolean; skill: string | null; attachments: PendingAttachment[] };
      error: ApiError;
    };

const BACKOFF_MS = [1000, 2000, 4000, 8000];

function revokeAttachmentPreviews(attachments: PendingAttachment[] | undefined) {
  if (!attachments) return;
  for (const item of attachments) {
    if (item.previewUrl && item.previewUrl.startsWith("blob:")) {
      URL.revokeObjectURL(item.previewUrl);
    }
  }
}

function normalizeMessage(m: Message): Message {
  return {
    ...m,
    attachments: Array.isArray(m.attachments) ? m.attachments : [],
    reasoning: typeof m.reasoning === "string" ? m.reasoning : "",
    reasoningMs: typeof m.reasoningMs === "number" ? m.reasoningMs : null,
  };
}

function upsertMessage(list: Message[], rawIncoming: Message, modelChat = false): Message[] {
  const incoming = normalizeMessage(rawIncoming);
  const idx = list.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const existing = list[idx]!;
    if (incoming.rev < existing.rev || (incoming.rev === existing.rev &&
      incoming.status === "streaming" && existing.status === "streaming" &&
      existing.text.length > incoming.text.length && existing.reasoning.length > incoming.reasoning.length)) {
      return list;
    }
    let merged = incoming;
    if (incoming.rev === existing.rev && existing.status === "streaming" && incoming.status === "streaming") {
      merged = {
        ...incoming,
        text: existing.text.length > incoming.text.length ? existing.text : incoming.text,
        reasoning: existing.reasoning.length > incoming.reasoning.length ? existing.reasoning : incoming.reasoning,
        reasoningMs: incoming.reasoningMs ?? existing.reasoningMs,
      };
    }
    const next = list.slice();
    next[idx] = existing.branches && !merged.branches ? { ...merged, branches: existing.branches } : merged;
    return next.sort((a, b) => a.seq - b.seq);
  }
  if (modelChat && incoming.replyTo !== (list.at(-1)?.id ?? null)) return list;
  const next = [...list, incoming];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

function mergeOlderMessages(existing: Message[], older: Message[]): Message[] {
  if (older.length === 0) return existing;
  const map = new Map<string, Message>();
  for (const m of older) map.set(m.id, m);
  for (const m of existing) {
    const prev = map.get(m.id);
    if (!prev || m.rev >= prev.rev) {
      map.set(m.id, m);
    }
  }
  return Array.from(map.values()).sort((a, b) => a.seq - b.seq);
}

export function useRoom(roomId: string) {
  const {
    me,
    announce,
    handleUnauthenticated,
    refreshMe,
    refreshRooms,
    scheduleRefreshRooms,
    markRoomUnreadLocal,
    reportGlobalQuotaExhausted,
  } = useApp();

  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [room, setRoom] = useState<RoomDetail | null>(null);
  const [role, setRole] = useState<Role | null>(null);
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [contentRevision, setContentRevision] = useState(0);
  const [liveEdits, setLiveEdits] = useState<LiveWorkEdit[]>([]);
  const [pendingMessages, setPendingMessages] = useState<PendingMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [revoked, setRevoked] = useState<RevokedState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("connected");
  const [stoppingIds, setStoppingIds] = useState<ReadonlySet<string>>(() => new Set());
  const [branchRevision, setBranchRevision] = useState<number>();

  const esRef = useRef<EventSource | null>(null);
  const lastRevRef = useRef(0);
  const modelBranchRef = useRef<number | undefined>(undefined);
  const roomIdRef = useRef(roomId);
  const pendingAttachmentsRef = useRef<Map<string, PendingAttachment[]>>(new Map());
  const roomRef = useRef<RoomDetail | null>(null);
  const meRef = useRef(me);
  const connectionStatusRef = useRef<ConnectionStatus>("connected");
  const disconnectTimerRef = useRef<number | null>(null);
  const reconnectedTimerRef = useRef<number | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const backoffIndexRef = useRef(0);
  const leavingSelfRef = useRef(false);
  const revokedRef = useRef(false);
  const mountedRef = useRef(true);
  const loadGenRef = useRef(0);
  const lastReportedReadSeqRef = useRef(0);
  const readDebounceTimerRef = useRef<number | null>(null);

  roomRef.current = room;
  meRef.current = me;

  const setConnStatus = useCallback((next: ConnectionStatus) => {
    connectionStatusRef.current = next;
    setConnectionStatus(next);
  }, []);

  const clearTimers = useCallback(() => {
    if (disconnectTimerRef.current !== null) {
      window.clearTimeout(disconnectTimerRef.current);
      disconnectTimerRef.current = null;
    }
    if (reconnectedTimerRef.current !== null) {
      window.clearTimeout(reconnectedTimerRef.current);
      reconnectedTimerRef.current = null;
    }
    if (reconnectTimerRef.current !== null) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
  }, []);

  roomIdRef.current = roomId;

  const releasePendingPreviews = useCallback((clientId: string, revoke: boolean) => {
    const list = pendingAttachmentsRef.current.get(clientId);
    if (!list) return;
    pendingAttachmentsRef.current.delete(clientId);
    if (revoke) revokeAttachmentPreviews(list);
  }, []);

  useEffect(() => () => {
    for (const list of pendingAttachmentsRef.current.values()) revokeAttachmentPreviews(list);
    pendingAttachmentsRef.current.clear();
  }, []);

  const closeStream = useCallback(() => {
    if (esRef.current) {
      esRef.current.close();
      esRef.current = null;
    }
  }, []);

  const enterRevoked = useCallback(
    (reason: RevokedState["reason"], roomName?: string) => {
      if (revokedRef.current) return;
      revokedRef.current = true;
      closeStream();
      clearTimers();
      setRevoked({ reason, roomName: roomName ?? roomRef.current?.name });
      setMessages([]);
      setPendingMessages([]);
      setConnStatus("connected");
      void refreshRooms();
    },
    [clearTimers, closeStream, refreshRooms, setConnStatus],
  );

  const applyBranch = useCallback((branch: ChatBranch) => {
    if (modelBranchRef.current === undefined || branch.branchRevision <= modelBranchRef.current) return;
    modelBranchRef.current = branch.branchRevision;
    lastRevRef.current = Math.max(lastRevRef.current, branch.rev);
    setMessages(previous => {
      const parent = branch.messages[0]?.replyTo;
      const index = parent ? previous.findIndex(item => item.id === parent) : -1;
      return [...previous.slice(0, index + 1), ...branch.messages];
    });
    setHasMore(branch.hasMore);
    setBranchRevision(branch.branchRevision);
  }, []);

  const syncRoomMeta = useCallback(async () => {
    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || revokedRef.current) return;
      setRoom(snap.room);
      setRole(snap.role);
      setMembers(snap.members);
      lastRevRef.current = Math.max(lastRevRef.current, snap.rev);
      setContentRevision(current => Math.max(current, snap.rev));
      setMessages((prev) => {
        let merged = prev;
        for (const m of snap.messages) {
          const existing = merged.find((item) => item.id === m.id);
          if (
            existing &&
            existing.status === "streaming" &&
            m.status === "streaming" &&
            existing.text.length > m.text.length
          ) {
            continue;
          }
          merged = upsertMessage(merged, m, snap.branchRevision !== undefined);
        }
        return merged;
      });
    } catch (err) {
      if (!mountedRef.current) return;
      if (isApiError(err)) {
        if (err.status === 401) {
          handleUnauthenticated(true);
        } else if (err.status === 403 || err.status === 404) {
          enterRevoked("not_found");
        }
      }
    }
  }, [enterRevoked, handleUnauthenticated, roomId]);

  const connectStreamRef = useRef<() => void>(() => {});
  const loadRoomRef = useRef<() => Promise<void>>(async () => {});

  const scheduleReconnect = useCallback(() => {
    if (revokedRef.current || !mountedRef.current) return;
    if (reconnectTimerRef.current !== null) return;
    const delay = BACKOFF_MS[Math.min(backoffIndexRef.current, BACKOFF_MS.length - 1)] ?? 8000;
    backoffIndexRef.current = Math.min(backoffIndexRef.current + 1, BACKOFF_MS.length - 1);
    reconnectTimerRef.current = window.setTimeout(() => {
      reconnectTimerRef.current = null;
      if (!mountedRef.current || revokedRef.current) return;
      connectStreamRef.current();
    }, delay);
  }, []);

  const probeAfterClosed = useCallback(async () => {
    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || revokedRef.current) return;
      setRoom(snap.room);
      setRole(snap.role);
      setMembers(snap.members);
      lastRevRef.current = Math.max(lastRevRef.current, snap.rev);
      setContentRevision(current => Math.max(current, snap.rev));
      if (snap.branchRevision !== undefined && snap.branchRevision > (modelBranchRef.current ?? -1)) {
        applyBranch({ ...snap, branchRevision: snap.branchRevision, anchorId: null });
      } else setMessages((prev) => {
        let merged = prev;
        for (const m of snap.messages) {
          merged = upsertMessage(merged, m, snap.branchRevision !== undefined);
        }
        return merged;
      });
      scheduleReconnect();
    } catch (err) {
      if (!mountedRef.current || revokedRef.current) return;
      if (isApiError(err)) {
        if (err.status === 401) {
          handleUnauthenticated(true);
          return;
        }
        if (err.status === 403 || err.status === 404) {
          enterRevoked("not_found");
          return;
        }
      }
      scheduleReconnect();
    }
  }, [applyBranch, enterRevoked, handleUnauthenticated, roomId, scheduleReconnect]);

  const connectStream = useCallback(() => {
    if (revokedRef.current || !mountedRef.current) return;
    closeStream();

    const url = `/api/rooms/${encodeURIComponent(roomId)}/events?after=${lastRevRef.current}${roomRef.current?.privateChat ? "" : "&workEdits=1"}`;
    const es = new EventSource(url);
    esRef.current = es;

    es.onopen = () => {
      if (esRef.current !== es || !mountedRef.current) return;
      backoffIndexRef.current = 0;
      if (disconnectTimerRef.current !== null) {
        window.clearTimeout(disconnectTimerRef.current);
        disconnectTimerRef.current = null;
      }
      if (connectionStatusRef.current === "reconnecting") {
        setConnStatus("reconnected");
        announce("已重新连接");
        if (reconnectedTimerRef.current !== null) {
          window.clearTimeout(reconnectedTimerRef.current);
        }
        reconnectedTimerRef.current = window.setTimeout(() => {
          reconnectedTimerRef.current = null;
          if (mountedRef.current && connectionStatusRef.current === "reconnected") {
            setConnStatus("connected");
          }
        }, 1500);
      }
    };

    es.addEventListener("message", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let msg: Message;
      try {
        msg = JSON.parse(msgEvent.data) as Message;
      } catch {
        return;
      }

      const eventRev = Number(msgEvent.lastEventId);
      if (Number.isFinite(eventRev) && eventRev > lastRevRef.current) {
        lastRevRef.current = eventRev;
      } else if (msg.rev > lastRevRef.current) {
        lastRevRef.current = msg.rev;
      }

      if (msg.purpose) {
        setContentRevision(revision => Math.max(revision, msg.rev));
        if (msg.kind === "ai" && msg.status !== "streaming") void refreshMe();
        return;
      }
      setMessages((prev) => upsertMessage(prev, msg, modelBranchRef.current !== undefined));
      if (msg.clientId) {
        setPendingMessages((prev) => prev.filter((p) => p.clientId !== msg.clientId));
      }

      if (msg.kind === "ai") {
        const assistant = roomRef.current?.privateChat ? "模型" : "CoCraft AI";
        if (msg.data?.approval) {
          announce("已确认执行 CoCraft AI 的建议");
        } else if (msg.status === "streaming") {
          announce(msg.data?.reasoningStarted ? "正在思考" : `${assistant} 开始回复`);
        } else {
          setStoppingIds((cur) => {
            if (!cur.has(msg.id)) return cur;
            const next = new Set(cur);
            next.delete(msg.id);
            return next;
          });
          if (msg.data?.guardrail) announce("这次回复受到模型限制");
          else if (msg.status === "done") announce(`${assistant} 已完成回复`);
          else if (msg.status === "stopped") announce(`${assistant} 回复已停止`);
          else if (msg.status === "failed") announce(`${assistant} 回复失败`);
          void refreshMe();
        }
      }

      if (msg.kind === "system") {
        if (msg.event === "room.renamed" && msg.data && typeof msg.data.name === "string") {
          const newName = msg.data.name;
          setRoom((prev) => (prev ? { ...prev, name: newName } : prev));
        }
        if (msg.data && typeof msg.data.aiConcurrency === "number") {
          const nextConcurrency = msg.data.aiConcurrency;
          setRoom((prev) => (prev ? { ...prev, aiConcurrency: nextConcurrency } : prev));
        } else if (msg.event === "room.updated" || msg.event === "room.ai_concurrency_changed") {
          void syncRoomMeta();
        }
        if (msg.event === "member.role_changed" && msg.data) {
          const targetUser = msg.data.user as { id?: string } | undefined;
          const nextRole = msg.data.role as Role | undefined;
          if (
            targetUser?.id &&
            nextRole &&
            (nextRole === "owner" || nextRole === "editor" || nextRole === "viewer")
          ) {
            if (targetUser.id === meRef.current?.id) {
              setRole(nextRole);
            }
            setMembers((prev) =>
              prev.map((m) => (m.id === targetUser.id ? { ...m, role: nextRole } : m)),
            );
          }
          void syncRoomMeta();
        } else if (msg.event === "member.removed") {
          const targetUser = msg.data?.user as { id?: string } | undefined;
          if (targetUser?.id === meRef.current?.id) {
            enterRevoked("removed");
            return;
          }
          void syncRoomMeta();
        } else if (msg.event === "member.left") {
          const targetUser = msg.data?.user as { id?: string } | undefined;
          if (targetUser?.id === meRef.current?.id) {
            if (!leavingSelfRef.current) {
              enterRevoked("left");
            }
            return;
          }
          void syncRoomMeta();
        } else if (msg.event === "member.joined") {
          void syncRoomMeta();
        }
      }

      scheduleRefreshRooms();
    });

    es.addEventListener("chat-branch", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const branch: ChatBranch = JSON.parse(event.data);
        applyBranch(branch);
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("chat-feedback", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const message: Message = JSON.parse(event.data);
        lastRevRef.current = Math.max(lastRevRef.current, message.rev);
        setMessages(previous => upsertMessage(previous, message, true));
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("work-edits", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const snapshot: LiveWorkEdit[] = JSON.parse(event.data);
        if (Array.isArray(snapshot)) setLiveEdits(snapshot);
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("work-edit", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const { rootId, edit }: { rootId: string; edit: LiveWorkEdit | null } = JSON.parse(event.data);
        setLiveEdits(edits => [...edits.filter(item => item.rootId !== rootId), ...(edit ? [edit] : [])]);
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("delta", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: { id: string; text: string };
      try {
        payload = JSON.parse(msgEvent.data) as { id: string; text: string };
      } catch {
        return;
      }
      if (!payload.id || typeof payload.text !== "string") return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.id && m.status === "streaming"
            ? { ...m, text: m.text + payload.text }
            : m,
        ),
      );
    });

    es.addEventListener("reasoning", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: { id: string; text: string };
      try {
        payload = JSON.parse(msgEvent.data) as { id: string; text: string };
      } catch {
        return;
      }
      if (!payload.id || typeof payload.text !== "string") return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.id && m.status === "streaming"
            ? { ...m, reasoning: m.reasoning + payload.text }
            : m,
        ),
      );
    });

    es.addEventListener("snapshot", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: { id: string; text: string; reasoning?: string };
      try {
        payload = JSON.parse(msgEvent.data) as { id: string; text: string; reasoning?: string };
      } catch {
        return;
      }
      if (!payload.id || typeof payload.text !== "string") return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.id
            ? { ...m, text: payload.text, reasoning: payload.reasoning ?? m.reasoning }
            : m,
        ),
      );
    });

    es.addEventListener("revoked", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let reason: "removed" | "left" = "removed";
      try {
        const parsed = JSON.parse(msgEvent.data) as { reason?: string };
        if (parsed.reason === "left") reason = "left";
      } catch {
        // default removed
      }
      if (reason === "left" && leavingSelfRef.current) {
        closeStream();
        return;
      }
      enterRevoked(reason);
    });

    es.addEventListener("reset", () => {
      if (esRef.current !== es || !mountedRef.current) return;
      closeStream();
      void loadRoomRef.current();
    });

    es.onerror = () => {
      if (esRef.current !== es || !mountedRef.current || revokedRef.current) return;
      if (
        connectionStatusRef.current !== "reconnecting" &&
        disconnectTimerRef.current === null
      ) {
        disconnectTimerRef.current = window.setTimeout(() => {
          disconnectTimerRef.current = null;
          if (!mountedRef.current || revokedRef.current) return;
          if (esRef.current && esRef.current.readyState === EventSource.OPEN) return;
          setConnStatus("reconnecting");
          announce("连接断开了，正在重连");
        }, 1500);
      }

      if (es.readyState === EventSource.CLOSED) {
        closeStream();
        void probeAfterClosed();
      }
    };
  }, [
    announce,
    applyBranch,
    closeStream,
    enterRevoked,
    probeAfterClosed,
    refreshMe,
    roomId,
    scheduleRefreshRooms,
    setConnStatus,
    syncRoomMeta,
  ]);

  connectStreamRef.current = connectStream;

  const loadRoom = useCallback(async () => {
    const gen = ++loadGenRef.current;
    closeStream();
    clearTimers();
    revokedRef.current = false;
    leavingSelfRef.current = false;
    lastReportedReadSeqRef.current = 0;
    backoffIndexRef.current = 0;

    setLoading(true);
    setLoadError(null);
    setRevoked(null);
    setConnStatus("connected");
    setStoppingIds(new Set());

    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || loadGenRef.current !== gen) return;
      setRoom(snap.room);
      setRole(snap.role);
      setMembers(snap.members);
      const sorted = snap.messages.slice().sort((a, b) => a.seq - b.seq);
      setMessages(sorted);
      setPendingMessages([]);
      setHasMore(snap.hasMore);
      modelBranchRef.current = snap.branchRevision;
      setBranchRevision(snap.branchRevision);
      lastRevRef.current = snap.rev;
      setContentRevision(snap.rev);
      setLoading(false);
      connectStream();
      void refreshRooms();
    } catch (err) {
      if (!mountedRef.current || loadGenRef.current !== gen) return;
      setLoading(false);
      if (isApiError(err)) {
        if (err.status === 401) {
          handleUnauthenticated(true);
          return;
        }
        if (err.status === 403 || err.status === 404) {
          enterRevoked("not_found");
          return;
        }
        setLoadError(err.message);
      } else {
        setLoadError("加载房间失败，请稍后重试。");
      }
    }
  }, [
    clearTimers,
    closeStream,
    connectStream,
    enterRevoked,
    handleUnauthenticated,
    refreshRooms,
    roomId,
    setConnStatus,
  ]);

  loadRoomRef.current = loadRoom;

  useEffect(() => {
    mountedRef.current = true;
    void loadRoom();

    const onVisibility = () => {
      if (document.visibilityState !== "visible") return;
      if (revokedRef.current || !roomRef.current) return;
      if (!esRef.current || esRef.current.readyState === EventSource.CLOSED) {
        if (reconnectTimerRef.current !== null) {
          window.clearTimeout(reconnectTimerRef.current);
          reconnectTimerRef.current = null;
        }
        backoffIndexRef.current = 0;
        connectStreamRef.current();
      }
    };
    const onOffline = () => {
      if (!mountedRef.current || revokedRef.current || !roomRef.current) return;
      if (connectionStatusRef.current !== "reconnecting" && disconnectTimerRef.current === null) {
        disconnectTimerRef.current = window.setTimeout(() => {
          disconnectTimerRef.current = null;
          if (!mountedRef.current || revokedRef.current) return;
          setConnStatus("reconnecting");
          announce("连接断开了，正在重连");
        }, 1500);
      }
    };

    const onOnline = () => {
      if (!mountedRef.current || revokedRef.current || !roomRef.current) return;
      if (reconnectTimerRef.current !== null) {
        window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      backoffIndexRef.current = 0;
      connectStreamRef.current();
    };

    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("offline", onOffline);
    window.addEventListener("online", onOnline);

    return () => {
      mountedRef.current = false;
      loadGenRef.current += 1;
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("offline", onOffline);
      window.removeEventListener("online", onOnline);
      closeStream();
      clearTimers();
      if (readDebounceTimerRef.current !== null) {
        window.clearTimeout(readDebounceTimerRef.current);
        readDebounceTimerRef.current = null;
      }
    };
  }, [announce, clearTimers, closeStream, loadRoom, setConnStatus]);

  // Report read position debounced 1s whenever visible and latest seq advances
  const latestSeq = messages.length > 0 ? messages[messages.length - 1]!.seq : 0;

  useEffect(() => {
    if (!room || revoked || latestSeq <= lastReportedReadSeqRef.current) return;
    if (document.visibilityState !== "visible") return;

    if (readDebounceTimerRef.current !== null) {
      window.clearTimeout(readDebounceTimerRef.current);
    }
    const targetSeq = latestSeq;
    readDebounceTimerRef.current = window.setTimeout(() => {
      readDebounceTimerRef.current = null;
      if (!mountedRef.current || revokedRef.current || document.visibilityState !== "visible") {
        return;
      }
      lastReportedReadSeqRef.current = Math.max(lastReportedReadSeqRef.current, targetSeq);
      markRoomUnreadLocal(roomId, false);
      void api.markRoomRead(roomId, targetSeq).catch(() => {
        // non-fatal
      });
    }, 1000);
  }, [latestSeq, markRoomUnreadLocal, revoked, room, roomId]);

  const loadOlderMessages = useCallback(async (): Promise<boolean> => {
    if (loadingMore || !hasMore || messages.length === 0) return false;
    const oldestSeq = messages[0]!.seq;
    setLoadingMore(true);
    try {
      const res = await api.getRoomMessages(roomId, oldestSeq, 50);
      if (!mountedRef.current || res.branchRevision !== modelBranchRef.current) return false;
      setMessages((prev) => mergeOlderMessages(prev, res.messages));
      setHasMore(res.hasMore);
      return res.messages.length > 0;
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(true);
      }
      return false;
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  }, [handleUnauthenticated, hasMore, loadingMore, messages, roomId]);

  const submitMessageWithClientId = useCallback(
    async (
      clientId: string,
      text: string,
      askAi: boolean,
      skill: string | null,
      reasoningEffort?: ReasoningEffort,
      parentId?: string | null,
      attachments: PendingAttachment[] = [],
      handoffOnPreconditionError = false,
    ): Promise<SendResult> => {
      const targetRoomId = roomId;
      const attachmentIds = attachments.map((item) => item.id);
      try {
        const res = await api.postRoomMessage(targetRoomId, {
          clientId,
          text,
          attachments: attachmentIds.length > 0 ? attachmentIds : undefined,
          askAi: askAi || undefined,
          skill: askAi ? (skill ?? undefined) : undefined,
          reasoningEffort,
          parentId,
        });
        releasePendingPreviews(clientId, true);
        if (!mountedRef.current || roomIdRef.current !== targetRoomId) {
          return { ok: true };
        }
        setPendingMessages((prev) => prev.filter((p) => p.clientId !== clientId));
        setMessages((prev) => {
          let next = upsertMessage(prev, res.message, modelBranchRef.current !== undefined);
          if (res.aiMessage) {
            next = upsertMessage(next, res.aiMessage, modelBranchRef.current !== undefined);
          }
          return next;
        });
        if (askAi) {
          void refreshMe();
        }
        scheduleRefreshRooms();
        return { ok: true };
      } catch (err) {
        if (!mountedRef.current || roomIdRef.current !== targetRoomId) {
          releasePendingPreviews(clientId, true);
          return { ok: false, networkError: true };
        }
        if (isApiError(err)) {
          if (err.code === "network_error") {
            setPendingMessages((prev) =>
              prev.map((p) => (p.clientId === clientId ? { ...p, state: "failed" } : p)),
            );
            announce("消息发送失败");
            return { ok: false, networkError: true };
          }
          if (err.status === 401) {
            releasePendingPreviews(clientId, true);
            setPendingMessages((prev) => prev.filter((p) => p.clientId !== clientId));
            handleUnauthenticated(true);
            return {
              ok: false,
              networkError: false,
              restoreDraft: { text, askAi, skill, attachments: [] },
              error: err,
            };
          }
          if (err.code === "not_member" || err.code === "not_found") {
            releasePendingPreviews(clientId, true);
            enterRevoked("not_found");
            return {
              ok: false,
              networkError: false,
              restoreDraft: { text, askAi, skill, attachments: [] },
              error: err,
            };
          }
          if (err.code === "quota_exceeded_global") {
            reportGlobalQuotaExhausted();
          }
          if (
            err.code === "quota_exceeded" ||
            err.code === "default_model_unavailable" ||
            err.code === "model_not_configured"
          ) {
            void refreshMe();
          }
          releasePendingPreviews(clientId, !handoffOnPreconditionError);
          setPendingMessages((prev) => prev.filter((p) => p.clientId !== clientId));
          return {
            ok: false,
            networkError: false,
            restoreDraft: {
              text,
              askAi,
              skill,
              attachments: handoffOnPreconditionError ? attachments : [],
            },
            error: err,
          };
        }
        setPendingMessages((prev) =>
          prev.map((p) => (p.clientId === clientId ? { ...p, state: "failed" } : p)),
        );
        announce("消息发送失败");
        return { ok: false, networkError: true };
      }
    },
    [
      announce,
      enterRevoked,
      handleUnauthenticated,
      refreshMe,
      releasePendingPreviews,
      reportGlobalQuotaExhausted,
      roomId,
      scheduleRefreshRooms,
    ],
  );

  const sendMessage = useCallback(
    async (
      text: string,
      askAi: boolean,
      skill: string | null,
      reasoningEffort?: ReasoningEffort,
      attachments: PendingAttachment[] = [],
    ): Promise<SendResult> => {
      const clientId = generateClientId();
      const parentId = modelBranchRef.current === undefined ? undefined : messages.at(-1)?.id ?? null;
      if (attachments.length > 0) {
        pendingAttachmentsRef.current.set(clientId, attachments);
      }
      const pending: PendingMessage = {
        clientId,
        text,
        attachments,
        askAi,
        skill: askAi ? skill : null,
        reasoningEffort,
        parentId,
        createdAt: new Date().toISOString(),
        state: "sending",
      };
      setPendingMessages((prev) => [...prev, pending]);
      return submitMessageWithClientId(clientId, text, askAi, skill, reasoningEffort, parentId, attachments);
    },
    [messages, submitMessageWithClientId],
  );

  const retryPendingMessage = useCallback(
    async (clientId: string): Promise<SendResult | null> => {
      const target = pendingMessages.find((p) => p.clientId === clientId);
      if (!target) return null;
      setPendingMessages((prev) =>
        prev.map((p) => (p.clientId === clientId ? { ...p, state: "sending" } : p)),
      );
      return submitMessageWithClientId(
        target.clientId,
        target.text,
        target.askAi,
        target.skill,
        target.reasoningEffort,
        target.parentId,
        target.attachments,
      );
    },
    [pendingMessages, submitMessageWithClientId],
  );

  const stopAi = useCallback(
    async (messageId: string) => {
      setStoppingIds((cur) => new Set([...cur, messageId]));
      try {
        await api.stopAi(roomId, messageId);
      } catch (err) {
        setStoppingIds((cur) => {
          if (!cur.has(messageId)) return cur;
          const next = new Set(cur);
          next.delete(messageId);
          return next;
        });
        if (isApiError(err) && err.status === 401) {
          handleUnauthenticated(true);
        }
      }
    },
    [handleUnauthenticated, roomId],
  );

  const retryAi = useCallback(
    async (messageId: string, operation: "retry" | "regenerate" = "retry"): Promise<ApiError | null> => {
      try {
        const res = await api.retryAi(roomId, messageId, operation);
        if (!mountedRef.current) return null;
        if (res.branch) applyBranch(res.branch);
        else setMessages((prev) => upsertMessage(prev, res.aiMessage));
        void refreshMe();
        return null;
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 401) {
            handleUnauthenticated(true);
          } else if (err.code === "quota_exceeded_global") {
            reportGlobalQuotaExhausted();
          } else if (
            err.code === "quota_exceeded" ||
            err.code === "default_model_unavailable" ||
            err.code === "model_not_configured"
          ) {
            void refreshMe();
          }
          return err;
        }
        return null;
      }
    },
    [applyBranch, handleUnauthenticated, refreshMe, reportGlobalQuotaExhausted, roomId],
  );

  const selectReply = useCallback(async (messageId: string) => {
    const branch = await api.selectReply(roomId, messageId);
    if (!mountedRef.current) return;
    applyBranch(branch);
    const { anchorId, branchRevision: revision } = branch;
    if (!anchorId || branch.messages.some(item => item.id === anchorId) || !branch.hasMore) return;

    // A restored branch can have a long continuation after the question being compared.
    setLoadingMore(true);
    try {
      let page: Pick<ChatBranch, "messages" | "hasMore"> = branch;
      while (page.hasMore && !page.messages.some(item => item.id === anchorId)) {
        const oldest = page.messages[0];
        if (!oldest || modelBranchRef.current !== revision) return;
        const older = await api.getRoomMessages(roomId, oldest.seq, 50);
        if (!mountedRef.current || older.branchRevision !== revision || modelBranchRef.current !== revision) return;
        setMessages(previous => mergeOlderMessages(previous, older.messages));
        setHasMore(older.hasMore);
        page = older;
      }
    } finally {
      if (mountedRef.current) setLoadingMore(false);
    }
  }, [applyBranch, roomId]);

  const rateReply = useCallback(async (messageId: string, vote: FeedbackVote | null) => {
    const { message } = await api.rateReply(roomId, messageId, vote);
    if (mountedRef.current) setMessages(previous => upsertMessage(previous, message, true));
  }, [roomId]);

  const approveAiProposal = useCallback(async (messageId: string) => {
    try {
      const { message } = await api.approveAiProposal(roomId, messageId);
      if (!mountedRef.current) return;
      setMessages(prev => upsertMessage(prev, message));
      void refreshMe();
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      throw error;
    }
  }, [handleUnauthenticated, refreshMe, roomId]);

  const renameRoom = useCallback(
    async (name: string) => {
      const res = await api.updateRoom(roomId, { name });
      if (!mountedRef.current) return;
      setRoom(res.room);
      void refreshRooms();
    },
    [refreshRooms, roomId],
  );

  const updateRoomConcurrency = useCallback(
    async (aiConcurrency: number) => {
      const res = await api.updateRoom(roomId, { aiConcurrency });
      if (!mountedRef.current) return;
      setRoom(res.room);
    },
    [roomId],
  );

  const changeMemberRole = useCallback(
    async (userId: string, nextRole: "editor" | "viewer") => {
      const res = await api.updateMemberRole(roomId, userId, nextRole);
      if (!mountedRef.current) return;
      setMembers((prev) => prev.map((m) => (m.id === userId ? res.member : m)));
    },
    [roomId],
  );

  const removeMember = useCallback(
    async (userId: string) => {
      await api.removeMember(roomId, userId);
      if (!mountedRef.current) return;
      setMembers((prev) => prev.filter((m) => m.id !== userId));
    },
    [roomId],
  );

  const leaveRoom = useCallback(async () => {
    if (!meRef.current) return;
    leavingSelfRef.current = true;
    try {
      await api.removeMember(roomId, meRef.current.id);
      closeStream();
      await refreshRooms();
      navigate("/", { replace: true });
    } catch (err) {
      leavingSelfRef.current = false;
      throw err;
    }
  }, [closeStream, refreshRooms, roomId]);

  const streamingAiMessages = useMemo(
    () => messages.filter((m) => m.kind === "ai" && m.status === "streaming"),
    [messages],
  );

  return {
    loading,
    loadError,
    room,
    role,
    members,
    messages,
    contentRevision,
    liveEdits,
    pendingMessages,
    hasMore,
    loadingMore,
    revoked,
    connectionStatus,
    stoppingIds,
    streamingAiMessages,
    reload: loadRoom,
    loadOlderMessages,
    sendMessage,
    retryPendingMessage,
    stopAi,
    retryAi,
    branchRevision,
    selectReply,
    rateReply,
    approveAiProposal,
    renameRoom,
    updateRoomConcurrency,
    changeMemberRole,
    removeMember,
    leaveRoom,
  };
}

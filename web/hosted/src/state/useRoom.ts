import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { DraftEvent, PresenceEvent } from "../api/artifacts";
import { api } from "../api/client";
import {
  DEFAULT_ROOM_AUTO,
  isApiError,
  normalizeAutoDone,
  normalizeAutoPreview,
  normalizeRoomAuto,
  type ApiError,
  type AutoPreviewEvent,
  type Member,
  type Message,
  type PendingAttachment,
  type PendingMessage,
  type Role,
  type RoomAutoState,
  type RoomDetail,
} from "../api/types";
import { generateClientId } from "../lib/id";
import { navigate } from "../lib/router";
import { applyRoomEvent, notifyRoomReconnected } from "../stage";
import { useApp } from "./AppContext";

export type ConnectionStatus = "connected" | "reconnecting" | "reconnected";

export type AutoNoChangeNotice = {
  id: number;
  fading: boolean;
};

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
      restoreDraft: {
        text: string;
        askAi: boolean;
        skill: string | null;
        attachments: PendingAttachment[];
      };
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

function upsertMessage(list: Message[], rawIncoming: Message): Message[] {
  const incoming = normalizeMessage(rawIncoming);
  const idx = list.findIndex((m) => m.id === incoming.id);
  if (idx >= 0) {
    const existing = list[idx]!;
    if (incoming.rev < existing.rev) {
      return list;
    }
    let merged = incoming;
    if (
      incoming.rev === existing.rev &&
      existing.status === "streaming" &&
      incoming.status === "streaming"
    ) {
      merged = {
        ...incoming,
        text: existing.text.length > incoming.text.length ? existing.text : incoming.text,
        reasoning:
          existing.reasoning.length > incoming.reasoning.length
            ? existing.reasoning
            : incoming.reasoning,
        reasoningMs: incoming.reasoningMs ?? existing.reasoningMs,
      };
    }
    const next = list.slice();
    next[idx] = merged;
    return next.sort((a, b) => a.seq - b.seq);
  }
  const next = [...list, incoming];
  next.sort((a, b) => a.seq - b.seq);
  return next;
}

function mergeOlderMessages(existing: Message[], older: Message[]): Message[] {
  if (older.length === 0) return existing;
  const map = new Map<string, Message>();
  for (const m of older) map.set(m.id, normalizeMessage(m));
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
  const [auto, setAuto] = useState<RoomAutoState>(DEFAULT_ROOM_AUTO);
  const [autoPreview, setAutoPreview] = useState<AutoPreviewEvent | null>(null);
  const [autoNoChangeNotice, setAutoNoChangeNotice] = useState<AutoNoChangeNotice | null>(null);
  const [failedAutoMessageIds, setFailedAutoMessageIds] = useState<Set<string>>(() => new Set());
  const [members, setMembers] = useState<Member[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [pendingMessages, setPendingMessages] = useState<PendingMessage[]>([]);
  const [hasMore, setHasMore] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [revoked, setRevoked] = useState<RevokedState | null>(null);
  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>("connected");
  const [stoppingId, setStoppingId] = useState<string | null>(null);

  const esRef = useRef<EventSource | null>(null);
  const lastRevRef = useRef(0);
  const roomIdRef = useRef(roomId);
  const roomRef = useRef<RoomDetail | null>(null);
  const autoRef = useRef<RoomAutoState>(DEFAULT_ROOM_AUTO);
  const roundHadPlaceholderRef = useRef(false);
  const noChangeSeqRef = useRef(0);
  const noChangeFadeTimerRef = useRef<number | null>(null);
  const noChangeClearTimerRef = useRef<number | null>(null);
  const failedAutoTimersRef = useRef<Map<string, number>>(new Map());
  const meRef = useRef(me);
  const pendingAttachmentsRef = useRef<Map<string, PendingAttachment[]>>(new Map());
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

  roomIdRef.current = roomId;
  roomRef.current = room;
  autoRef.current = auto;
  meRef.current = me;

  const releasePendingPreviews = useCallback((clientId: string, revoke: boolean) => {
    const list = pendingAttachmentsRef.current.get(clientId);
    if (!list) return;
    pendingAttachmentsRef.current.delete(clientId);
    if (revoke) {
      revokeAttachmentPreviews(list);
    }
  }, []);

  const clearAllPendingPreviews = useCallback(() => {
    for (const list of pendingAttachmentsRef.current.values()) {
      revokeAttachmentPreviews(list);
    }
    pendingAttachmentsRef.current.clear();
  }, []);

  const setConnStatus = useCallback((next: ConnectionStatus) => {
    connectionStatusRef.current = next;
    setConnectionStatus(next);
  }, []);

  const clearNoChangeTimers = useCallback(() => {
    if (noChangeFadeTimerRef.current !== null) {
      window.clearTimeout(noChangeFadeTimerRef.current);
      noChangeFadeTimerRef.current = null;
    }
    if (noChangeClearTimerRef.current !== null) {
      window.clearTimeout(noChangeClearTimerRef.current);
      noChangeClearTimerRef.current = null;
    }
  }, []);

  const clearNoChangeNotice = useCallback(() => {
    clearNoChangeTimers();
    setAutoNoChangeNotice(null);
  }, [clearNoChangeTimers]);

  const showNoChangeNotice = useCallback(() => {
    clearNoChangeTimers();
    const id = ++noChangeSeqRef.current;
    setAutoNoChangeNotice({ id, fading: false });
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    noChangeFadeTimerRef.current = window.setTimeout(() => {
      noChangeFadeTimerRef.current = null;
      if (!mountedRef.current || noChangeSeqRef.current !== id) return;
      if (reduceMotion) {
        setAutoNoChangeNotice(null);
        return;
      }
      setAutoNoChangeNotice((prev) => (prev && prev.id === id ? { ...prev, fading: true } : prev));
      noChangeClearTimerRef.current = window.setTimeout(() => {
        noChangeClearTimerRef.current = null;
        if (!mountedRef.current || noChangeSeqRef.current !== id) return;
        setAutoNoChangeNotice((prev) => (prev && prev.id === id ? null : prev));
      }, 360);
    }, 2500);
  }, [clearNoChangeTimers]);

  const clearAllFailedAutoMessages = useCallback(() => {
    for (const timer of failedAutoTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    failedAutoTimersRef.current.clear();
    setFailedAutoMessageIds(new Set());
  }, []);

  const clearFailedAutoMessages = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    let removedAny = false;
    for (const id of ids) {
      const timer = failedAutoTimersRef.current.get(id);
      if (timer !== undefined) {
        window.clearTimeout(timer);
        failedAutoTimersRef.current.delete(id);
        removedAny = true;
      }
    }
    if (!removedAny) return;
    setFailedAutoMessageIds((prev) => {
      let changed = false;
      for (const id of ids) {
        if (prev.has(id)) {
          changed = true;
          break;
        }
      }
      if (!changed) return prev;
      const next = new Set(prev);
      for (const id of ids) next.delete(id);
      return next;
    });
  }, []);

  const markFailedAutoMessages = useCallback((ids: string[]) => {
    if (ids.length === 0) return;
    setFailedAutoMessageIds((prev) => {
      const next = new Set(prev);
      for (const id of ids) next.add(id);
      return next;
    });
    for (const id of ids) {
      const existing = failedAutoTimersRef.current.get(id);
      if (existing !== undefined) {
        window.clearTimeout(existing);
      }
      const timer = window.setTimeout(() => {
        failedAutoTimersRef.current.delete(id);
        if (!mountedRef.current) return;
        setFailedAutoMessageIds((prev) => {
          if (!prev.has(id)) return prev;
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }, 5000);
      failedAutoTimersRef.current.set(id, timer);
    }
  }, []);

  const applyAutoState = useCallback(
    (next: RoomAutoState) => {
      autoRef.current = next;
      setAuto(next);
      if (next.status === "pending" || next.status === "working") {
        if (next.likely && next.messageIds.length > 0) {
          roundHadPlaceholderRef.current = true;
          clearNoChangeNotice();
        } else {
          roundHadPlaceholderRef.current = false;
        }
        clearFailedAutoMessages(next.messageIds);
        if (next.status !== "working") {
          setAutoPreview(null);
        }
      } else {
        setAutoPreview(null);
        if (!next.enabled || next.status === "limit" || next.status === "unavailable") {
          roundHadPlaceholderRef.current = false;
          clearNoChangeNotice();
        }
      }
    },
    [clearFailedAutoMessages, clearNoChangeNotice],
  );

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
    clearNoChangeTimers();
    for (const timer of failedAutoTimersRef.current.values()) {
      window.clearTimeout(timer);
    }
    failedAutoTimersRef.current.clear();
  }, [clearNoChangeTimers]);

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
      roundHadPlaceholderRef.current = false;
      setAutoPreview(null);
      setAutoNoChangeNotice(null);
      setFailedAutoMessageIds(new Set());
      setRevoked({ reason, roomName: roomName ?? roomRef.current?.name });
      setMessages([]);
      clearAllPendingPreviews();
      setPendingMessages([]);
      setConnStatus("connected");
      void refreshRooms();
    },
    [clearAllPendingPreviews, clearTimers, closeStream, refreshRooms, setConnStatus],
  );

  const syncRoomMeta = useCallback(async () => {
    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || revokedRef.current) return;
      setRoom(snap.room);
      setRole(snap.role);
      if (snap.auto !== undefined) {
        applyAutoState(normalizeRoomAuto(snap.auto));
      }
      setMembers(snap.members);
      lastRevRef.current = Math.max(lastRevRef.current, snap.rev);
      setMessages((prev) => {
        let merged = prev;
        for (const m of snap.messages) {
          merged = upsertMessage(merged, m);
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
  }, [applyAutoState, enterRevoked, handleUnauthenticated, roomId]);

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
      if (snap.auto !== undefined) {
        applyAutoState(normalizeRoomAuto(snap.auto));
      }
      setMembers(snap.members);
      lastRevRef.current = Math.max(lastRevRef.current, snap.rev);
      setMessages((prev) => {
        let merged = prev;
        for (const m of snap.messages) {
          merged = upsertMessage(merged, m);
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
  }, [applyAutoState, enterRevoked, handleUnauthenticated, roomId, scheduleReconnect]);

  const connectStream = useCallback(() => {
    if (revokedRef.current || !mountedRef.current) return;
    closeStream();

    const url = `/api/rooms/${encodeURIComponent(roomId)}/events?after=${lastRevRef.current}`;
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
        notifyRoomReconnected(roomId);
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

      setMessages((prev) => upsertMessage(prev, msg));
      if (msg.clientId) {
        releasePendingPreviews(msg.clientId, true);
        setPendingMessages((prev) => prev.filter((p) => p.clientId !== msg.clientId));
      }

      if (msg.kind === "ai") {
        if (msg.status === "streaming") {
          announce("AI 开始回复");
        } else {
          setStoppingId((cur) => (cur === msg.id ? null : cur));
          if (msg.status === "done") announce("AI 已完成回复");
          else if (msg.status === "stopped") announce("AI 回复已停止");
          else if (msg.status === "failed") announce("AI 回复失败");
          void refreshMe();
        }
      }

      if (msg.kind === "system") {
        applyRoomEvent(msg);
        if (msg.event === "artifact.auto") {
          setAutoPreview(null);
          if (msg.data && Array.isArray(msg.data.messageIds)) {
            const ids = msg.data.messageIds.filter((x): x is string => typeof x === "string");
            clearFailedAutoMessages(ids);
          }
        }
        if (msg.event === "room.renamed" && msg.data && typeof msg.data.name === "string") {
          const newName = msg.data.name;
          setRoom((prev) => (prev ? { ...prev, name: newName } : prev));
        }
        if (
          (msg.event === "room.auto_organize" || msg.event === "room.auto_organize_changed") &&
          msg.data &&
          typeof msg.data.autoOrganize === "boolean"
        ) {
          const nextEnabled = msg.data.autoOrganize;
          const prev = autoRef.current;
          const nextStatus =
            !nextEnabled && (prev.status === "pending" || prev.status === "working")
              ? "idle"
              : prev.status;
          applyAutoState(
            normalizeRoomAuto(
              {
                ...prev,
                enabled: nextEnabled,
                status: nextStatus,
              },
              prev,
            ),
          );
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
            ? {
                ...m,
                text: payload.text,
                reasoning:
                  typeof payload.reasoning === "string" ? payload.reasoning : m.reasoning,
              }
            : m,
        ),
      );
    });

    es.addEventListener("draft", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: DraftEvent;
      try {
        payload = JSON.parse(msgEvent.data) as DraftEvent;
      } catch {
        return;
      }
      if (!payload?.artifactId || !payload?.userId) return;
      applyRoomEvent({ type: "draft", roomId, data: payload });
    });

    es.addEventListener("presence", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: PresenceEvent;
      try {
        payload = JSON.parse(msgEvent.data) as PresenceEvent;
      } catch {
        return;
      }
      if (!payload?.userId) return;
      applyRoomEvent({ type: "presence", roomId, data: payload });
    });

    es.addEventListener("auto", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: unknown;
      try {
        payload = JSON.parse(msgEvent.data);
      } catch {
        return;
      }
      if (!payload || typeof payload !== "object") return;
      applyAutoState(normalizeRoomAuto(payload, autoRef.current));
    });

    es.addEventListener("auto.preview", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: unknown;
      try {
        payload = JSON.parse(msgEvent.data);
      } catch {
        return;
      }
      const preview = normalizeAutoPreview(payload);
      if (!preview) return;
      roundHadPlaceholderRef.current = true;
      clearNoChangeNotice();
      setAutoPreview(preview);
    });

    es.addEventListener("auto.done", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: unknown;
      try {
        payload = JSON.parse(msgEvent.data);
      } catch {
        return;
      }
      const done = normalizeAutoDone(payload);
      if (!done) return;

      setAutoPreview(null);
      const hadPlaceholder = roundHadPlaceholderRef.current;
      roundHadPlaceholderRef.current = false;

      // Clear active auto state immediately if this done event corresponds to the current batch
      const cur = autoRef.current;
      if (cur.status === "working" || (cur.status === "pending" && done.outcome === "cancelled")) {
        const doneSet = new Set(done.messageIds);
        const matchesCurrent =
          done.messageIds.length === 0 ||
          cur.messageIds.length === 0 ||
          cur.messageIds.every((id) => doneSet.has(id));
        if (matchesCurrent) {
          const idleAuto: RoomAutoState = {
            ...cur,
            status: "idle",
            artifactId: null,
            phase: null,
            messageIds: [],
            likely: false,
            startedAt: null,
          };
          autoRef.current = idleAuto;
          setAuto(idleAuto);
        }
      }

      if (done.outcome === "no_change") {
        clearFailedAutoMessages(done.messageIds);
        if (hadPlaceholder) {
          showNoChangeNotice();
        }
      } else if (done.outcome === "failed") {
        clearNoChangeNotice();
        markFailedAutoMessages(done.messageIds);
      } else {
        clearNoChangeNotice();
        clearFailedAutoMessages(done.messageIds);
      }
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
    applyAutoState,
    clearFailedAutoMessages,
    clearNoChangeNotice,
    closeStream,
    enterRevoked,
    markFailedAutoMessages,
    probeAfterClosed,
    refreshMe,
    releasePendingPreviews,
    roomId,
    scheduleRefreshRooms,
    setConnStatus,
    showNoChangeNotice,
    syncRoomMeta,
  ]);

  connectStreamRef.current = connectStream;

  const loadRoom = useCallback(async () => {
    const gen = ++loadGenRef.current;
    closeStream();
    clearTimers();
    clearAllPendingPreviews();
    clearAllFailedAutoMessages();
    roundHadPlaceholderRef.current = false;
    revokedRef.current = false;
    leavingSelfRef.current = false;
    lastReportedReadSeqRef.current = 0;
    backoffIndexRef.current = 0;

    setLoading(true);
    setLoadError(null);
    setRevoked(null);
    autoRef.current = DEFAULT_ROOM_AUTO;
    setAuto(DEFAULT_ROOM_AUTO);
    setAutoPreview(null);
    setAutoNoChangeNotice(null);
    setPendingMessages([]);
    setConnStatus("connected");
    setStoppingId(null);

    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || loadGenRef.current !== gen) return;
      setRoom(snap.room);
      setRole(snap.role);
      applyAutoState(normalizeRoomAuto(snap.auto));
      setMembers(snap.members);
      const sorted = snap.messages.map(normalizeMessage).sort((a, b) => a.seq - b.seq);
      setMessages(sorted);
      setPendingMessages([]);
      setHasMore(snap.hasMore);
      lastRevRef.current = snap.rev;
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
    applyAutoState,
    clearAllFailedAutoMessages,
    clearAllPendingPreviews,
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
      clearAllPendingPreviews();
      if (readDebounceTimerRef.current !== null) {
        window.clearTimeout(readDebounceTimerRef.current);
        readDebounceTimerRef.current = null;
      }
    };
  }, [announce, clearAllPendingPreviews, clearTimers, closeStream, loadRoom, setConnStatus]);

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
      if (!mountedRef.current) return false;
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
      attachments: PendingAttachment[],
      handoffOnPreconditionError: boolean,
    ): Promise<SendResult> => {
      const targetRoomId = roomId;
      const attachmentIds = attachments.map((item) => item.id);
      try {
        const res = await api.postRoomMessage(targetRoomId, {
          clientId,
          text,
          attachments: attachmentIds.length > 0 ? attachmentIds : undefined,
          askAi: askAi || undefined,
          skill: askAi ? (skill ?? "auto") : undefined,
        });
        releasePendingPreviews(clientId, true);
        if (!mountedRef.current || roomIdRef.current !== targetRoomId) {
          return { ok: true };
        }
        setPendingMessages((prev) => prev.filter((p) => p.clientId !== clientId));
        setMessages((prev) => {
          let next = upsertMessage(prev, res.message);
          if (res.aiMessage) {
            next = upsertMessage(next, res.aiMessage);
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
      attachments: PendingAttachment[] = [],
    ): Promise<SendResult> => {
      const clientId = generateClientId();
      if (attachments.length > 0) {
        pendingAttachmentsRef.current.set(clientId, attachments);
      }
      const pending: PendingMessage = {
        clientId,
        text,
        attachments,
        askAi,
        skill: askAi ? (skill ?? "auto") : null,
        createdAt: new Date().toISOString(),
        state: "sending",
      };
      setPendingMessages((prev) => [...prev, pending]);
      return submitMessageWithClientId(clientId, text, askAi, skill, attachments, true);
    },
    [submitMessageWithClientId],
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
        target.attachments,
        false,
      );
    },
    [pendingMessages, submitMessageWithClientId],
  );

  const stopAi = useCallback(
    async (messageId: string) => {
      setStoppingId(messageId);
      try {
        await api.stopAi(roomId, messageId);
      } catch (err) {
        setStoppingId((cur) => (cur === messageId ? null : cur));
        if (isApiError(err) && err.status === 401) {
          handleUnauthenticated(true);
        }
      }
    },
    [handleUnauthenticated, roomId],
  );

  const retryAi = useCallback(
    async (messageId: string): Promise<ApiError | null> => {
      try {
        const res = await api.retryAi(roomId, messageId);
        if (!mountedRef.current) return null;
        setMessages((prev) => upsertMessage(prev, res.aiMessage));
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
    [handleUnauthenticated, refreshMe, reportGlobalQuotaExhausted, roomId],
  );

  const renameRoom = useCallback(
    async (name: string) => {
      const res = await api.renameRoom(roomId, name);
      if (!mountedRef.current) return;
      setRoom(res.room);
      void refreshRooms();
    },
    [refreshRooms, roomId],
  );

  const setAutoOrganize = useCallback(
    async (enabled: boolean) => {
      const previous = autoRef.current;
      const optimistic = normalizeRoomAuto(
        {
          ...previous,
          enabled,
          status:
            !enabled && (previous.status === "pending" || previous.status === "working")
              ? "idle"
              : previous.status,
        },
        previous,
      );
      applyAutoState(optimistic);
      try {
        const res = await api.updateRoomAutoOrganize(roomId, enabled);
        if (!mountedRef.current) return;
        if (res?.room) {
          setRoom(res.room);
        }
        if (res?.auto !== undefined) {
          applyAutoState(normalizeRoomAuto(res.auto, optimistic));
        }
      } catch (err) {
        if (mountedRef.current) {
          applyAutoState(previous);
        }
        throw err;
      }
    },
    [applyAutoState, roomId],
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

  const streamingAiMessage = useMemo(
    () => messages.find((m) => m.kind === "ai" && m.status === "streaming") ?? null,
    [messages],
  );

  return {
    loading,
    loadError,
    room,
    role,
    auto,
    autoPreview,
    autoNoChangeNotice,
    failedAutoMessageIds,
    members,
    messages,
    pendingMessages,
    hasMore,
    loadingMore,
    revoked,
    connectionStatus,
    stoppingId,
    streamingAiMessage,
    reload: loadRoom,
    loadOlderMessages,
    sendMessage,
    retryPendingMessage,
    stopAi,
    retryAi,
    renameRoom,
    setAutoOrganize,
    changeMemberRole,
    removeMember,
    leaveRoom,
  };
}

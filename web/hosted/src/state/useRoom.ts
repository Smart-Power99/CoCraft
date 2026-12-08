import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api } from "../api/client";
import {
  DEFAULT_ROOM_AUTO,
  isApiError,
  normalizeAutoDone,
  normalizeAutoPreview,
  normalizeRoomAuto,
  ApiError,
  type AutoDoneEvent,
  type AutoPreview,
  type ChatBranch,
  type FeedbackVote,
  type LiveWorkEdit,
  type PendingAttachment,
  type Member,
  type Message,
  type PendingMessage,
  type ReasoningEffort,
  type Role,
  type RoomAuto,
  type RoomDetail,
  type RoomSnapshotResponse,
  type RunSnapshot,
  type RunTask,
} from "../api/types";
import { generateClientId } from "../lib/id";
import { navigate } from "../lib/router";
import { aiMention, formatErrorMessage } from "../lib/validation";
import { useApp } from "./AppContext";
import { upsertMessage, mergeOlderMessages } from "./message-projection";
import { runIsTerminal, watchRun } from "./run-stream";

/** 房间并发设置在接口响应的顶层，合进房间详情里一起保存。 */
function withAiSettings(
  room: RoomDetail,
  settings: { aiConcurrency?: number; aiConcurrencyMax?: number },
): RoomDetail {
  return {
    ...room,
    ...(settings.aiConcurrency !== undefined && { aiConcurrency: settings.aiConcurrency }),
    ...(settings.aiConcurrencyMax !== undefined && { aiConcurrencyMax: settings.aiConcurrencyMax }),
  };
}

export type ConnectionStatus = "connected" | "reconnecting" | "reconnected";

export type AutoNoticeState = {
  id: number;
  fading: boolean;
};

export type AutoDoneSignal = AutoDoneEvent & {
  seq: number;
};

export type UndoAutoResult =
  | { ok: true }
  | { ok: false; conflict?: boolean; error: string };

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
  const [auto, setAuto] = useState<RoomAuto>(DEFAULT_ROOM_AUTO);
  const [autoPreview, setAutoPreview] = useState<AutoPreview | null>(null);
  const [autoNoChangeNotice, setAutoNoChangeNotice] = useState<AutoNoticeState | null>(null);
  const [autoFailedNotice, setAutoFailedNotice] = useState<AutoNoticeState | null>(null);
  const [failedAutoMessageIds, setFailedAutoMessageIds] = useState<Set<string>>(() => new Set());
  const [lastAutoDone, setLastAutoDone] = useState<AutoDoneSignal | null>(null);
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
  const [stopError, setStopError] = useState<string | null>(null);
  const [branchRevision, setBranchRevision] = useState<number>();

  const [runApi, setRunApi] = useState(false);
  const [activeRuns, setActiveRuns] = useState<RunTask[]>([]);
  const runApiRef = useRef(false);
  const runSeeds = useRef(new Map<string, RunSnapshot>());
  const taskRevisions = useRef(new Map<string, number>());
  const runSnapshotRevision = useRef(0);
  const esRef = useRef<EventSource | null>(null);
  const lastRevRef = useRef(0);
  const roomEventSeq = useRef<number | undefined>(undefined);
  const modelBranchRef = useRef<number | undefined>(undefined);
  const roomIdRef = useRef(roomId);
  const pendingAttachmentsRef = useRef<Map<string, PendingAttachment[]>>(new Map());
  const roomRef = useRef<RoomDetail | null>(null);
  const autoRef = useRef<RoomAuto>(DEFAULT_ROOM_AUTO);
  const roundHadPlaceholderRef = useRef(false);
  const noChangeSeqRef = useRef(0);
  const noChangeFadeTimerRef = useRef<number | null>(null);
  const noChangeClearTimerRef = useRef<number | null>(null);
  const failedNoticeSeqRef = useRef(0);
  const failedNoticeFadeTimerRef = useRef<number | null>(null);
  const failedNoticeClearTimerRef = useRef<number | null>(null);
  const failedAutoTimersRef = useRef<Map<string, number>>(new Map());
  const autoDoneSeqRef = useRef(0);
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
  autoRef.current = auto;
  meRef.current = me;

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

  const clearFailedNoticeTimers = useCallback(() => {
    if (failedNoticeFadeTimerRef.current !== null) {
      window.clearTimeout(failedNoticeFadeTimerRef.current);
      failedNoticeFadeTimerRef.current = null;
    }
    if (failedNoticeClearTimerRef.current !== null) {
      window.clearTimeout(failedNoticeClearTimerRef.current);
      failedNoticeClearTimerRef.current = null;
    }
  }, []);

  const clearFailedNotice = useCallback(() => {
    clearFailedNoticeTimers();
    setAutoFailedNotice(null);
  }, [clearFailedNoticeTimers]);

  const showFailedNotice = useCallback(() => {
    clearFailedNoticeTimers();
    const id = ++failedNoticeSeqRef.current;
    setAutoFailedNotice({ id, fading: false });
    const reduceMotion =
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    failedNoticeFadeTimerRef.current = window.setTimeout(() => {
      failedNoticeFadeTimerRef.current = null;
      if (!mountedRef.current || failedNoticeSeqRef.current !== id) return;
      if (reduceMotion) {
        setAutoFailedNotice(null);
        return;
      }
      setAutoFailedNotice((prev) => (prev && prev.id === id ? { ...prev, fading: true } : prev));
      failedNoticeClearTimerRef.current = window.setTimeout(() => {
        failedNoticeClearTimerRef.current = null;
        if (!mountedRef.current || failedNoticeSeqRef.current !== id) return;
        setAutoFailedNotice((prev) => (prev && prev.id === id ? null : prev));
      }, 360);
    }, 4500);
  }, [clearFailedNoticeTimers]);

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
      }, 15_000);
      failedAutoTimersRef.current.set(id, timer);
    }
  }, []);

  const applyAutoState = useCallback(
    (next: RoomAuto) => {
      autoRef.current = next;
      setAuto(next);
      if (next.status === "pending" || next.status === "working") {
        clearNoChangeNotice();
        clearFailedNotice();
        if (next.messageIds.length > 0) {
          clearFailedAutoMessages(next.messageIds);
        }
        if (next.likely || next.phase === "writing") {
          roundHadPlaceholderRef.current = true;
        }
      } else {
        setAutoPreview(null);
      }
    },
    [clearFailedAutoMessages, clearFailedNotice, clearNoChangeNotice],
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
      setActiveRuns([]);
      runSeeds.current.clear();
      setPendingMessages([]);
      setConnStatus("connected");
      void refreshRooms();
    },
    [clearTimers, closeStream, refreshRooms, setConnStatus],
  );

  const syncRunTasks = useCallback((snapshot: RoomSnapshotResponse) => {
    if (snapshot.rev < lastRevRef.current) return;
    runApiRef.current = snapshot.runApi === true;
    setRunApi(runApiRef.current);
    const runs = snapshot.activeRuns ?? [];
    runSeeds.current = new Map(runs.map(run => [run.runId, run]));
    taskRevisions.current.clear();
    runSnapshotRevision.current = snapshot.rev;
    setActiveRuns(runs);
  }, []);

  const trackRunTask = useCallback((message: Message) => {
    const runId = message.data?.runId;
    const messageId = message.replyTo;
    const status = message.data?.runStatus;
    if (!runId || !messageId || !status || !runApiRef.current) return;
    if (message.rev <= (taskRevisions.current.get(runId) ?? runSnapshotRevision.current)) return;
    if (message.status !== "streaming") runSeeds.current.delete(runId);
    taskRevisions.current.set(runId, message.rev);
    const task = { runId, messageId, aiMessageId: message.id, status, messageRevision: message.rev };
    setActiveRuns(previous => {
      if (message.status !== "streaming") return previous.filter(run => run.runId !== runId);
      // Terminal Run status can arrive before the business reply is projected.
      const existing = previous.find(run => run.runId === runId);
      const next = runIsTerminal(status) && existing ? existing : { ...task, ...(existing?.toolProgress && { toolProgress: existing.toolProgress }) };
      return existing ? previous.map(run => run.runId === runId ? next : run) : [...previous, next];
    });
  }, []);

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
      syncRunTasks(snap);
      setRoom(withAiSettings(snap.room, snap));
      setRole(snap.role);
      setMembers(snap.members);
      if (snap.auto !== undefined) {
        applyAutoState(normalizeRoomAuto(snap.auto, autoRef.current));
      }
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
  }, [applyAutoState, enterRevoked, handleUnauthenticated, roomId, syncRunTasks]);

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
      if ((roomEventSeq.current === undefined) !== (snap.roomEventSeq === undefined)) {
        roomEventSeq.current = snap.roomEventSeq;
      }
      syncRunTasks(snap);
      setRoom(withAiSettings(snap.room, snap));
      setRole(snap.role);
      setMembers(snap.members);
      if (snap.auto !== undefined) {
        applyAutoState(normalizeRoomAuto(snap.auto, autoRef.current));
      }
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
  }, [applyAutoState, applyBranch, enterRevoked, handleUnauthenticated, roomId, scheduleReconnect, syncRunTasks]);

  const connectStream = useCallback(() => {
    if (revokedRef.current || !mountedRef.current) return;
    closeStream();

    const journal = roomEventSeq.current !== undefined;
    const after = roomEventSeq.current ?? lastRevRef.current;
    const url = `/api/rooms/${encodeURIComponent(roomId)}/events?after=${after}${journal ? "&cursor=room" : ""}${roomRef.current?.privateChat ? "" : "&workEdits=1"}`;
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

    function applyMessage(msg: Message, eventRev = msg.rev) {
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
      trackRunTask(msg);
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
        } else if (
          msg.event === "work.auto" ||
          msg.event === "work.auto.undone" ||
          msg.event === "work.adopted" ||
          msg.event === "work.unadopted" ||
          msg.event === "room.goal_changed" ||
          msg.event === "task.created" ||
          msg.event === "task.changed" ||
          msg.event === "task.linked" ||
          msg.event === "work.submitted" ||
          msg.event === "artifact.created" ||
          msg.event === "artifact.updated"
        ) {
          setContentRevision((revision) => Math.max(revision + 1, msg.rev));
          if (msg.event === "work.auto") {
            setAutoPreview(null);
            const rawSources = msg.auto?.sourceMessages ?? msg.data?.sourceMessages;
            if (Array.isArray(rawSources)) {
              const ids = rawSources.filter((item): item is string => typeof item === "string" && item.length > 0);
              clearFailedAutoMessages(ids);
            }
          }
        }
      }

      scheduleRefreshRooms();
    }

    function resetRoom() {
      if (esRef.current !== es || !mountedRef.current) return;
      closeStream();
      void loadRoomRef.current();
    }

    if (journal) es.addEventListener("room-event", event => {
      if (esRef.current !== es || !mountedRef.current) return;
      const last = roomEventSeq.current;
      const id = Number(event.lastEventId);
      try {
        const frame: {
          roomId: string;
          seq: number;
          message?: Message;
          output?: { id: string; text: string };
          contentRev?: number;
          activeRuns?: RunSnapshot[];
          auto?: unknown;
        } = JSON.parse(event.data);
        if (last === undefined || !Number.isSafeInteger(id) || id !== frame.seq || frame.roomId !== roomId
          || (frame.message && frame.message.roomId !== roomId)) return resetRoom();
        if (id <= last) return;
        if (id !== last + 1) return resetRoom();
        roomEventSeq.current = id;
        if (frame.message) applyMessage(frame.message);
        const { contentRev } = frame;
        if (contentRev !== undefined) {
          setContentRevision(revision => Math.max(revision + 1, contentRev));
          void refreshMe();
        }
        if (frame.activeRuns) setActiveRuns(frame.activeRuns);
        if (frame.auto !== undefined) applyAutoState(normalizeRoomAuto(frame.auto, autoRef.current));
        if (frame.output) {
          const { id, text } = frame.output;
          setMessages(previous => previous.map(message => message.id === id && message.status === "streaming"
            && text.length >= message.text.length ? { ...message, text } : message));
        }
      } catch { resetRoom(); }
    });
    else es.addEventListener("message", event => {
      if (esRef.current !== es || !mountedRef.current) return;
      try { applyMessage(JSON.parse(event.data), Number(event.lastEventId)); }
      catch { /* Ignore malformed legacy data. */ }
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

    es.addEventListener("auto", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const parsed: unknown = JSON.parse((event as MessageEvent<string>).data);
        applyAutoState(normalizeRoomAuto(parsed, autoRef.current));
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("auto.preview", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const parsed: unknown = JSON.parse((event as MessageEvent<string>).data);
        const preview = normalizeAutoPreview(parsed);
        if (preview) {
          roundHadPlaceholderRef.current = true;
          setAutoPreview(preview);
        }
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("auto.done", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      try {
        const parsed: unknown = JSON.parse((event as MessageEvent<string>).data);
        const done = normalizeAutoDone(parsed);
        if (!done) return;
        setAutoPreview(null);
        const hadPlaceholder = roundHadPlaceholderRef.current;
        roundHadPlaceholderRef.current = false;
        if (done.outcome === "changed") {
          clearNoChangeNotice();
          clearFailedNotice();
          clearFailedAutoMessages(done.messageIds);
          setContentRevision((revision) => revision + 1);
          setLastAutoDone({ ...done, seq: ++autoDoneSeqRef.current });
          if (done.title) {
            announce(`CoCraft AI 已更新「${done.title}」`);
          }
        } else if (done.outcome === "no_change") {
          clearFailedAutoMessages(done.messageIds);
          if (hadPlaceholder) {
            showNoChangeNotice();
          }
        } else if (done.outcome === "failed") {
          markFailedAutoMessages(done.messageIds);
          if (hadPlaceholder) {
            showFailedNotice();
          }
        } else if (done.outcome === "cancelled") {
          clearNoChangeNotice();
          clearFailedNotice();
        }
      } catch { /* Ignore malformed event data. */ }
    });

    es.addEventListener("delta", (event) => {
      if (esRef.current !== es || !mountedRef.current) return;
      const msgEvent = event as MessageEvent<string>;
      let payload: { id: string; text: string; offset?: number };
      try {
        payload = JSON.parse(msgEvent.data) as { id: string; text: string; offset?: number };
      } catch {
        return;
      }
      if (!payload.id || typeof payload.text !== "string") return;
      setMessages((prev) =>
        prev.map((m) =>
          m.id === payload.id && m.status === "streaming"
            && !(runApiRef.current && roomRef.current?.privateChat && m.data?.runId)
            && (payload.offset === undefined || m.text.length >= payload.offset)
            ? { ...m, text: m.text + payload.text.slice(payload.offset === undefined ? 0 : m.text.length - payload.offset) }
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
            && m.status === "streaming"
            && payload.text.length >= m.text.length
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

    es.addEventListener("reset", resetRoom);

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
    applyBranch,
    clearFailedAutoMessages,
    clearFailedNotice,
    clearNoChangeNotice,
    closeStream,
    enterRevoked,
    markFailedAutoMessages,
    probeAfterClosed,
    refreshMe,
    roomId,
    scheduleRefreshRooms,
    setConnStatus,
    showFailedNotice,
    showNoChangeNotice,
    syncRoomMeta,
    trackRunTask,
  ]);

  connectStreamRef.current = connectStream;

  const loadRoom = useCallback(async () => {
    const gen = ++loadGenRef.current;
    closeStream();
    clearTimers();
    clearNoChangeNotice();
    clearFailedNotice();
    clearAllFailedAutoMessages();
    roundHadPlaceholderRef.current = false;
    revokedRef.current = false;
    leavingSelfRef.current = false;
    lastReportedReadSeqRef.current = 0;
    backoffIndexRef.current = 0;

    runApiRef.current = false;
    setRunApi(false);
    setActiveRuns([]);
    runSeeds.current.clear();
    taskRevisions.current.clear();
    runSnapshotRevision.current = 0;
    lastRevRef.current = 0;
    roomEventSeq.current = undefined;
    setLoading(true);
    setLoadError(null);
    setRevoked(null);
    setConnStatus("connected");
    setStoppingIds(new Set());
    setStopError(null);
    autoRef.current = DEFAULT_ROOM_AUTO;
    setAuto(DEFAULT_ROOM_AUTO);
    setAutoPreview(null);
    setLastAutoDone(null);

    try {
      const snap = await api.getRoom(roomId);
      if (!mountedRef.current || loadGenRef.current !== gen) return;
      syncRunTasks(snap);
      setRoom(withAiSettings(snap.room, snap));
      setRole(snap.role);
      setMembers(snap.members);
      if (snap.auto !== undefined) {
        applyAutoState(normalizeRoomAuto(snap.auto, DEFAULT_ROOM_AUTO));
      }
      const sorted = snap.messages.slice().sort((a, b) => a.seq - b.seq);
      setMessages(sorted);
      setPendingMessages([]);
      setHasMore(snap.hasMore);
      modelBranchRef.current = snap.branchRevision;
      setBranchRevision(snap.branchRevision);
      lastRevRef.current = snap.rev;
      roomEventSeq.current = snap.roomEventSeq;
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
    applyAutoState,
    clearAllFailedAutoMessages,
    clearFailedNotice,
    clearNoChangeNotice,
    clearTimers,
    closeStream,
    connectStream,
    enterRevoked,
    handleUnauthenticated,
    refreshRooms,
    roomId,
    setConnStatus,
    syncRunTasks,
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
      clearNoChangeTimers();
      clearFailedNoticeTimers();
      clearAllFailedAutoMessages();
      if (readDebounceTimerRef.current !== null) {
        window.clearTimeout(readDebounceTimerRef.current);
        readDebounceTimerRef.current = null;
      }
    };
  }, [
    announce,
    clearAllFailedAutoMessages,
    clearFailedNoticeTimers,
    clearNoChangeTimers,
    clearTimers,
    closeStream,
    loadRoom,
    setConnStatus,
  ]);

  // Keep one authorized stream through suspension so tool decisions cannot be lost before resume.
  const watchedRunId = (activeRuns.find(run => run.status === "RUNNING" || run.status === "CANCELLING")
    ?? activeRuns.find(run => run.status !== "SUSPENDED") ?? activeRuns[0])?.runId;
  useEffect(() => {
    if (!runApi || !room?.privateChat || !watchedRunId || loading || revoked) return;
    const seed = runSeeds.current.get(watchedRunId);
    runSeeds.current.delete(watchedRunId);
    let terminalTimer: number | undefined;
    let lastRunText: string | undefined;
    let lastTools: RunSnapshot["toolProgress"];
    function unauthorized(status: number) {
      if (status === 401) handleUnauthenticated(true);
      else void probeAfterClosed();
    }
    async function settle(run: RunSnapshot, signal: AbortSignal) {
      try {
        const { message } = await api.getRoomMessage(roomId, run.aiMessageId, signal);
        if (signal.aborted) return;
        if (message.status !== "streaming") {
          setMessages(previous => previous.some(item => item.id === message.id)
            ? upsertMessage(previous, message, modelBranchRef.current !== undefined) : previous);
          trackRunTask(message);
          setStoppingIds(previous => new Set([...previous].filter(id => id !== message.id)));
          return;
        }
      } catch (error) {
        if (signal.aborted) return;
        if (isApiError(error) && [401, 403, 404].includes(error.status)) {
          unauthorized(error.status);
          return;
        }
      }
      terminalTimer = window.setTimeout(() => void settle(run, signal), 800);
    }
    const stop = watchRun(watchedRunId, seed, {
      update(run) {
        if (run.toolProgress !== lastTools) {
          lastTools = run.toolProgress;
          setActiveRuns(previous => previous.map(task => task.runId === run.runId ? { ...task, toolProgress: run.toolProgress } : task));
        }
        if (run.text === lastRunText) return;
        const recovering = lastRunText === undefined;
        lastRunText = run.text;
        setMessages(previous => previous.map(message =>
          message.id === run.aiMessageId && message.status === "streaming"
            && (!recovering || run.text.length >= message.text.length)
            ? { ...message, text: run.text } : message,
        ));
      },
      terminal: (run, signal) => void settle(run, signal),
      unauthorized,
    });
    return () => {
      stop();
      window.clearTimeout(terminalTimer);
    };
  }, [handleUnauthenticated, loading, probeAfterClosed, revoked, room?.privateChat, roomId, runApi, trackRunTask, watchedRunId]);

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
      baseVersionId?: string,
      quotedVersionId?: string,
    ): Promise<SendResult> => {
      const targetRoomId = roomId;
      const attachmentIds = attachments.map((item) => item.id);
      try {
        const input = {
          clientId,
          text,
          attachments: attachmentIds.length > 0 ? attachmentIds : undefined,
          askAi: askAi || undefined,
          skill: askAi ? (skill ?? undefined) : undefined,
          reasoningEffort,
          parentId,
          baseVersionId,
          quotedVersionId,
        };
        const res = runApiRef.current && (roomRef.current?.privateChat ||
          aiMention.test(text))
          ? await api.submitRun(targetRoomId, input) : await api.postRoomMessage(targetRoomId, input);
        releasePendingPreviews(clientId, true);
        if (!mountedRef.current || roomIdRef.current !== targetRoomId) {
          return { ok: true };
        }
        if (res.aiMessage) trackRunTask(res.aiMessage);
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
      trackRunTask,
    ],
  );

  const sendMessage = useCallback(
    async (
      text: string,
      askAi: boolean,
      skill: string | null,
      reasoningEffort?: ReasoningEffort,
      attachments: PendingAttachment[] = [],
      baseVersionId?: string,
      quotedVersionId?: string,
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
        baseVersionId,
        quotedVersionId,
        createdAt: new Date().toISOString(),
        state: "sending",
      };
      setPendingMessages((prev) => [...prev, pending]);
      return submitMessageWithClientId(clientId, text, askAi, skill, reasoningEffort, parentId, attachments, false, baseVersionId, quotedVersionId);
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
        false,
        target.baseVersionId,
        target.quotedVersionId,
      );
    },
    [pendingMessages, submitMessageWithClientId],
  );

  const stopAi = useCallback(
    async (messageId: string) => {
      setStopError(null);
      setStoppingIds((cur) => new Set([...cur, messageId]));
      try {
        const task = activeRuns.find(run => run.aiMessageId === messageId);
        if (task && ["CREATED", "QUEUED", "SUSPENDED"].includes(task.status)) await api.cancelRun(task.runId);
        else {
          try { await api.stopAi(roomId, messageId); }
          catch (error) {
            if (!task || !isApiError(error) || error.code !== "not_streaming") throw error;
            await api.cancelRun(task.runId);
          }
        }
      } catch (err) {
        setStopError(formatErrorMessage(err, "停止请求未确认，请重试停止。"));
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
    [activeRuns, handleUnauthenticated, roomId],
  );

  const retryAi = useCallback(
    async (messageId: string, operation: "retry" | "regenerate" = "retry"): Promise<ApiError | null> => {
      try {
        const res = await api.retryAi(roomId, messageId, operation);
        if (!mountedRef.current) return null;
        trackRunTask(res.aiMessage);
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
        return new ApiError(0, "network_error", "重试请求未确认，请检查连接后再试。");
      }
    },
    [applyBranch, handleUnauthenticated, refreshMe, reportGlobalQuotaExhausted, roomId, trackRunTask],
  );

  const selectReply = useCallback(async (messageId: string, kind: "reply" | "question" = "reply") => {
    const branch = kind === "question" ? await api.selectQuestion(roomId, messageId) : await api.selectReply(roomId, messageId);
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

  const editQuestion = useCallback(async (message: Message, text: string, clientId: string, parentId: string | null) => {
    try {
      const result = await api.submitRun(roomId, {
        clientId, text, parentId, editMessageId: message.id, skill: message.skill ?? undefined,
        reasoningEffort: message.data?.reasoningEffort,
      });
      if (!mountedRef.current || roomIdRef.current !== roomId) return;
      trackRunTask(result.aiMessage);
      if (result.branch) applyBranch(result.branch);
    } catch (error) {
      if (isApiError(error) && error.status === 401) handleUnauthenticated(true);
      throw error;
    }
  }, [applyBranch, handleUnauthenticated, roomId, trackRunTask]);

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
      setRoom((prev) => (prev ? { ...prev, ...res.room } : res.room));
      void refreshRooms();
    },
    [refreshRooms, roomId],
  );

  const setAutoEnabled = useCallback(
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
        const res = await api.setAuto(roomId, enabled);
        if (!mountedRef.current) return;
        applyAutoState(normalizeRoomAuto(res, optimistic));
      } catch (err) {
        if (mountedRef.current) {
          applyAutoState(previous);
          if (isApiError(err) && err.status === 401) {
            handleUnauthenticated(true);
          }
        }
        throw err;
      }
    },
    [applyAutoState, handleUnauthenticated, roomId],
  );

  const undoAutoVersion = useCallback(
    async (versionId: string): Promise<UndoAutoResult> => {
      try {
        await api.undoAuto(roomId, versionId);
        if (mountedRef.current) {
          setContentRevision((revision) => revision + 1);
          announce("已撤回 AI 总结");
        }
        return { ok: true };
      } catch (err) {
        if (isApiError(err)) {
          if (err.status === 401) {
            handleUnauthenticated(true);
          }
          if (err.status === 409 || err.code === "conflict") {
            return {
              ok: false,
              conflict: true,
              error: err.message?.trim() || "这一版之后已经有新的改动",
            };
          }
          return { ok: false, error: formatErrorMessage(err) };
        }
        return { ok: false, error: "撤回失败，请稍后再试。" };
      }
    },
    [announce, handleUnauthenticated, roomId],
  );

  const updateRoomConcurrency = useCallback(
    async (aiConcurrency: number) => {
      const res = await api.updateRoom(roomId, { aiConcurrency });
      if (!mountedRef.current) return;
      setRoom((prev) => withAiSettings(res.room, { aiConcurrency: res.aiConcurrency ?? aiConcurrency, aiConcurrencyMax: res.aiConcurrencyMax ?? prev?.aiConcurrencyMax }));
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

  const runTasks = useMemo(() => {
    if (!activeRuns.length) return [];
    const questions = new Map(messages.filter(message => message.kind === "user").map(message => [message.id, message.text]));
    return activeRuns.map(run => ({ ...run, question: questions.get(run.messageId) ?? run.question }));
  }, [activeRuns, messages]);

  return {
    loading,
    loadError,
    room,
    role,
    auto,
    autoPreview,
    autoNoChangeNotice,
    autoFailedNotice,
    failedAutoMessageIds,
    lastAutoDone,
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
    stopError,
    streamingAiMessages,
    activeRuns: runTasks,
    runApi,
    editQuestion,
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
    setAutoEnabled,
    undoAutoVersion,
    updateRoomConcurrency,
    changeMemberRole,
    removeMember,
    leaveRoom,
  };
}

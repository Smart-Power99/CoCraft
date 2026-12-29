import { ChatDoodleBackdrop } from "../vendor/open-vetta/ChatDoodleBackdrop.tsx";
import { HomeSky } from "./components/HomeSky.tsx";
import { WorkspaceNav } from "./components/WorkspaceNav.tsx";
import { ThreadFinder } from "./components/ThreadFinder.tsx";
import { SelectionActions } from "./components/SelectionActions.tsx";
import { quoteMessage } from "./lib/thread.ts";
import { useSessionList } from "./lib/useSessionList.ts";
import { fileSeries, fileReference } from "./components/fileSeries.ts";
import type { CanvasSource } from "./rooms/canvas-share.ts";
import { CommandPicker } from "./components/CommandPicker.tsx";
import { TeamDeck } from "./components/TeamDeck.tsx";
import { recipes, type Recipe } from "./components/recipes.ts";
import { groups } from "./components/skill-selection.ts";
import { matchesGroup } from "./components/composition.ts";
import { RoomStart, type StartContext } from "./rooms/RoomStart.tsx";
import { afterDelivery, restoreSupplement } from "./lib/chat-drafts.ts";
import { generateClientId } from "./lib/id.ts";
import { TeamBar } from "./components/TeamBar.tsx";
import { Agents } from "./components/Agents.tsx";
import {
  consolidate,
  presetFor,
  agentLabel,
  type AgentProfile,
  agentBody,
  agentMention,
} from "@cocraft/protocol";
import { preferenceKey, readPreferences, savePreferences } from "./components/ContextPanel.tsx";
import { forRun, canExpand, expandQuery, type Preferences } from "./lib/memory.ts";

import { PreviewPane } from "./components/PreviewPane.tsx";
import {
  OpenPreview,
  RegisterArtifact,
  WorkEdits,
  useArtifactWorkspace,
  type Preview,
} from "./components/preview.ts";
import { latestTasks } from "./components/TaskList.tsx";
import {
  fileHistory,
  type ApprovalMode,
  isSessionImage,
  sessionFilesPerMessage,
} from "@cocraft/protocol";
import type {
  SessionFile,
  RunEvent,
  SkillId,
  SkillSummary,
  ThinkingLevel,
} from "@cocraft/protocol";
import { Tooltip } from "@base-ui/react/tooltip";
import { Target, X, ArrowDown } from "lucide-react";
import { createPortal, flushSync } from "react-dom";
import {
  useImperativeHandle,
  useSyncExternalStore,
  type Ref,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  api,
  request,
  sendJson,
  ApiRequestError,
  availableThinkingLevels,
  describeError,
  followRun,
  sessionFileUrl,
  type ModelCatalog,
} from "./api.ts";
import { FileBrowser } from "./components/FileBrowser.tsx";
import { SessionDocuments } from "./components/SessionDocuments.tsx";
import { appendPrompt, HomeIntro, Starters } from "./components/Home.tsx";
import {
  Composer,
  readDraftFiles,
  type AttachmentUpload,
  type DraftFile,
} from "./components/Composer.tsx";
import { Header, type SettingsTab, type ThemeChoice } from "./components/Header.tsx";

import type { LeiBoxComposerHandle } from "./components/leibox/LeiBoxComposer.tsx";
import { AssistantMessage, UserBubble } from "./components/MessageItem.tsx";
import { ProjectContext } from "./components/ProjectPanel.tsx";
import { SessionDrawer } from "./components/SessionDrawer.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import {
  hasFinalReply,
  errorMessage,
  applyEvent,
  enqueueSupplement,
  splitInput,
  composeInput,
  emptyReply,
  isLive,
  turnsFromMessages,
  type AssistantTurn,
  type Turn,
  type UserTurn,
} from "./conversation.ts";
import { useAccount, type GuestDraft } from "./Account.tsx";
import { cx, toast, Toasts, useMedia } from "./ui.tsx";

/* ---------- Small persistence helpers (per-viewer conveniences only) ---------- */

function readPref(key: string): string | null {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePref(key: string, value: string | null) {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage blocked: the preference just is not remembered.
  }
}

const HOME = import.meta.env.BASE_URL;
const SESSION_ID = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const sessionFromPath = () => {
  const path = location.pathname.slice(HOME.length);
  const id = path.startsWith("c/")
    ? path.slice(2).replace(/\/$/, "")
    : new URLSearchParams(location.search).get("session");
  return id && SESSION_ID.test(id) ? id : null;
};

/** Run a DOM-changing update inside a view transition when the browser supports it. */
function transition(update: () => void) {
  const reduce = matchMedia("(prefers-reduced-motion: reduce)").matches;
  if (!document.startViewTransition || reduce) return update();
  const animation = document.startViewTransition(() => flushSync(update));
  // Replacing an animation rejects ready even when its DOM update succeeds.
  void animation.ready.catch((error: unknown) => {
    if (!(error instanceof DOMException && error.name === "AbortError")) console.warn(error);
  });
  return animation.updateCallbackDone;
}

/* ---------- Theme ---------- */

function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    const saved = readPref("cocraft.theme");
    return saved === "light" || saved === "dark" || saved === "graphite" ? saved : "system";
  });
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const dark = choice === "dark" || ((choice === "system" || choice === "graphite") && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    root.classList.toggle("graphite", choice === "graphite");
    root.dataset.theme = dark ? "dark" : "light";
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", getComputedStyle(root).getPropertyValue("--bg").trim());
  }, [dark, choice]);
  const change = useCallback((next: ThemeChoice) => {
    setChoice(next);
    writePref("cocraft.theme", next === "system" ? null : next);
  }, []);
  return [choice, change] as const;
}

/* ---------- Stick-to-bottom scrolling ---------- */

function useStickToBottom(active: boolean) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const [away, setAway] = useState(false);

  useEffect(() => {
    const element = scroller.current;
    const inner = content.current;
    if (!active || !element || !inner) return;
    const distance = () => element.scrollHeight - element.scrollTop - element.clientHeight;
    let lastTop = element.scrollTop;
    const onScroll = () => {
      // More output can arrive between scrolling to the bottom and receiving the scroll event.
      if (distance() < 48) stick.current = true;
      else if (element.scrollTop < lastTop) stick.current = false;
      lastTop = element.scrollTop;
      setAway(!stick.current);
    };
    // Expanding a disclosure is a reading action. Let it grow below the clicked row.
    const onInspect = (event: MouseEvent) => {
      if (!(event.target instanceof Element)) return;
      const control = event.target.closest(".process-row[aria-expanded], .process-filter");
      if (control)
        stick.current = control.getAttribute("aria-expanded") === "true" && distance() < 48;
    };
    const observer = new ResizeObserver(() => {
      if (stick.current) element.scrollTop = element.scrollHeight;
      setAway(distance() >= 48);
    });
    element.addEventListener("click", onInspect, true);
    element.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(inner);
    observer.observe(element);
    return () => {
      element.removeEventListener("click", onInspect, true);
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [active]);

  const toBottom = useCallback((smooth = true) => {
    const element = scroller.current;
    if (!element) return;
    stick.current = true;
    const animate = smooth && !window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    element.scrollTo({ top: element.scrollHeight, behavior: animate ? "smooth" : "instant" });
  }, []);

  return { scroller, content, away, toBottom };
}

/* ---------- App ---------- */

type Load = "idle" | "loading" | "missing" | "error";

export type RoomChatHandle = { insert: (text: string, file?: File) => void };
type RoomChat = {
  start: StartContext;
  working: (busy: boolean) => void;
  fileRevision: number;
  storageKey: string;
  expanded: boolean;
  expand: () => void;
  insertRef: Ref<RoomChatHandle>;
  findSlot: HTMLElement | null;
  pin: (text: string) => void;
  shareFile: (session: string, file: string, onPublished?: () => void) => void;
  shareWork: (item: CanvasSource) => void;
  onFiles: (value: { sessionId: string; files: SessionFile[] } | undefined) => void;
};
function PreviewScope({
  children,
  open,
  register,
  edits,
}: {
  children: React.ReactNode;
  open: (item: Preview) => void;
  register: ReturnType<typeof useArtifactWorkspace>["register"];
  edits: ReturnType<typeof useArtifactWorkspace>["drafts"];
}) {
  return (
    <OpenPreview.Provider value={open}>
      <RegisterArtifact.Provider value={register}>
        <WorkEdits.Provider value={edits}>{children}</WorkEdits.Provider>
      </RegisterArtifact.Provider>
    </OpenPreview.Provider>
  );
}
export function App({
  initialDraft,
  room,
  directory,
}: {
  initialDraft: GuestDraft;
  room?: RoomChat;
  directory?: React.ReactNode;
}) {
  const { user, drafts } = useAccount();
  const [theme, setTheme] = useTheme();
  const isDesktop = useMedia("(min-width: 768px) and (hover: hover)");

  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [modelKey, setModelKey] = useState<string>(() => readPref("cocraft.model") ?? "");
  const [effort, setEffort] = useState<ThinkingLevel | "">("");
  // A room keeps its own conversation without replacing the shared room URL.
  const roomKey = room?.storageKey;
  const roomSession = useRef<string | null>(null);
  const [legacyRoomSession] = useState(() => (roomKey ? readPref(roomKey) : null));
  const [sessionId, setSessionId] = useState<string | null>(() =>
    roomKey ? (legacyRoomSession ?? room?.start.space.sessionId ?? null) : sessionFromPath(),
  );
  const scope = roomKey ?? user.id;
  const roomId = room?.start.space.id;
  const linked = room?.start.space.sessionId;
  useEffect(() => {
    if (!roomId || !roomKey || linked || !sessionId || legacyRoomSession !== sessionId) return;
    // Old clients kept this association only in the browser. Never infer it from titles.
    const controller = new AbortController();
    request<{ id: string }>("/rooms/" + roomId + "/session", {
      ...sendJson("POST", { previous: sessionId }),
      signal: controller.signal,
    }).catch((err) => {
      if (!controller.signal.aborted) toast("error", "房间会话关联失败，" + describeError(err));
    });
    return () => controller.abort();
  }, [roomId, roomKey, linked, sessionId, legacyRoomSession]);
  const restored = drafts.get(scope, sessionId);
  const [text, setText] = useState(restored?.text ?? initialDraft.text);
  const [picked, setPicked] = useState<AgentProfile | undefined>(restored?.picked);
  const [composition, remember] = useState(restored?.composition);
  const mentioned = agentMention(text);
  const bound = picked && agentLabel(picked) === mentioned ? picked : undefined;
  const effectiveKey = bound?.model ?? modelKey;
  const selectedProfile = catalog?.profiles.find((profile) => profile.key === effectiveKey);
  const effortOptions = availableThinkingLevels(selectedProfile);
  const defaultEffort = selectedProfile?.defaults.thinkingLevel;
  const activeEffort =
    effort && effortOptions.includes(effort)
      ? effort
      : defaultEffort && effortOptions.includes(defaultEffort)
        ? defaultEffort
        : effortOptions[0];
  const [skills, setSkills] = useState<SkillSummary[] | null>(null);
  const [skillsError, setSkillsError] = useState<string | null>(null);
  const [recallReport, reportMemory] = useState<{ id: string; memory: string }>();
  const [preferences, setPreferences] = useState(() => readPreferences(scope));
  useEffect(() => {
    const sync = (event: StorageEvent) => {
      if (event.key !== null && event.key !== preferenceKey(scope)) return;
      setPreferences(readPreferences(scope));
      reportMemory(undefined);
    };
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [scope]);
  const updatePreferences = useCallback(
    (next: Preferences) => {
      if (!savePreferences(scope, next)) return false;
      setPreferences(next);
      reportMemory(undefined);
      return true;
    },
    [scope],
  );
  const [chosenSkills, setChosenSkills] = useState<SkillId[]>(
    restored?.skills ?? initialDraft.skillIds,
  );

  const composed = !!composition && composition === JSON.stringify([mentioned, chosenSkills]);
  const {
    sessions,
    setSessions,
    sessionsError,
    retrySessions,
    loadSessions,
    loading: loadingSessions,
    hasMore,
  } = useSessionList(roomKey ? null : sessionId);
  const personalSessions = useMemo(() => {
    if (!sessions || roomKey) return sessions;
    const ids = new Set<string>();
    try {
      const prefix = "cc.room.ai." + user.id + ".";
      for (const key of Object.keys(localStorage)) {
        if (!key.startsWith(prefix) || key.slice(prefix.length).includes(".")) continue;
        const id = readPref(key);
        if (id) ids.add(id);
      }
    } catch {
      /* Server already separates linked conversations. */
    }
    return sessions.filter((s) => !ids.has(s.id));
  }, [sessions, roomKey, user.id]);
  const modeKey = "cocraft.approval." + user.id;
  const [preferred, setPreferred] = useState<"auto" | "ask">(() =>
    readPref(modeKey) === "ask" ? "ask" : "auto",
  );
  const [full, setFull] = useState(false);
  const approvalMode: ApprovalMode = full ? "full" : preferred;
  function chooseApproval(mode: ApprovalMode) {
    setFull(mode === "full");
    if (mode !== "full") {
      setPreferred(mode);
      writePref(modeKey, mode);
    }
  }
  useLayoutEffect(() => {
    roomSession.current = sessionId;
  }, [sessionId]);
  const currentSession = useCallback(
    () => (roomKey ? roomSession.current : sessionFromPath()),
    [roomKey],
  );
  useEffect(() => setFull(false), [sessionId]);
  const [noTools, setNoTools] = useState(restored?.noTools ?? false);
  const [plan, setPlan] = useState(false);
  const [goal, setGoal] = useState("");
  const [budget, setBudget] = useState("");
  const [editingGoal, setEditingGoal] = useState<string | null>(null);
  useLayoutEffect(() => {
    setEditingGoal(null);
    const home = !sessionId ? drafts.get(scope, null)?.home : undefined;
    setPlan(sessionId ? readPref("cocraft.plan." + sessionId) === "on" : (home?.plan ?? false));
    setBudget(
      sessionId ? (readPref("cocraft.goalBudget." + sessionId) ?? "") : (home?.budget ?? ""),
    );
    setGoal(sessionId ? (readPref("cocraft.goal." + sessionId) ?? "") : (home?.goal ?? ""));
  }, [sessionId, scope, drafts]);
  function changePlan(value: boolean) {
    setPlan(value);
    if (sessionId) writePref("cocraft.plan." + sessionId, value ? "on" : null);
  }
  function changeGoal(value: string, limit = "") {
    setBudget(limit);
    if (sessionId) writePref("cocraft.goalBudget." + sessionId, limit || null);
    setGoal(value);
    setEditingGoal(null);
    if (sessionId) writePref("cocraft.goal." + sessionId, value || null);
    requestAnimationFrame(() => composer.current?.focus());
  }
  const [turns, setTurns] = useState<Turn[]>([]);
  const [load, setLoad] = useState<Load>("idle");
  const [loadRevision, reload] = useState(0);
  const [loadError, setLoadError] = useState("");

  const [files, setFiles] = useState<DraftFile[]>(restored?.files ?? []);
  const [preparing, setPreparing] = useState("");
  const [browse, setBrowse] = useState(false);
  const forkTarget = useRef<{ key: string; to: string } | null>(null);
  const workspace = useArtifactWorkspace(drafts.sourceDrafts(scope, sessionId));
  const [preview, setPreview] = useState<Preview>();
  const [completedTool, setCompletedTool] = useState<{ runId: string }>();
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    setPreview(undefined);
    setBrowse(false);
    setCompletedTool(undefined);
  }, [sessionId]);
  const [attachmentUpload, setAttachmentUpload] = useState<AttachmentUpload>();
  const [fileError, setFileError] = useState<{ sessionId: string; message: string }>();
  const [artifacts, setArtifacts] = useState<{ sessionId: string; files: SessionFile[] }>();
  const admitting = useRef(false);
  const [drawer, setDrawer] = useState(false);
  const [historyView, chooseHistory] = useState<"recent" | "projects">("recent");
  const [navOpen, showNav] = useState(false);
  const historyVisible = drawer || navOpen;
  const [findSlot, setFindSlot] = useState<HTMLSpanElement | null>(null);
  const [settings, setSettings] = useState<SettingsTab | "mcp" | null>(null);

  const composer = useRef<LeiBoxComposerHandle>(null);
  const following = useRef<{ runId: string; close: () => void } | null>(null);
  const skipLoad = useRef<string | null>(null);
  const queue = useRef<RunEvent[]>([]);
  const frame = useRef(0);

  const empty = !room && !sessionId && turns.length === 0;
  const roomStart = !!room && turns.length === 0;
  const { scroller, content, away, toBottom } = useStickToBottom(!empty && !roomStart);
  const live = turns.find(
    (turn): turn is AssistantTurn => turn.kind === "assistant" && isLive(turn),
  );

  const lastTurn = turns.at(-1);
  const lost = lastTurn?.kind === "assistant" && lastTurn.state === "lost";
  const receipt = useSyncExternalStore(drafts.subscribe, () => drafts.delivery(scope, sessionId));
  const pendingSend = receipt?.status === "sending";
  useLayoutEffect(() => {
    if (!receipt) return;
    const turn = turns.find(
      (t): t is AssistantTurn => t.kind === "assistant" && t.runId === receipt.runId,
    );
    const known = turn?.supplements?.some((input) => input.id === receipt.id);
    if (receipt.status !== "accepted") {
      if (known) drafts.finishDelivery(scope, sessionId, receipt);
      return;
    }
    if (turn && !known) {
      setTurns((current) =>
        current.map((t) =>
          t.kind === "assistant" && t.runId === receipt.runId
            ? enqueueSupplement(t, { id: receipt.id, text: receipt.text })
            : t,
        ),
      );
    }
    setText((value) => (value === receipt.original ? afterDelivery(value) : value));
    drafts.clearDelivery(scope, sessionId, receipt);
    if (turn) requestAnimationFrame(() => toBottom(false));
  }, [drafts, scope, sessionId, turns, receipt, toBottom]);

  /* ----- Catalog and sessions ----- */
  useEffect(() => {
    if (
      roomKey ||
      !historyVisible ||
      loadingSessions ||
      sessionsError ||
      !sessions?.some((s) => s.running && s.id !== sessionId)
    )
      return;
    const refresh = () => {
      if (!document.hidden) loadSessions();
    };
    const timer = setInterval(refresh, 8000);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [roomKey, historyVisible, loadingSessions, sessionsError, sessions, sessionId, loadSessions]);

  const guestModel = useRef(initialDraft.model);
  const loadCatalog = useCallback(() => {
    api
      .models()
      .then((next) => {
        setCatalog(next);
        setCatalogError(null);
        const requested = guestModel.current;
        guestModel.current = undefined;
        const matches = (p: ModelCatalog["profiles"][number]) =>
          p.name === requested?.name && p.provider === requested?.provider;
        const selected = requested
          ? (next.profiles.find((p, i) => i === requested.index && matches(p)) ??
            next.profiles.find(matches))
          : undefined;
        if (requested && !selected) toast("info", "所选模型已不可用，请重新选择。");
        setModelKey(
          (current) =>
            selected?.key ??
            (next.profiles.some((p) => p.key === current) ? current : next.default),
        );
      })
      .catch((error: unknown) => setCatalogError(describeError(error)));
  }, []);

  const loadSkills = useCallback(() => {
    setSkillsError(null);
    api
      .skills()
      .then(({ skills }) => {
        setSkills(skills);
        setChosenSkills((current) => current.filter((id) => skills.some((item) => item.id === id)));
      })
      .catch((error: unknown) => setSkillsError(describeError(error)));
  }, []);

  useEffect(() => {
    loadCatalog();
    loadSessions();
    loadSkills();
  }, [loadCatalog, loadSessions, loadSkills]);

  useEffect(() => {
    if (modelKey) writePref("cocraft.model", modelKey);
  }, [modelKey]);

  /* ----- Streaming ----- */

  const flush = useCallback(() => {
    frame.current = 0;
    const events = queue.current.splice(0);
    if (events.length === 0) return;
    const finished = events.some((event) => event.type === "run.completed");
    setTurns((current) =>
      current.map((turn) => {
        if (turn.kind !== "assistant") return turn;
        let next = turn;
        for (const event of events) if (event.runId === turn.runId) next = applyEvent(next, event);
        return next;
      }),
    );
    const done = events.findLast((event) => event.type === "tool.completed" && !event.data.isError);
    if (done) setCompletedTool({ runId: done.runId });
    if (finished) loadSessions();
  }, [loadSessions]);

  const follow = useCallback(
    (runId: string, after: number) => {
      following.current?.close();
      setReconnecting(false);
      setCompletedTool(undefined);
      const close = followRun(runId, after, {
        onConnection: setReconnecting,
        onEvent: (event) => {
          queue.current.push(event);
          frame.current ||= requestAnimationFrame(flush);
        },
        onLost: () => {
          setTurns((current) =>
            current.map((turn) =>
              turn.kind === "assistant" && turn.runId === runId && isLive(turn)
                ? { ...turn, state: "lost", stopping: false }
                : turn,
            ),
          );
        },
      });
      following.current = { runId, close };
    },
    [flush],
  );

  useEffect(() => () => following.current?.close(), []);

  /* ----- Routing ----- */

  useLayoutEffect(() => {
    // While an optimistic send is pending the original draft is still recoverable.
    if (preparing) return;
    drafts.save(scope, sessionId, {
      text,
      files,
      skills: chosenSkills,
      noTools,
      picked: bound,
      composition: composed ? composition : undefined,
      home: sessionId ? undefined : { plan, goal, budget },
    });
  }, [
    drafts,
    scope,
    sessionId,
    preparing,
    text,
    files,
    chosenSkills,
    noTools,
    bound,
    composed,
    composition,
    plan,
    goal,
    budget,
  ]);

  const switchSession = useCallback(
    (id: string | null) => {
      if (id === sessionId) return;
      const draft = drafts.get(scope, id);
      setText(draft?.text ?? "");
      setFiles(draft?.files ?? []);
      setPicked(draft?.picked);
      remember(draft?.composition);
      setChosenSkills(
        draft?.skills.filter((key) => !skills || skills.some((s) => s.id === key)) ?? [],
      );
      setNoTools(draft?.noTools ?? false);
      setAttachmentUpload(undefined);
      setSessionId(id);
    },
    [drafts, scope, sessionId, skills],
  );

  const navigate = useCallback(
    (id: string | null, creating = false) => {
      if (roomKey) {
        roomSession.current = id;
        writePref(roomKey, id);
      } else {
        const path = id ? HOME + "c/" + id : HOME;
        const leavingDirectory = location.hash === "#rooms";
        if (location.pathname + location.search !== path || leavingDirectory)
          history.pushState(null, "", path);
        if (leavingDirectory) window.dispatchEvent(new HashChangeEvent("hashchange"));
      }
      if (creating && id) {
        drafts.moveHome(scope, id);
        setSessionId(id);
      } else switchSession(id);
    },
    [roomKey, drafts, scope, switchSession],
  );

  useEffect(() => {
    if (roomKey) return;
    const onPop = () => switchSession(currentSession());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, [roomKey, currentSession, switchSession]);

  useEffect(() => {
    if (skipLoad.current && skipLoad.current === sessionId) {
      skipLoad.current = null;
      return;
    }
    following.current?.close();
    following.current = null;
    queue.current = [];
    if (!sessionId) {
      setTurns([]);
      setLoad("idle");
      return;
    }
    let cancelled = false;
    setTurns([]);
    setLoad("loading");
    void (async () => {
      try {
        const { messages, pending, running } = await api.messages(sessionId);
        let next = turnsFromMessages(messages, pending);
        const lastUser = next.findLast((turn): turn is UserTurn => turn.kind === "user");
        if (lastUser?.runId) {
          const run = await api.run(lastUser.runId);
          if (cancelled) return;
          // The reply can finish between the messages snapshot and the run lookup.
          if (running && run.status !== "running") {
            const latest = await api.messages(sessionId);
            next = turnsFromMessages(latest.messages, latest.pending);
          }
          const index = next.findIndex(
            (turn) => turn.kind === "assistant" && turn.runId === run.id,
          );
          if (run.status === "running") {
            next = [...next.filter((_, i) => i !== index), emptyReply(run.id)];
            if (!cancelled) follow(run.id, 0);
          } else if (
            run.status !== "succeeded" &&
            !(
              run.error?.code === "tool_error" &&
              index >= 0 &&
              hasFinalReply(next[index] as AssistantTurn)
            )
          ) {
            const settled: AssistantTurn = {
              ...(index >= 0 ? (next[index] as AssistantTurn) : emptyReply(run.id)),
              state: run.status,
              goalPaused: run.error?.code === "goal_paused",
              ...(run.error ? { error: errorMessage(run.error.code, run.error.message) } : {}),
            };
            next =
              index >= 0
                ? next.map((turn, i) => (i === index ? settled : turn))
                : [...next, settled];
          }
        }
        if (cancelled) return;
        setTurns(next);
        const saved = lastUser && presetFor(agentMention(lastUser.text));
        if (saved) setText((current) => current || "@【" + saved.label + "】 ");
        setLoad("idle");
        requestAnimationFrame(() => toBottom(false));
      } catch (error) {
        if (cancelled) return;
        if (error instanceof ApiRequestError && error.status === 404) setLoad("missing");
        else {
          setLoadError(describeError(error));
          setLoad("error");
        }
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [sessionId, follow, toBottom, loadRevision]);

  const lastOffered = useRef<string | undefined>(undefined);
  const activeRunId = live?.runId;
  const working = room?.working;
  const generating = !!live || !!preparing;
  useEffect(() => {
    working?.(generating);
  }, [working, generating]);
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    setFileError(undefined);
    api
      .sessionFiles(sessionId)
      .then(({ files }) => {
        if (cancelled) return;
        setArtifacts({ sessionId, files });
        const output = files.findLast((file) => file.runId === completedTool?.runId);
        if (
          !roomKey &&
          output &&
          output.id !== lastOffered.current &&
          matchMedia("(min-width:1024px)").matches
        ) {
          lastOffered.current = output.id;
          setPreview(
            (current) =>
              current ?? { name: output.name, url: sessionFileUrl(sessionId, output.id) },
          );
        }
      })
      .catch((error: unknown) => {
        if (!cancelled) {
          setFileError({ sessionId, message: describeError(error) });
          if (roomKey) toast("error", "附件列表读取失败：" + describeError(error));
        }
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, activeRunId, completedTool, roomKey, room?.fileRevision]);

  /* ----- Sending ----- */

  const send = useCallback(
    async (
      input: string,
      skillIds: SkillId[] = [],
      uploads: DraftFile[] = [],
      {
        planMode = plan,
        executePlanId,
        checkpointRunId,
        advanceGoal = false,
        preset,
        typed = false,
        preserveDraft = false,
      }: {
        preserveDraft?: boolean;
        typed?: boolean;
        planMode?: boolean;
        executePlanId?: string;
        checkpointRunId?: string;
        advanceGoal?: boolean;
        preset?: import("./alma/prompt-app.ts").Preset;
      } = {},
    ) => {
      if (!input.trim() || live || admitting.current || pendingSend) return;
      if (lost || load !== "idle") {
        toast("info", lost ? "请先重新连接，确认本轮状态。" : "请等对话读取成功后再发送。");
        return;
      }
      const chatOnly = noTools || preset?.tools === "none";
      if (
        chatOnly &&
        (skillIds.length ||
          uploads.length ||
          planMode ||
          executePlanId ||
          checkpointRunId ||
          advanceGoal ||
          agentMention(input))
      ) {
        toast("error", "请先退出纯聊天，再使用工具、Agent、计划或附件。");
        return;
      }
      if (!selectedProfile && bound?.model) {
        toast("error", "绑定的模型不可用，请编辑 Agent 后重试。");
        return;
      }
      if (!selectedProfile) {
        toast("error", "还没有可用的对话模型，请先在设置里添加。");
        return;
      }
      if (!selectedProfile.acceptsImages && uploads.some((file) => isSessionImage(file.kind))) {
        toast("error", "当前模型只支持文字。请选择支持图片输入的对话模型，再发送图片。");
        return;
      }
      admitting.current = true;
      setPreparing(uploads.length ? "正在上传附件" : "正在准备对话");
      setAttachmentUpload(undefined);
      const optimistic: UserTurn = {
        kind: "user",
        id: `local-${Date.now()}`,
        goal: advanceGoal ? goal : undefined,
        text: input,
        skillIds,
        planMode,
        executePlanId,
        checkpointRunId,
      };
      const previousText = text;
      const previousFiles = files;
      const previousSkills = chosenSkills;
      const showUserTurn = async (targetSession: string | null) => {
        await transition(() => {
          if (currentSession() !== targetSession) return;
          setTurns((current) => [...current, optimistic]);
          if (preserveDraft) return;
          if (typed && composed) {
            setText(mentioned ? "@【" + mentioned + "】 " : "");
            setFiles([]);
            return;
          }
          const preset = presetFor(agentMention(input));
          const retained =
            preset?.label ??
            (bound?.members?.length && agentMention(input) === agentLabel(bound)
              ? agentLabel(bound)
              : undefined);
          setText(retained ? "@【" + retained + "】 " : "");
          setFiles([]);
          setChosenSkills([]);
        });
        requestAnimationFrame(() => toBottom(false));
      };
      let id = sessionId;
      let uploading: DraftFile | undefined;
      try {
        if (!uploads.length) await showUserTurn(sessionId);
        if (currentSession() !== sessionId) return;
        if (!id) {
          const newSession = roomKey
            ? await request<{ id: string }>("/rooms/" + roomId + "/session", sendJson("POST", {}))
            : await api.createSession();
          if (currentSession() !== sessionId) return;
          id = newSession.id;
          writePref("cocraft.goal." + id, goal || null);
          writePref("cocraft.goalBudget." + id, budget || null);
          writePref("cocraft.plan." + id, plan ? "on" : null);
          skipLoad.current = id;
          navigate(id, true);
        }
        for (const upload of uploads) {
          if (currentSession() !== id) return;
          uploading = upload;
          setAttachmentUpload({ fileId: upload.id });
          await api.uploadFile(id, upload.id, upload.file, upload.kind === "text");
        }
        uploading = undefined;
        setAttachmentUpload(undefined);
        if (currentSession() !== id) return;
        if (uploads.length) await showUserTurn(id);
        if (currentSession() !== id) return;
        const plain = typed && !uploads.length && !agentMention(input) && !planMode && !goal;
        let expanded = "";
        const before = readPreferences(scope);
        if (plain && !chatOnly && canExpand(before, input)) {
          setPreparing("正在检索本机记忆");
          const model = readPref("cocraft.tool-model." + scope) || effectiveKey;
          const result = await expandQuery(scope + "." + model, async (signal) => {
            const response = await request<{ prompt: string }>("/tools/memory-query", {
              ...sendJson("POST", { prompt: input, model }),
              signal,
            });
            return response.prompt;
          });
          if (currentSession() !== id) return;
          if (result.notice) toast("info", result.notice);
          expanded = result.query;
        }
        const latest = readPreferences(scope);
        const context = forRun(latest, input, latest.semantic ? expanded : "");
        setPreparing("正在启动模型");
        const run = await api.startRun(id, {
          approvalMode: planMode ? "ask" : approvalMode,
          interactive: !chatOnly,
          ...(chatOnly ? { noTools: true } : {}),
          input,
          model: preset?.model || effectiveKey,
          context: {
            ...context,
            ...(roomKey ? { excludeAccountMemory: true } : {}),
          },
          planMode,
          ...(checkpointRunId ? { checkpointRunId } : {}),
          ...(executePlanId ? { executePlanId } : {}),
          ...(goal ? { goal } : {}),
          ...(advanceGoal
            ? { advanceGoal: true, ...(budget ? { goalTokenBudget: Number(budget) } : {}) }
            : {}),
          ...(activeEffort && (!preset?.model || preset.model === effectiveKey)
            ? { options: { thinkingLevel: activeEffort } }
            : {}),
          ...(skillIds.length ? { skillIds } : {}),
        });
        if (!preserveDraft) drafts.delete(scope, id);
        if (currentSession() !== id) {
          loadSessions();
          return;
        }
        const current = readPreferences(scope);
        if (
          plain &&
          current.enabled &&
          current.learn &&
          latest.learn &&
          latest.enabled &&
          (!sessionId || sessions?.some((s) => s.id === sessionId && !s.projectId))
        ) {
          const previous = current.learned ?? [];
          const learned = consolidate(previous, current.memory, input, true);
          if (learned !== previous && updatePreferences({ ...current, learned }))
            toast("success", "已更新本机偏好，可在记忆中修改");
        }
        reportMemory(
          current.enabled &&
            context.memory &&
            current.memory === latest.memory &&
            JSON.stringify(current.learned) === JSON.stringify(latest.learned)
            ? { id, memory: context.memory }
            : undefined,
        );
        setFull(false);
        if (executePlanId || checkpointRunId) {
          setPlan(false);
          writePref("cocraft.plan." + id, null);
        }
        setTurns((current) => [
          ...current.map((turn) => (turn === optimistic ? { ...turn, runId: run.id } : turn)),
          emptyReply(run.id),
        ]);
        follow(run.id, 0);
        loadSessions();
      } catch (error) {
        if (id === currentSession()) {
          const message = describeError(error);
          setTurns((current) => current.filter((turn) => turn !== optimistic));
          setText(preset ? input : previousText);
          setFiles(previousFiles);
          setChosenSkills(previousSkills);
          if (uploading) setAttachmentUpload({ fileId: uploading.id, error: message });
          else toast("error", message);
        }
      } finally {
        admitting.current = false;
        setPreparing("");
      }
    },
    [
      activeEffort,
      pendingSend,
      lost,
      load,
      drafts,
      approvalMode,
      plan,
      goal,
      budget,
      scope,
      sessions,
      updatePreferences,
      noTools,
      roomKey,
      roomId,
      composed,
      mentioned,
      chosenSkills,
      files,
      follow,
      live,
      loadSessions,
      effectiveKey,
      currentSession,
      bound,
      navigate,
      selectedProfile,
      sessionId,
      text,
      toBottom,
    ],
  );

  const submit = useCallback(() => {
    if (drafts.delivery(scope, sessionId)?.status === "sending") return;
    if (agentMention(text.trim()) && !agentBody(text.trim()).trim() && !files.length) {
      toast("info", "请告诉 Agent 要完成的任务。");
      return;
    }
    const note = /^记住[：:]\s*([\s\S]+)$/.exec(text.trim())?.[1]?.trim();
    if (note) {
      if (files.length) {
        toast("error", "记忆仅支持文字，请先移除附件。");
        return;
      }
      if (preferences.memory.split("\n").some((line) => line.trim() === note)) {
        toast("info", "这条记忆已保存");
        return;
      }
      const memory = [preferences.memory.trim(), note].filter(Boolean).join("\n");
      if (memory.length > 2000) {
        toast("error", "记忆已超过 2000 字，请先在设置里整理。");
        setSettings("context");
        return;
      }
      if (updatePreferences({ ...preferences, memory })) {
        setText("");
        toast(
          "success",
          preferences.enabled ? "已记住，下次发送生效" : "已保存。可在设置中启用本机记忆。",
        );
      }
      return;
    }
    if (live) {
      if (live.stopping || currentSession() !== sessionId) return;
      if (files.length || (chosenSkills.length && !composed)) {
        toast("info", "本轮只支持补充文字。附件和新 Skills 可在本轮结束后发送。");
        return;
      }
      const body = agentBody(text.trim()).trim();
      if (!body) return;
      if (body.length > 16000) {
        toast("error", "补充内容最多 16000 字，请分开发送。");
        return;
      }
      const { runId } = live;
      const item = drafts.startDelivery(scope, sessionId, runId, text);
      if (!item) return;
      void api.supplement(runId, { id: item.id, text: item.text }).then(
        () => drafts.finishDelivery(scope, sessionId, item),
        (error: unknown) => drafts.finishDelivery(scope, sessionId, item, describeError(error)),
      );
      return;
    }
    const attachments = files.map((file) => ({ fileId: file.id, name: file.name }));
    void send(composeInput(text, attachments), chosenSkills, files, { typed: true });
  }, [
    chosenSkills,
    composed,
    files,
    send,
    text,
    preferences,
    updatePreferences,
    live,
    currentSession,
    sessionId,
    drafts,
    scope,
  ]);

  const stop = useCallback(() => {
    if (!live) return;
    setTurns((current) =>
      current.map((turn) => (turn === live ? { ...turn, stopping: true } : turn)),
    );
    api.cancelRun(live.runId).catch((error: unknown) => {
      if (error instanceof ApiRequestError && error.code === "run_not_active") return;
      setTurns((current) =>
        current.map((turn) =>
          turn.kind === "assistant" && turn.runId === live.runId
            ? { ...turn, stopping: false }
            : turn,
        ),
      );
      toast("error", describeError(error));
    });
  }, [live]);

  const inputOf = (runId: string) =>
    turns.find((turn): turn is UserTurn => turn.kind === "user" && turn.runId === runId);

  const canResumeGoal =
    lastTurn?.kind === "assistant" &&
    lastTurn.goalPaused &&
    inputOf(lastTurn.runId)?.goal === goal &&
    latestTasks(lastTurn)?.tasks.some((t) => t.status !== "done");
  const resend = (runId: string) => {
    const previous = inputOf(runId);
    const reply = turns.find((t) => t.kind === "assistant" && t.runId === runId);
    const additions =
      reply?.kind === "assistant"
        ? reply.supplements?.filter((s) => s.step !== undefined).map((s) => s.text)
        : undefined;
    if (previous)
      void send([previous.text, ...(additions ?? [])].join("\n\n"), previous.skillIds, [], {
        preserveDraft: true,
        planMode: !!previous.planMode,
        executePlanId: previous.executePlanId,
        checkpointRunId: previous.checkpointRunId,
      });
  };

  const addFiles = useCallback(
    (incoming: File[]) => {
      const accepted = readDraftFiles(incoming, files.length);
      if (accepted.length)
        setFiles((current) => [...current, ...accepted].slice(0, sessionFilesPerMessage));
    },
    [files.length],
  );
  const removeFile = useCallback(
    (id: string) => setFiles((current) => current.filter((file) => file.id !== id)),
    [],
  );
  const chooseModel = useCallback((key: string) => {
    setModelKey(key);
    setEffort("");
  }, []);

  function start(prompt: string, id: string) {
    const next = appendPrompt(text, prompt);
    edit(next, [...new Set([...chosenSkills, id])]);
    document.querySelector(".composer-dock")?.scrollIntoView({ block: "nearest" });
  }
  const edit = (value: string, skillIds: SkillId[] = []) => {
    setText(value);
    setChosenSkills(skillIds);
    requestAnimationFrame(() => composer.current?.focus());
  };

  const crewEnabled = !plan && !noTools && !live && !preparing && load === "idle";
  const appending = !!(
    live ||
    preparing ||
    text ||
    files.length ||
    chosenSkills.length ||
    goal ||
    plan
  );
  const quote = (value: string) => {
    if (preparing) {
      toast("info", "正在发送，请稍后再引用。");
      return;
    }
    const prompt = quoteMessage(value);
    setText((current) =>
      current.includes(prompt.trimEnd() + "\n") ? current : appendPrompt(current, prompt),
    );
    requestAnimationFrame(() => composer.current?.focus());
  };
  useImperativeHandle(room?.insertRef, () => ({
    insert: (value: string, file?: File) => {
      if (preparing) {
        toast("info", "正在发送，请稍后再试。");
        return;
      }
      if (file && !files.some((item) => item.file === file)) {
        const accepted = readDraftFiles([file], files.length);
        if (!accepted.length) return;
        setFiles((current) => [...current, ...accepted]);
      }
      edit(appendPrompt(text, value), chosenSkills);
    },
  }));
  useEffect(() => {
    if (room?.expanded && !roomStart) requestAnimationFrame(() => toBottom(false));
  }, [room?.expanded, roomStart, toBottom]);
  const newChat = useCallback(() => {
    showNav(false);
    setDrawer(false);
    // Switch inputs before the next keystroke, even during a send animation.
    navigate(null);
    requestAnimationFrame(() => composer.current?.focus());
  }, [navigate]);

  const openSession = (id: string) => {
    showNav(false);
    setDrawer(false);
    if (directory || id !== sessionId) navigate(id);
  };

  const renameSession = async (id: string, title: string) => {
    const updated = await api.renameSession(id, title);
    setSessions((current) => current?.map((item) => (item.id === id ? updated : item)) ?? null);
  };

  const deleteSession = async (id: string) => {
    await api.deleteSession(id);
    drafts.forgetSession(scope, id);
    writePref("cocraft.plan." + id, null);
    writePref("cocraft.goal." + id, null);
    writePref("cocraft.goalBudget." + id, null);
    setSessions((current) => current?.filter((item) => item.id !== id) ?? null);
    if (id === currentSession()) newChat();
    toast("success", "对话已删除");
  };

  const currentChat = sessions?.find((item) => item.id === sessionId);
  const title = currentChat?.projectName
    ? currentChat.projectName + " / " + (currentChat.title ?? "新对话")
    : currentChat?.title;
  const filesError = fileError?.sessionId === sessionId ? fileError?.message : undefined;
  const refreshFiles = () => setCompletedTool({ runId: "project" });
  const sessionFiles = artifacts?.sessionId === sessionId ? artifacts?.files : undefined;
  const series = useMemo(() => fileSeries(sessionFiles ?? []), [sessionFiles]);
  const syncRoomFiles = room?.onFiles;
  useEffect(() => {
    syncRoomFiles?.(artifacts?.sessionId === sessionId ? artifacts : undefined);
  }, [syncRoomFiles, artifacts, sessionId]);
  const previewFile =
    sessionId && sessionFiles?.find((f) => preview?.url === sessionFileUrl(sessionId, f.id));
  const origin = previewFile ? fileHistory(sessionFiles ?? [], previewFile.id)[0]?.source : null;
  const originChat =
    origin &&
    currentChat?.projectId &&
    sessions?.find((c) => c.id === origin.sessionId && c.projectId === currentChat.projectId);

  const fileNames = useMemo(
    () => new Map((sessionFiles ?? []).map((file) => [file.id, file.name])),
    [sessionFiles],
  );
  const lastUsage = turns.findLast((t): t is AssistantTurn => t.kind === "assistant")?.usage;
  const profiles = catalog?.profiles ?? [];
  const imageModels = catalog?.images ?? [];
  const noModels = catalog !== null && profiles.length === 0;

  useLayoutEffect(() => {
    document.title = title ? `${title} · CoCraft 造物间` : "CoCraft 造物间";
  }, [title]);

  /* ----- Render ----- */

  const teams = recipes(groups(user.id), skills ?? []);
  const activeTeam =
    mentioned || composed
      ? (teams.find((g) => matchesGroup(g, mentioned, chosenSkills)) ??
        teams.find(
          (g) => g.team && g.team === mentioned && g.ids.every((id) => chosenSkills.includes(id)),
        ))
      : undefined;
  function applyTeam(
    a: AgentProfile | undefined,
    ids: string[],
    label?: string,
    body = agentBody(text),
  ) {
    remember(
      (label || ids.length) && !ids.some((id) => id.startsWith("mcp-"))
        ? JSON.stringify([label, ids])
        : undefined,
    );
    setPicked(a);
    edit((label ? "@【" + label + "】 " : "") + body, ids);
  }
  const pendingChoice = useRef(0);
  const latestDraft = useRef({ text, crewEnabled });
  useLayoutEffect(() => {
    latestDraft.current = { text, crewEnabled };
  }, [text, crewEnabled]);
  async function chooseTeam(g: Recipe, body = agentBody(text)) {
    const choice = ++pendingChoice.current;
    if (!crewEnabled) return;
    try {
      if (g.ids.some((id) => !skills?.some((s) => s.id === id)))
        throw Error("部分技能不可用，请在共创团队中调整");
      let agent: AgentProfile | undefined;
      if (g.team && !presetFor(g.team)) {
        const roster = await api.agents();
        if (
          choice !== pendingChoice.current ||
          sessionId !== currentSession() ||
          !latestDraft.current.crewEnabled
        )
          return;
        agent = roster.agents.find((a) => agentLabel(a) === g.team);
        if (!agent) throw Error("原团队不可用，请在 Team 设置中调整");
        if (latestDraft.current.text !== text) body = agentBody(latestDraft.current.text);
      }
      if (new Set([...(agent?.skillIds ?? []), ...g.ids]).size > 32)
        throw Error("每个团队最多使用 32 项技能");
      applyTeam(agent, g.ids, g.team, body);
    } catch (e) {
      toast("error", describeError(e));
    }
  }
  function composerMode(mode: "goal" | "plan-mode") {
    if (mode === "goal") setEditingGoal(goal);
    else {
      changePlan(!plan);
      requestAnimationFrame(() => composer.current?.focus());
    }
  }
  const composerBox = (
    <CommandPicker
      key={sessionId}
      enabled={!live && !preparing && load === "idle"}
      plan={plan}
      tools={!noTools}
      full={files.length >= sessionFilesPerMessage}
      plugins={user.admin ? () => setSettings("plugins") : undefined}
      mode={composerMode}
      quick={(pos) => composer.current?.quick(pos)}
      attach={() => composer.current?.attach()}
      changeText={(body) => setText((mentioned ? "@【" + mentioned + "】 " : "") + body)}
      text={agentBody(text)}
      skills={skills ?? []}
      ids={chosenSkills}
      teams={teams}
      choose={chooseTeam}
      manage={(body) => {
        setText((mentioned ? "@【" + mentioned + "】 " : "") + body);
        setSettings("team");
      }}
      select={(ids, body, pos) => {
        setText((mentioned ? "@【" + mentioned + "】 " : "") + body);
        setChosenSkills(ids);
        if (composed) remember(JSON.stringify([mentioned, ids]));
        requestAnimationFrame(() => composer.current?.focus([pos, pos]));
      }}
    >
      {(openTeam) => (
        <Composer
          key={sessionId}
          scope={scope}
          teamName={activeTeam?.name}
          teamIds={activeTeam?.ids ?? []}
          openTeam={openTeam}
          clearTeam={() => {
            pendingChoice.current++;
            remember(undefined);
            setPicked(undefined);
            edit(
              agentBody(text),
              chosenSkills.filter((id) => !activeTeam?.ids.includes(id)),
            );
          }}

          planActive={!!goal}
          runApp={(body, app) => {
            room?.expand();
            void send(
              body,
              app.tools === "inherit" ? chosenSkills : app.tools === "none" ? [] : app.ids,
              [],
              { planMode: false, preset: app },
            );
          }}
          noTools={noTools}
          setNoTools={setNoTools}
          openMemory={() => setSettings("context")}
          approvalMode={approvalMode}
          chooseApproval={chooseApproval}
          handle={composer}
          text={text}
          onText={setText}
          files={files}
          attachmentUpload={attachmentUpload}
          onFiles={addFiles}
          onRemoveFile={removeFile}
          onSubmit={() => {
            room?.expand();
            submit();
          }}
          busy={Boolean(live)}
          supplementing={pendingSend}
          disabled={!!preparing}
          stopping={Boolean(live?.stopping)}
          onStop={stop}
          profiles={profiles}
          bound={bound}

          manageSkills={() => setSettings("skills")}
          modelKey={effectiveKey}
          onModel={chooseModel}
          effort={activeEffort ?? ""}
          onEffort={setEffort}
          enterSends={isDesktop}
          skills={skills}
          skillIds={chosenSkills}
          plan={plan}
          onMode={composerMode}
          onManage={user.admin ? (page) => setSettings(page ?? "plugins") : undefined}
          onSkill={(ids) => {
            setChosenSkills(ids);
            if (composed) remember(JSON.stringify([mentioned, ids]));
            requestAnimationFrame(() => composer.current?.focus());
          }}
        />
      )}
    </CommandPicker>
  );

  const notice =
    catalogError || noModels ? (
      <p
        role="status"
        className="mb-3 flex flex-wrap items-center justify-center gap-x-2 gap-y-1 rounded-2xl bg-accent-soft px-4 py-2.5 text-center text-sm leading-5 text-fg"
      >
        {catalogError ? `模型列表读取失败：${catalogError}` : "还没有可用的对话模型。"}
        {(catalogError || user.admin) && (
          <button
            type="button"
            onClick={() => (catalogError ? loadCatalog() : setSettings("models"))}
            className="cursor-pointer font-medium text-accent underline underline-offset-4"
          >
            {catalogError ? "重试" : "去添加模型"}
          </button>
        )}
      </p>
    ) : null;

  return (
    <Tooltip.Provider>
      <div
        className={cx(
          room
            ? "room-conversation relative flex flex-col text-fg"
            : "main-workbench relative flex h-dvh flex-col overflow-hidden bg-bg text-fg",
          empty && !directory && "studio-home",
        )}
      >
        {!room && empty && !directory && <HomeSky />}
        {!room && (
          <WorkspaceNav
            opened={navOpen}
            directory={!!directory}
            hide={() => showNav(false)}
            sessions={personalSessions}
            error={sessionsError}
            retry={retrySessions}
            current={sessionId}
            summary={(id) => drafts.summary(scope, id)}
            create={newChat}
            open={openSession}
            history={(view) => {
              showNav(false);
              chooseHistory(view);
              setDrawer(true);
              loadSessions();
            }}
            settings={(tab) => {
              showNav(false);
              setSettings(tab);
            }}
          />
        )}
        {!room && (
          <Header
            documents={
              sessionId && !directory ? (
                <>
                  <span className="contents" ref={setFindSlot} />
                  <SessionDocuments
                    key={sessionId}
                    sessionId={sessionId}
                    files={sessionFiles}
                    loadError={filesError}
                    refresh={refreshFiles}
                    onBrowse={() => setBrowse(true)}
                    browsing={browse}
                    toggleBrowser={() => setBrowse(!browse)}
                    onEditImage={
                      skills?.some((s) => s.id === "imagegen") && imageModels.length
                        ? (file) => {
                            const ref =
                              sessionFiles?.filter((f) => f.name === file.name).length === 1
                                ? file.name
                                : file.name + "（附件 ID " + file.id + "）";
                            setPreview(undefined);
                            setBrowse(false);
                            start(
                              "请编辑当前对话中的图片「" + ref + "」，保留原图并另存。修改要求：",
                              "imagegen",
                            );
                          }
                        : undefined
                    }
                    onPreview={setPreview}
                    onFiles={addFiles}
                    onSaved={(file) => {
                      if (currentSession() !== sessionId) return;
                      if (!sessionFiles || filesError) {
                        refreshFiles();
                        return;
                      }
                      setArtifacts((current) =>
                        current?.sessionId === sessionId
                          ? { sessionId, files: [...current.files, file] }
                          : current,
                      );
                    }}
                  />
                </>
              ) : null
            }
            title={directory || empty ? null : title}
            heading={directory ? "共创房间" : empty ? "个人工作台" : "新对话"}
            showNav={() => showNav(true)}
            onNewChat={empty && !directory ? undefined : newChat}
            onSettings={setSettings}
            theme={theme}
            onTheme={setTheme}
          />
        )}

        {directory}
        <div className={cx("relative min-h-0 flex-1", directory ? "hidden" : "flex")}>
          {(room?.expanded || (!room && !empty && !directory)) && <ChatDoodleBackdrop />}
          <PreviewScope open={setPreview} register={workspace.register} edits={workspace.drafts}>
            <main
              className={cx(
                "relative flex min-w-0 min-h-0 flex-1 flex-col",
                empty && "overflow-y-auto",
              )}
            >
              {!empty && (!room || room.expanded) && (
                <TeamBar
                  actualOnly
                  sessionId={sessionId ?? undefined}
                  key={sessionId}
                  turns={turns}
                  draft={mentioned}
                  resume={(label) => {
                    changePlan(false);
                    edit("@【" + label + "】 " + agentBody(text), chosenSkills);
                  }}
                  editing={settings === "agents" || settings === "skills" || settings === "team"}
                  settings={() => setSettings("agents")}
                  choose={(a) => {
                    setPicked(a);
                    edit("@【" + agentLabel(a) + "】 " + agentBody(text), chosenSkills);
                  }}
                />
              )}
              {!empty && turns.length > 0 && (!room || room.expanded) && (
                <>
                  <ThreadFinder
                    key={sessionId}
                    scroller={scroller}
                    slot={room ? room.findSlot : findSlot}
                    turns={turns}
                  />
                  <SelectionActions
                    key={"selection-" + sessionId}
                    scroller={scroller}
                    quote={quote}
                  />
                </>
              )}
              {empty ? (
                <HomeIntro />
              ) : (
                <div
                  ref={scroller}
                  className="min-h-0 flex-1 overflow-y-auto room-thread-scroll"
                  style={{ scrollbarGutter: room ? "auto" : "stable" }}
                >
                  <div
                    ref={content}
                    className="workbench-column workbench-thread flex flex-col gap-6 pt-5 pb-8"
                  >
                    {room?.expanded && !turns.length && !live && !preparing && load === "idle" && (
                      <RoomStart
                        key={room.start.seed}
                        {...room.start}
                        choose={(prompt) => edit(appendPrompt(text, prompt), chosenSkills)}
                      />
                    )}
                    {load === "loading" && (
                      <div className="space-y-4 pt-6" aria-label="正在读取对话">
                        <div className="ml-auto h-11 w-2/5 animate-pulse rounded-2xl bg-bubble" />
                        <div className="h-4 w-4/5 animate-pulse rounded bg-hover" />
                        <div className="h-4 w-3/5 animate-pulse rounded bg-hover" />
                      </div>
                    )}
                    {(load === "missing" || load === "error") && (
                      <div className="mt-16 flex flex-col items-center gap-4 text-center">
                        <p className="font-serif text-2xl font-bold">
                          {load === "missing" ? "找不到这条对话" : "对话读取失败"}
                        </p>
                        <p className="max-w-sm text-sm leading-6 text-muted">
                          {load === "missing" ? "它可能已经被删除，或者链接不完整。" : loadError}
                        </p>
                        <button
                          type="button"
                          onClick={load === "error" ? () => reload((n) => n + 1) : newChat}
                          className="h-10 cursor-pointer rounded-full bg-ink px-5 text-sm font-medium text-on-ink transition-[opacity,transform] hover:opacity-90 active:scale-[0.97]"
                        >
                          {load === "error" ? "重新读取" : "开始新对话"}
                        </button>
                      </div>
                    )}
                    {turns.map((turn, index) =>
                      turn.kind === "user" ? (
                        <UserBubble
                          key={turn.id}
                          turn={turn}
                          sessionId={sessionId ?? undefined}
                          skillName={turn.skillIds
                            .map((id) => skills?.find((skill) => skill.id === id)?.name ?? id)
                            .join("、")}
                          appending={appending}
                          onEdit={(value) => {
                            if (preparing) {
                              toast("info", "正在发送，请稍后再编辑。");
                              return;
                            }
                            if (appending) {
                              edit(appendPrompt(text, value), chosenSkills);
                              return;
                            }
                            if (turn.planMode) changePlan(true);
                            const original = splitInput(turn.text);
                            edit(original.text, turn.skillIds);
                            if (original.files.length)
                              toast("info", "已恢复问题文字，附件请重新选择。");
                          }}
                        />
                      ) : (
                        <AssistantMessage
                          key={turn.id}
                          turn={turn}
                          quote={quote}
                          onRestoreSupplement={(value) => {
                            room?.expand();
                            setText((current) => restoreSupplement(current, value));
                            requestAnimationFrame(() => composer.current?.focus());
                          }}
                          pin={room?.pin}
                          shareFile={room?.shareFile}
                          lead={agentMention(inputOf(turn.runId)?.text ?? "")}
                          planning={!!inputOf(turn.runId)?.planMode}
                          onExecute={
                            index === turns.length - 1 &&
                            !live &&
                            !preparing &&
                            editingGoal === null
                              ? (continueTasks = false) => {
                                  if (text || files.length || chosenSkills.length) {
                                    toast("info", "请先发送或清空当前草稿。");
                                    return;
                                  }
                                  void send(
                                    continueTasks ? "继续未完成的任务" : "是的，执行此计划",
                                    inputOf(turn.runId)?.skillIds,
                                    [],
                                    {
                                      planMode: false,
                                      executePlanId: continueTasks ? undefined : turn.runId,
                                      checkpointRunId: continueTasks ? turn.runId : undefined,
                                      advanceGoal: continueTasks && !!canResumeGoal,
                                    },
                                  );
                                }
                              : undefined
                          }
                          reconnecting={reconnecting}
                          superseded={series.replaced}
                          files={sessionFiles?.filter((file) => file.runId === turn.runId)}
                          fileNames={fileNames}
                          sessionId={sessionId ?? undefined}
                          onRegenerate={
                            index === turns.length - 1 && !live && inputOf(turn.runId)
                              ? () => resend(turn.runId)
                              : undefined
                          }
                          onRetry={
                            turn.state === "lost"
                              ? () => {
                                  setTurns((current) =>
                                    current.map((item) =>
                                      item === turn ? { ...turn, state: "streaming" } : item,
                                    ),
                                  );
                                  follow(turn.runId, turn.lastSeq);
                                }
                              : index === turns.length - 1 && inputOf(turn.runId)
                                ? () => resend(turn.runId)
                                : undefined
                          }
                        />
                      ),
                    )}
                    {preparing && !live && (
                      <p role="status" className="live-status w-fit text-sm text-muted">
                        {preparing}
                      </p>
                    )}
                  </div>
                </div>
              )}

              <div
                className={cx(
                  "relative shrink-0",
                  room ? "room-dock" : empty ? "mb-auto pb-4" : "pb-4 sm:pb-6",
                )}
              >
                {!empty && !room && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-gradient-to-b from-transparent to-panel"
                  />
                )}
                {!empty && (!room || room.expanded) && (
                  <button
                    type="button"
                    aria-label="回到底部"
                    disabled={!away}
                    aria-hidden={!away}
                    onClick={() => toBottom()}
                    className={cx(
                      "absolute -top-14 right-3 z-10 flex size-10 cursor-pointer sm:right-auto sm:left-1/2 sm:-translate-x-1/2 items-center justify-center rounded-full bg-panel text-fg shadow-lift ring-1 ring-line transition-[opacity,transform] duration-200 hover:-translate-y-0.5 active:scale-95",
                      away ? "opacity-100" : "pointer-events-none translate-y-2 opacity-0",
                    )}
                  >
                    <ArrowDown className="size-[18px]" aria-hidden="true" />
                  </button>
                )}
                <div className={cx("workbench-column", empty && "workbench-home")}>
                  <div className="composer-dock">
                    {skillsError && (
                      <button className="text-sm text-danger" onClick={loadSkills}>
                        技能加载失败，点击重试
                      </button>
                    )}
                    {notice}
                    {(goal || editingGoal !== null) && (
                      <div className="mode-strip">
                        {goal && editingGoal === null && (
                          <>
                            <button
                              aria-label={"编辑目标，" + goal}
                              title={goal}
                              onClick={() => setEditingGoal(goal)}
                            >
                              <Target size={15} />
                              <span className="truncate">{goal}</span>
                              {budget && (
                                <span className="shrink-0">
                                  {Number(budget).toLocaleString()} Token
                                </span>
                              )}
                            </button>
                            {!live &&
                              !preparing &&
                              !text &&
                              !files.length &&
                              (plan || !canResumeGoal) && (
                                <button
                                  onClick={() =>
                                    void send(
                                      plan
                                        ? "请围绕当前目标制定计划。"
                                        : "请推进当前目标，核验结果并说明进展。",
                                      chosenSkills,
                                      [],
                                      { planMode: plan, advanceGoal: !plan },
                                    )
                                  }
                                >
                                  {plan ? "制定计划" : "推进目标"}
                                </button>
                              )}
                            <button
                              aria-label="结束目标"
                              title="结束目标"
                              onClick={() => changeGoal("")}
                            >
                              <X size={16} />
                            </button>
                          </>
                        )}
                        {editingGoal !== null && (
                          <form
                            onSubmit={(e) => {
                              e.preventDefault();
                              if (editingGoal.trim())
                                changeGoal(
                                  editingGoal.trim(),
                                  String(new FormData(e.currentTarget).get("budget") ?? ""),
                                );
                            }}
                          >
                            <Target size={16} />
                            <input
                              autoFocus
                              aria-label="对话目标"
                              value={editingGoal}
                              maxLength={600}
                              placeholder="本对话要达成什么目标？"
                              onChange={(e) => setEditingGoal(e.target.value)}
                              onKeyDown={(e) => {
                                if (e.key === "Escape") setEditingGoal(null);
                              }}
                            />
                            <label className="goal-budget">
                              每次推进 Token 预算
                              <input
                                aria-label="每次推进 Token 预算"
                                name="budget"
                                type="number"
                                min="1"
                                step="1"
                                max={Number.MAX_SAFE_INTEGER}
                                defaultValue={budget}
                                placeholder="不限"
                              />
                            </label>
                            <button disabled={!editingGoal.trim()}>确定</button>
                            <button
                              type="button"
                              aria-label="取消编辑目标"
                              onClick={() => setEditingGoal(null)}
                            >
                              <X size={14} />
                            </button>
                          </form>
                        )}
                      </div>
                    )}
                    {receipt?.status === "failed" &&
                      receipt.original === text &&
                      load === "idle" &&
                      !lost && (
                        <div role="alert" className="cc-delivery-error" title={receipt.error}>
                          {live?.runId === receipt.runId ? (
                            <>
                              <span>尚未确认送达，原文已保留</span>
                              <button type="button" onClick={submit} disabled={live.stopping}>
                                重试补充
                              </button>
                            </>
                          ) : (
                            <span>本轮已结束，可将补充作为新消息发送</span>
                          )}
                        </div>
                      )}
                    {!directory && composerBox}
                    {empty && (
                      <Starters
                        skills={skills ?? []}
                        edit={start}
                        imageName={imageModels[0]?.name}
                      />
                    )}
                    {lastTurn?.kind === "assistant" &&
                      inputOf(lastTurn.runId)?.goal &&
                      !!lastTurn.requests && (
                        <p className="mt-1 text-center text-[11px] text-muted tabular-nums">
                          本次推进 · {lastTurn.requests} 次请求 ·{" "}
                          {lastTurn.tokens
                            ? lastTurn.tokens.toLocaleString() + " Token"
                            : "用量未返回"}
                        </p>
                      )}
                    {lastUsage && (!room || room.expanded) && (
                      <button
                        className="mx-auto mt-1 flex flex-wrap justify-center cursor-pointer items-center gap-x-2 rounded-md px-2 py-1 text-xs tabular-nums text-muted hover:bg-hover hover:text-fg"
                        onClick={() => setSettings("context")}
                      >
                        <span>
                          上下文约 {Math.ceil((lastUsage.estimatedTokens / lastUsage.window) * 100)}
                          %
                        </span>
                        {preferences.enabled && recallReport?.id === sessionId && (
                          <span>本机记忆 {recallReport.memory.split("\n").length} 条</span>
                        )}
                        {lastUsage.compressedTurns > 0 && (
                          <span>已压缩 {lastUsage.compressedTurns} 轮</span>
                        )}
                        {lastUsage.omittedTurns > 0 && (
                          <span>已排除 {lastUsage.omittedTurns} 轮</span>
                        )}
                        {lastUsage.estimatedTokens > lastUsage.threshold && (
                          <span className="text-danger">超出预留预算</span>
                        )}
                      </button>
                    )}
                  </div>
                  {empty && crewEnabled && (
                    <TeamDeck
                      teams={teams}
                      skills={skills ?? []}
                      active={activeTeam}
                      choose={(g) => chooseTeam(g)}
                      manage={() => setSettings("team")}
                    />
                  )}
                </div>
              </div>
            </main>
          </PreviewScope>
          {preview && !directory && (
            <PreviewPane
              key={sessionId}
              open={setPreview}
              drafts={workspace.drafts}
              works={[
                ...workspace.blocks.values(),
                ...(sessionId ? (sessionFiles ?? []) : [])
                  .filter((file) => !series.replaced.has(file.id) && (file.runId || file.authored))
                  .map((file) => ({ name: file.name, url: sessionFileUrl(sessionId!, file.id) })),
              ]}
              item={preview}
              onShare={
                room && (previewFile || (preview.inlineId && preview.text !== undefined))
                  ? (draft) => {
                      const onPublished = () =>
                        setPreview((current) => (current === preview ? undefined : current));
                      if (sessionId && previewFile)
                        room.shareFile(sessionId, previewFile.id, onPublished);
                      else if (preview.inlineId && preview.text !== undefined)
                        room.shareWork({
                          inline: true,
                          name: preview.name,
                          text: preview.text,
                          draft,
                          onPublished,
                        });
                    }
                  : undefined
              }
              versions={
                sessionId &&
                previewFile &&
                sessionFiles &&
                ["docx", "xlsx", "text", "html", "pdf"].includes(previewFile.kind)
                  ? {
                      sessionId,
                      files: fileHistory(sessionFiles, previewFile.id),
                      assetCount: sessionFiles.length,
                      selected: previewFile,
                      busy: !!live || !!preparing,
                      original:
                        origin && originChat
                          ? () => {
                              setPreview({
                                name: fileHistory(sessionFiles, previewFile.id)[0]!.name,
                                url: sessionFileUrl(origin.sessionId, origin.fileId),
                              });
                            }
                          : undefined,
                      fork: currentChat?.projectId
                        ? async (images) => {
                            if (
                              agentBody(text).trim() ||
                              files.length ||
                              chosenSkills.length ||
                              editingGoal !== null
                            )
                              throw new Error("请先处理当前对话里的草稿或附件。");
                            const key = sessionId + ":" + previewFile.id;
                            if (forkTarget.current?.key !== key) {
                              const hex = generateClientId();
                              forkTarget.current = {
                                key,
                                to: [
                                  hex.slice(0, 8),
                                  hex.slice(8, 12),
                                  "4" + hex.slice(13, 16),
                                  "8" + hex.slice(17, 20),
                                  hex.slice(20),
                                ].join("-"),
                              };
                            }
                            const { to } = forkTarget.current;
                            const file = await request<SessionFile>(
                              "/projects/" + currentChat.projectId + "/copy",
                              sendJson("POST", {
                                from: sessionId,
                                to,
                                create: true,
                                fileId: previewFile.id,
                                images,
                              }),
                            );
                            forkTarget.current = null;
                            loadSessions();
                            if (currentSession() !== sessionId || admitting.current) return;
                            navigate(to);
                            setText((value) =>
                              appendPrompt(value, "请基于「" + file.name + "」继续，"),
                            );
                            requestAnimationFrame(() => composer.current?.focus());
                          }
                        : undefined,
                      open: (file) =>
                        setPreview({ name: file.name, url: sessionFileUrl(sessionId, file.id) }),
                      refresh: () => setCompletedTool({ runId: "restore" }),
                      revise: () => {
                        const duplicates = sessionFiles.filter(
                          (f) =>
                            f.name === previewFile.name &&
                            !sessionFiles.some((other) => other.parentId === f.id),
                        );
                        const ref =
                          duplicates.length > 1
                            ? previewFile.name + "（附件 ID " + previewFile.id + "）"
                            : previewFile.name;
                        setPreview(undefined);
                        setBrowse(false);
                        edit(
                          appendPrompt(text, "请修改「" + ref + "」，保留其他内容。修改要求："),
                          chosenSkills,
                        );
                      },
                    }
                  : undefined
              }
              close={() => setPreview(undefined)}
            />
          )}
          {sessionId && browse && !directory && (
            <FileBrowser
              key={sessionId + ":" + (currentChat?.projectId ?? "")}
              sessionId={sessionId}
              files={sessionFiles}
              loadError={filesError}
              projectId={currentChat?.projectId}
              selected={preview?.url}
              close={() => setBrowse(false)}
              onPreview={(item) => {
                setPreview(item);
                setBrowse(false);
              }}
              useFile={(file) => {
                if (currentSession() !== sessionId) return;
                const ref = fileReference(file, sessionFiles ?? []);
                setText((value) =>
                  value.includes(ref) ? value : appendPrompt(value, "参考" + ref + "，"),
                );
                setPreview(undefined);
                if (matchMedia("(max-width:1023px)").matches) setBrowse(false);
                requestAnimationFrame(() => composer.current?.focus());
              }}
              refresh={refreshFiles}
            />
          )}
        </div>
      </div>

      <SessionDrawer
        initialView={historyView}
        reload={() => {
          loadSessions();
          setCompletedTool({ runId: "project" });
        }}
        open={drawer}
        onOpenChange={setDrawer}
        sessions={personalSessions}
        loadError={sessionsError}
        retry={retrySessions}
        loading={loadingSessions}
        onMore={hasMore ? () => loadSessions(true) : undefined}
        activeId={sessionId}
        draftSummary={(id) => drafts.summary(scope, id)}
        onOpen={openSession}
        onNewChat={newChat}
        onRename={renameSession}
        onDelete={deleteSession}
      />
      <SettingsDialog
        skills={skills ?? []}
        current={chosenSkills}
        label={mentioned}
        disabled={!crewEnabled}
        apply={(a, ids, label) => {
          if (directory) newChat();
          applyTeam(a, ids, label);
          setSettings(null);
        }}
        agents={<Agents />}
        project={
          currentChat?.projectId && (
            <ProjectContext
              selected={currentChat.projectId}
              key={currentChat.projectId}
              onOpen={(id) => {
                setSettings(null);
                openSession(id);
              }}
              canContinue={
                !live &&
                !preparing &&
                !text &&
                !files.length &&
                !chosenSkills.length &&
                editingGoal === null
              }
              onContinue={(id) => {
                setSettings(null);
                void send("继续项目中未完成的任务", [], [], {
                  planMode: false,
                  checkpointRunId: id,
                });
              }}
            />
          )
        }
        context={{
          inRoom: !!room,
          report: recallReport?.id === sessionId ? recallReport?.memory : undefined,
          scope,
          sessionId,
          preferences,
          update: updatePreferences,
          usage: lastUsage,
          windowSize: selectedProfile?.contextWindow,
        }}
        tab={settings}
        onTab={setSettings}
        onClose={() => setSettings(null)}
        onModelsChange={loadCatalog}
        onRetrySkills={loadSkills}
        onUseSkill={(skillId) => {
          if (directory) newChat();
          setChosenSkills((current) => [...new Set([...current, skillId])]);
          setSettings(null);
        }}
      />
      {!settings &&
        (room ? (
          createPortal(
            <div className="ccRoomToasts">
              <Toasts />
            </div>,
            document.body,
          )
        ) : (
          <Toasts />
        ))}
    </Tooltip.Provider>
  );
}

import { generateClientId } from "./lib/id.ts";
import { TeamBar } from "./components/TeamBar.tsx";
import { Agents } from "./components/Agents.tsx";
import {
  presetFor,
  agentLabel,
  type AgentProfile,
  agentBody,
  agentMention,
} from "@cocraft/protocol";
import {
  readPreferences,
  savePreferences,
  forRun,
  type Preferences,
} from "./components/ContextPanel.tsx";
import { PreviewPane } from "./components/PreviewPane.tsx";
import { OpenPreview, type Preview } from "./components/preview.ts";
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
  Session,
  SkillId,
  SkillSummary,
  ThinkingLevel,
} from "@cocraft/protocol";
import { Tooltip } from "@base-ui/react/tooltip";
import { Target, X, ArrowDown } from "lucide-react";
import { flushSync } from "react-dom";
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
import { HomeShelf } from "./components/HomeShelf.tsx";
import type { LeiBoxComposerHandle } from "./components/leibox/LeiBoxComposer.tsx";
import { AssistantMessage, UserBubble } from "./components/MessageItem.tsx";
import { ProjectContext } from "./components/ProjectPanel.tsx";
import { SessionDrawer } from "./components/SessionDrawer.tsx";
import { SettingsDialog } from "./components/SettingsDialog.tsx";
import {
  hasFinalReply,
  errorMessage,
  applyEvent,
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
  return document.startViewTransition(() => flushSync(update)).updateCallbackDone;
}

/* ---------- Theme ---------- */

function useTheme() {
  const [choice, setChoice] = useState<ThemeChoice>(() => {
    const saved = readPref("cocraft.theme");
    return saved === "light" || saved === "dark" ? saved : "system";
  });
  const systemDark = useMedia("(prefers-color-scheme: dark)");
  const dark = choice === "dark" || (choice === "system" && systemDark);
  useEffect(() => {
    const root = document.documentElement;
    root.classList.toggle("dark", dark);
    root.dataset.theme = dark ? "dark" : "light";
    document
      .querySelector('meta[name="theme-color"]')
      ?.setAttribute("content", dark ? "#151412" : "#f6f5f1");
  }, [dark]);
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
    const onScroll = () => {
      const distance = element.scrollHeight - element.scrollTop - element.clientHeight;
      stick.current = distance < 48;
      setAway(distance > 160);
    };
    const observer = new ResizeObserver(() => {
      if (stick.current) element.scrollTop = element.scrollHeight;
      else onScroll();
    });
    element.addEventListener("scroll", onScroll, { passive: true });
    observer.observe(inner);
    return () => {
      element.removeEventListener("scroll", onScroll);
      observer.disconnect();
    };
  }, [active]);

  const toBottom = useCallback((smooth = true) => {
    const element = scroller.current;
    if (!element) return;
    stick.current = true;
    element.scrollTo({ top: element.scrollHeight, behavior: smooth ? "smooth" : "instant" });
  }, []);

  return { scroller, content, away, toBottom };
}

/* ---------- App ---------- */

type Load = "idle" | "loading" | "missing" | "error";

export function App({ initialDraft }: { initialDraft: GuestDraft }) {
  const { user } = useAccount();
  const [theme, setTheme] = useTheme();
  const isDesktop = useMedia("(min-width: 768px) and (hover: hover)");

  const [catalog, setCatalog] = useState<ModelCatalog | null>(null);
  const [catalogError, setCatalogError] = useState<string | null>(null);
  const [modelKey, setModelKey] = useState<string>(() => readPref("cocraft.model") ?? "");
  const [effort, setEffort] = useState<ThinkingLevel | "">("");
  const [text, setText] = useState(initialDraft.text);
  const [picked, setPicked] = useState<AgentProfile>();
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
  const [preferences, setPreferences] = useState(() => readPreferences(user.id));
  useEffect(() => {
    const sync = () => setPreferences(readPreferences(user.id));
    window.addEventListener("storage", sync);
    return () => window.removeEventListener("storage", sync);
  }, [user.id]);
  const updatePreferences = useCallback(
    (next: Preferences) => {
      if (!savePreferences(user.id, next)) return false;
      setPreferences(next);
      return true;
    },
    [user.id],
  );
  const [chosenSkills, setChosenSkills] = useState<SkillId[]>(initialDraft.skillIds);

  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [sessionsError, setSessionsError] = useState<string | null>(null);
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
  const [sessionId, setSessionId] = useState<string | null>(sessionFromPath);
  useEffect(() => setFull(false), [sessionId]);
  const [plan, setPlan] = useState(false);
  const [goal, setGoal] = useState("");
  const [budget, setBudget] = useState("");
  const [editingGoal, setEditingGoal] = useState<string | null>(null);
  useLayoutEffect(() => {
    setEditingGoal(null);
    setPlan(!!sessionId && readPref("cocraft.plan." + sessionId) === "on");
    setBudget(sessionId ? (readPref("cocraft.goalBudget." + sessionId) ?? "") : "");
    setGoal(sessionId ? (readPref("cocraft.goal." + sessionId) ?? "") : "");
  }, [sessionId]);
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
  const [loadError, setLoadError] = useState("");

  const [files, setFiles] = useState<DraftFile[]>([]);
  const [preparing, setPreparing] = useState("");
  const [browse, setBrowse] = useState(false);
  const forkTarget = useRef<{ key: string; to: string } | null>(null);
  const [preview, setPreview] = useState<Preview>();
  const [completedTool, setCompletedTool] = useState<{ runId: string }>();
  const [reconnecting, setReconnecting] = useState(false);
  useEffect(() => {
    setPreview(undefined);
    setBrowse(false);
    setCompletedTool(undefined);
  }, [sessionId]);
  const [attachmentUpload, setAttachmentUpload] = useState<AttachmentUpload>();
  const [artifacts, setArtifacts] = useState<{ sessionId: string; files: SessionFile[] }>();
  const admitting = useRef(false);
  const [drawer, setDrawer] = useState(false);
  const [settings, setSettings] = useState<SettingsTab | null>(null);

  const composer = useRef<LeiBoxComposerHandle>(null);
  const following = useRef<{ runId: string; close: () => void } | null>(null);
  const skipLoad = useRef<string | null>(null);
  const queue = useRef<RunEvent[]>([]);
  const frame = useRef(0);

  const empty = !sessionId && turns.length === 0;
  const { scroller, content, away, toBottom } = useStickToBottom(!empty);
  const live = turns.find(
    (turn): turn is AssistantTurn => turn.kind === "assistant" && isLive(turn),
  );

  /* ----- Catalog and sessions ----- */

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

  const loadSessions = useCallback(() => {
    api
      .sessions()
      .then(({ sessions }) => {
        setSessions(sessions);
        setSessionsError(null);
      })
      .catch((error: unknown) => setSessionsError(describeError(error)));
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

  const navigate = useCallback((id: string | null, replace = false) => {
    const path = id ? HOME + "c/" + id : HOME;
    if (location.pathname + location.search !== path) {
      history[replace ? "replaceState" : "pushState"](null, "", path);
    }
    setSessionId(id);
  }, []);

  useEffect(() => {
    const onPop = () => setSessionId(sessionFromPath());
    addEventListener("popstate", onPop);
    return () => removeEventListener("popstate", onPop);
  }, []);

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
        const { messages } = await api.messages(sessionId);
        let next = turnsFromMessages(messages);
        const lastUser = next.findLast((turn): turn is UserTurn => turn.kind === "user");
        if (lastUser?.runId) {
          const run = await api.run(lastUser.runId);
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
  }, [sessionId, follow, toBottom]);

  const lastOffered = useRef<string | undefined>(undefined);
  const activeRunId = live?.runId;
  useEffect(() => {
    if (!sessionId) return;
    let cancelled = false;
    api
      .sessionFiles(sessionId)
      .then(({ files }) => {
        if (cancelled) return;
        setArtifacts({ sessionId, files });
        const output = files.findLast((file) => file.runId === completedTool?.runId);
        if (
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
        if (!cancelled) toast("error", "附件列表读取失败：" + describeError(error));
      });
    return () => {
      cancelled = true;
    };
  }, [sessionId, activeRunId, completedTool]);

  /* ----- Sending ----- */

  const send = useCallback(
    async (
      input: string,
      skillIds: SkillId[] = [],
      uploads: DraftFile[] = [],
      planMode = plan,
      executePlanId?: string,
      checkpointRunId?: string,
      advanceGoal = false,
    ) => {
      if (!input.trim() || live || admitting.current) return;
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
          if (sessionFromPath() !== targetSession) return;
          setTurns((current) => [...current, optimistic]);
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
        if (sessionFromPath() !== sessionId) return;
        if (!id) {
          const newSession = await api.createSession();
          if (sessionFromPath() !== sessionId) return;
          id = newSession.id;
          writePref("cocraft.goal." + id, goal || null);
          writePref("cocraft.goalBudget." + id, budget || null);
          writePref("cocraft.plan." + id, plan ? "on" : null);
          skipLoad.current = id;
          navigate(id);
        }
        for (const upload of uploads) {
          if (sessionFromPath() !== id) return;
          uploading = upload;
          setAttachmentUpload({ fileId: upload.id });
          await api.uploadFile(id, upload.id, upload.file, upload.kind === "text");
        }
        uploading = undefined;
        setAttachmentUpload(undefined);
        if (sessionFromPath() !== id) return;
        if (uploads.length) await showUserTurn(id);
        if (sessionFromPath() !== id) return;
        setPreparing("正在启动模型");
        const run = await api.startRun(id, {
          approvalMode: planMode ? "ask" : approvalMode,
          interactive: true,
          input,
          model: effectiveKey,
          context: forRun(preferences),
          planMode,
          ...(checkpointRunId ? { checkpointRunId } : {}),
          ...(executePlanId ? { executePlanId } : {}),
          ...(goal ? { goal } : {}),
          ...(advanceGoal
            ? { advanceGoal: true, ...(budget ? { goalTokenBudget: Number(budget) } : {}) }
            : {}),
          ...(activeEffort ? { options: { thinkingLevel: activeEffort } } : {}),
          ...(skillIds.length ? { skillIds } : {}),
        });
        if (sessionFromPath() !== id) return;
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
        if (id === sessionFromPath()) {
          const message = describeError(error);
          setTurns((current) => current.filter((turn) => turn !== optimistic));
          setText(previousText);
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
      approvalMode,
      plan,
      goal,
      budget,
      preferences,
      chosenSkills,
      files,
      follow,
      live,
      loadSessions,
      effectiveKey,
      bound,
      navigate,
      selectedProfile,
      sessionId,
      text,
      toBottom,
    ],
  );

  const submit = useCallback(() => {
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
    const attachments = files.map((file) => ({ fileId: file.id, name: file.name }));
    void send(composeInput(text, attachments), chosenSkills, files);
  }, [chosenSkills, files, send, text, preferences, updatePreferences]);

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

  const lastTurn = turns.at(-1);
  const canResumeGoal =
    lastTurn?.kind === "assistant" &&
    lastTurn.goalPaused &&
    inputOf(lastTurn.runId)?.goal === goal &&
    latestTasks(lastTurn)?.tasks.some((t) => t.status !== "done");
  const resend = (runId: string) => {
    const previous = inputOf(runId);
    if (previous)
      void send(
        previous.text,
        previous.skillIds,
        [],
        !!previous.planMode,
        previous.executePlanId,
        previous.checkpointRunId,
      );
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

  const newChat = useCallback(() => {
    setDrawer(false);
    setPlan(false);
    setGoal("");
    setBudget("");
    setEditingGoal(null);
    setText("");
    setFiles([]);
    setChosenSkills([]);
    transition(() => navigate(null));
  }, [navigate]);

  const openSession = (id: string) => {
    setDrawer(false);
    if (id !== sessionId) {
      setText((current) => (presetFor(agentMention(current)) ? agentBody(current) : current));
      navigate(id);
    }
  };

  const renameSession = async (id: string, title: string) => {
    try {
      const updated = await api.renameSession(id, title);
      setSessions((current) => current?.map((item) => (item.id === id ? updated : item)) ?? null);
    } catch (error) {
      toast("error", describeError(error));
    }
  };

  const deleteSession = async (id: string) => {
    try {
      await api.deleteSession(id);
      writePref("cocraft.plan." + id, null);
      writePref("cocraft.goal." + id, null);
      writePref("cocraft.goalBudget." + id, null);
      setSessions((current) => current?.filter((item) => item.id !== id) ?? null);
      if (id === sessionId) newChat();
      toast("success", "对话已删除");
    } catch (error) {
      toast("error", describeError(error));
    }
  };

  const currentChat = sessions?.find((item) => item.id === sessionId);
  const title = currentChat?.projectName
    ? currentChat.projectName + " / " + (currentChat.title ?? "新对话")
    : currentChat?.title;
  const sessionFiles = artifacts?.sessionId === sessionId ? artifacts?.files : undefined;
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

  const composerBox = (
    <Composer
      account={user.id}
      approvalMode={approvalMode}
      chooseApproval={chooseApproval}
      handle={composer}
      text={text}
      onText={setText}
      files={files}
      attachmentUpload={attachmentUpload}
      onFiles={addFiles}
      onRemoveFile={removeFile}
      onSubmit={submit}
      busy={Boolean(live)}
      disabled={!!preparing}
      stopping={Boolean(live?.stopping)}
      onStop={stop}
      profiles={profiles}
      bound={bound}
      manageAgents={() => setSettings("agents")}
      manageSkills={() => setSettings("skills")}
      modelKey={effectiveKey}
      onModel={chooseModel}
      effort={activeEffort ?? ""}
      onEffort={setEffort}
      enterSends={isDesktop}
      skills={skills}
      recentSkills={
        turns.findLast(
          (turn): turn is UserTurn =>
            turn.kind === "user" && !!turn.skillIds?.some((id) => id.startsWith("user-")),
        )?.skillIds
      }
      skillIds={chosenSkills}
      plan={plan}
      goal={goal}
      endGoal={() => changeGoal("")}
      onMode={(mode) => {
        if (mode === "goal") setEditingGoal(goal);
        else {
          changePlan(!plan);
          requestAnimationFrame(() => composer.current?.focus());
        }
      }}
      onManage={user.admin ? () => setSettings("plugins") : undefined}
      onSkill={(ids) => {
        setChosenSkills(ids);
        requestAnimationFrame(() => composer.current?.focus());
      }}
    />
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
          "relative flex h-dvh flex-col overflow-hidden bg-bg text-fg",
          empty && "studio-home",
        )}
      >
        <Header
          documents={
            sessionId ? (
              <SessionDocuments
                key={sessionId}
                sessionId={sessionId}
                files={sessionFiles ?? []}
                onBrowse={() => setBrowse(true)}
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
                onSaved={(file) =>
                  setArtifacts((current) =>
                    current?.sessionId === sessionId
                      ? { sessionId, files: [...current.files, file] }
                      : current,
                  )
                }
              />
            ) : null
          }
          title={empty ? null : title}
          onHome={newChat}
          onHistory={() => {
            setDrawer(true);
            loadSessions();
          }}
          onNewChat={empty ? undefined : newChat}
          onSettings={setSettings}
          theme={theme}
          onTheme={setTheme}
        />

        <div className="relative flex min-h-0 flex-1">
          <OpenPreview.Provider value={setPreview}>
            <main
              className={cx(
                "relative flex min-w-0 min-h-0 flex-1 flex-col",
                empty && "overflow-y-auto",
              )}
            >
              {!empty && (
                <TeamBar
                  sessionId={sessionId ?? undefined}
                  key={sessionId}
                  turns={turns}
                  draft={mentioned}
                  resume={(label) => {
                    changePlan(false);
                    edit("@【" + label + "】 " + agentBody(text), chosenSkills);
                  }}
                  editing={settings === "agents"}
                  settings={() => setSettings("agents")}
                  choose={(a) => {
                    setPicked(a);
                    edit("@【" + agentLabel(a) + "】 " + agentBody(text), chosenSkills);
                  }}
                />
              )}
              {empty ? (
                <HomeIntro />
              ) : (
                <div
                  ref={scroller}
                  className="min-h-0 flex-1 overflow-y-auto"
                  style={{ scrollbarGutter: "stable" }}
                >
                  <div
                    ref={content}
                    className="workbench-column workbench-thread flex flex-col gap-6 pt-5 pb-8"
                  >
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
                          onClick={newChat}
                          className="h-10 cursor-pointer rounded-full bg-ink px-5 text-sm font-medium text-on-ink transition-[opacity,transform] hover:opacity-90 active:scale-[0.97]"
                        >
                          开始新对话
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
                          onEdit={(value) => {
                            if (turn.planMode) changePlan(true);
                            edit(value, turn.skillIds);
                          }}
                        />
                      ) : (
                        <AssistantMessage
                          key={turn.id}
                          turn={turn}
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
                                    false,
                                    continueTasks ? undefined : turn.runId,
                                    continueTasks ? turn.runId : undefined,
                                    continueTasks && !!canResumeGoal,
                                  );
                                }
                              : undefined
                          }
                          reconnecting={reconnecting}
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
                  empty ? "mb-auto pb-8 sm:pb-12" : "pb-4 sm:pb-6",
                )}
              >
                {!empty && (
                  <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-x-0 -top-10 h-10 bg-gradient-to-b from-transparent to-bg"
                  />
                )}
                {!empty && (
                  <button
                    type="button"
                    aria-label="回到底部"
                    onClick={() => toBottom()}
                    className={cx(
                      "absolute -top-14 left-1/2 z-10 flex size-10 -translate-x-1/2 cursor-pointer items-center justify-center rounded-full bg-panel text-fg shadow-lift ring-1 ring-line transition-[opacity,transform] duration-200 hover:-translate-y-0.5 active:scale-95",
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
                            <button title={goal} onClick={() => setEditingGoal(goal)}>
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
                                      plan,
                                      undefined,
                                      undefined,
                                      !plan,
                                    )
                                  }
                                >
                                  {plan ? "制定计划" : "推进目标"}
                                </button>
                              )}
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
                    {composerBox}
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
                    {lastUsage && (
                      <button
                        className="mx-auto mt-1 flex cursor-pointer items-center gap-2 text-[11px] tabular-nums text-muted hover:text-fg"
                        onClick={() => setSettings("context")}
                      >
                        <span>
                          上下文约 {Math.ceil((lastUsage.estimatedTokens / lastUsage.window) * 100)}
                          %
                        </span>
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
                  {empty && (
                    <Starters skills={skills ?? []} edit={start} imageName={imageModels[0]?.name} />
                  )}
                  {empty && (
                    <HomeShelf
                      sessions={sessions}
                      onOpen={openSession}
                      onAll={() => {
                        setDrawer(true);
                        loadSessions();
                      }}
                    />
                  )}
                </div>
              </div>
            </main>
          </OpenPreview.Provider>
          {preview && (
            <PreviewPane
              key={preview.url ?? preview.name + preview.text}
              item={preview}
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
                            if (sessionFromPath() !== sessionId || admitting.current) return;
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
          {sessionId && browse && (
            <FileBrowser
              key={sessionId}
              sessionId={sessionId}
              files={sessionFiles ?? []}
              projectId={currentChat?.projectId}
              selected={preview?.url}
              close={() => setBrowse(false)}
              onPreview={setPreview}
              useFile={(file) => {
                if (sessionFromPath() !== sessionId) return;
                const latest = fileHistory(sessionFiles ?? [], file.id).at(-1) ?? file;
                const duplicate = sessionFiles?.some(
                  (f) => f.name === latest.name && f.id !== latest.id,
                );
                const ref =
                  "「" + latest.name + (duplicate ? "（附件 ID " + latest.id + "）" : "") + "」";
                setText((value) =>
                  value.includes(ref) ? value : appendPrompt(value, "参考" + ref + "，"),
                );
                setPreview(undefined);
                if (matchMedia("(max-width:1023px)").matches) setBrowse(false);
                requestAnimationFrame(() => composer.current?.focus());
              }}
              refresh={() => setCompletedTool({ runId: "project" })}
            />
          )}
        </div>
      </div>

      <SessionDrawer
        reload={() => {
          loadSessions();
          setCompletedTool({ runId: "project" });
        }}
        open={drawer}
        onOpenChange={setDrawer}
        sessions={sessions}
        loadError={sessionsError}
        activeId={sessionId}
        onOpen={openSession}
        onNewChat={newChat}
        onRename={renameSession}
        onDelete={deleteSession}
      />
      <SettingsDialog
        skills={skills ?? []}
        current={chosenSkills}
        apply={(ids) => {
          setChosenSkills(ids);
          setSettings(null);
          requestAnimationFrame(() => composer.current?.focus());
        }}
        agents={
          <Agents
            auto={(label) => {
              setPicked(undefined);
              changePlan(false);
              edit("@【" + label + "】 " + agentBody(text), chosenSkills);
              setSettings(null);
            }}
            choose={(a) => {
              setPicked(a);
              setText("@【" + agentLabel(a) + "】 " + agentBody(text));
              setSettings(null);
            }}
          />
        }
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
                void send("继续项目中未完成的任务", [], [], false, undefined, id);
              }}
            />
          )
        }
        context={{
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
          setChosenSkills((current) => [...new Set([...current, skillId])]);
          setSettings(null);
        }}
      />
      {!settings && <Toasts />}
    </Tooltip.Provider>
  );
}

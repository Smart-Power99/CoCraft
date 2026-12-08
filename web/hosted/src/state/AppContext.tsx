import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { api } from "../api/client";
import { isApiError, type Me, type RoomSummary, type Skill } from "../api/types";
import { currentPathWithSearch, navigate, parseLocation, sanitizeNextPath } from "../lib/router";
import { formatErrorMessage } from "../lib/validation";

type AppContextValue = {
  booting: boolean;
  bootError: string;
  retryBoot: () => void;
  needsSetup: boolean;
  me: Me | null;
  skills: Skill[];
  skillsFailed: boolean;
  managedTools: boolean;
  loadSkills: () => Promise<void>;
  rooms: RoomSummary[];
  roomsLoading: boolean;
  roomsLoaded: boolean;
  roomsError: string;
  sessionExpiredNotice: boolean;
  globalQuotaExhausted: boolean;
  globalQuotaBannerVisible: boolean;
  liveAnnouncement: string;
  announce: (text: string) => void;
  setMe: (me: Me | null) => void;
  markSetupComplete: () => void;
  clearSessionExpiredNotice: () => void;
  reportGlobalQuotaExhausted: () => void;
  dismissGlobalQuotaBanner: () => void;
  refreshMe: () => Promise<Me | null>;
  refreshRooms: () => Promise<void>;
  scheduleRefreshRooms: () => void;
  markRoomUnreadLocal: (roomId: string, unread: boolean) => void;
  completeAuth: (me: Me, redirectTo?: string | null) => Promise<void>;
  handleUnauthenticated: (showExpired?: boolean) => void;
  logout: (options?: { redirectToLogin?: boolean }) => Promise<void>;
};

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: ReactNode }) {
  const [booting, setBooting] = useState(true);
  const [bootError, setBootError] = useState("");
  const [bootAttempt, setBootAttempt] = useState(0);
  const retryBoot = useCallback(() => { setBooting(true); setBootError(""); setBootAttempt(value => value + 1); }, []);
  const [needsSetup, setNeedsSetup] = useState(false);
  const [me, setMeState] = useState<Me | null>(null);
  const [skills, setSkills] = useState<Skill[]>([]);
  const [skillsFailed, setSkillsFailed] = useState(false);
  const [managedTools, setManagedTools] = useState(false);
  const [rooms, setRooms] = useState<RoomSummary[]>([]);
  const [roomsLoading, setRoomsLoading] = useState(false);
  const [roomsLoaded, setRoomsLoaded] = useState(false);
  const [roomsError, setRoomsError] = useState("");
  const [sessionExpiredNotice, setSessionExpiredNotice] = useState(false);
  const [globalQuotaExhausted, setGlobalQuotaExhausted] = useState(false);
  const [globalQuotaDismissed, setGlobalQuotaDismissed] = useState(false);
  const [liveAnnouncement, setLiveAnnouncement] = useState("");

  const meRef = useRef<Me | null>(null);
  const refreshRoomsTimerRef = useRef<number | null>(null);
  const liveClearTimerRef = useRef<number | null>(null);

  const setMe = useCallback((nextMe: Me | null) => {
    meRef.current = nextMe;
    setMeState(nextMe);
  }, []);

  const announce = useCallback((text: string) => {
    setLiveAnnouncement("");
    if (liveClearTimerRef.current !== null) {
      window.clearTimeout(liveClearTimerRef.current);
    }
    liveClearTimerRef.current = window.setTimeout(() => {
      setLiveAnnouncement(text);
    }, 30);
  }, []);

  const handleUnauthenticated = useCallback((showExpired = true) => {
    setMe(null);
    setRooms([]);
    setRoomsLoaded(false);
    setRoomsError("");
    const route = parseLocation();
    if (route.name === "invite" || route.name === "setup") {
      return;
    }
    if (showExpired) {
      setSessionExpiredNotice(true);
    }
    if (route.name === "login") {
      return;
    }
    const next = sanitizeNextPath(currentPathWithSearch());
    const target = next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login";
    navigate(target, { replace: true });
  }, [setMe]);

  const refreshMe = useCallback(async (): Promise<Me | null> => {
    try {
      const res = await api.getMe();
      setMe(res.me);
      return res.me;
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(meRef.current !== null);
      }
      return null;
    }
  }, [handleUnauthenticated, setMe]);

  const refreshRooms = useCallback(async () => {
    if (!meRef.current) return;
    setRoomsLoading(true);
    setRoomsError("");
    try {
      const res = await api.getRooms();
      setRooms(res.rooms);
      setRoomsLoaded(true);
    } catch (err) {
      if (isApiError(err) && err.status === 401) {
        handleUnauthenticated(true);
      } else setRoomsError(formatErrorMessage(err, "无法读取房间列表，请重试。"));
    } finally {
      setRoomsLoading(false);
    }
  }, [handleUnauthenticated]);

  const scheduleRefreshRooms = useCallback(() => {
    if (refreshRoomsTimerRef.current !== null) {
      window.clearTimeout(refreshRoomsTimerRef.current);
    }
    refreshRoomsTimerRef.current = window.setTimeout(() => {
      refreshRoomsTimerRef.current = null;
      void refreshRooms();
    }, 2000);
  }, [refreshRooms]);

  const loadSkills = useCallback(async () => {
    try {
      const res = await api.getSkills();
      setSkills(res.skills);
      setManagedTools(res.managed === true);
      setSkillsFailed(false);
    } catch {
      setSkillsFailed(true);
    }
  }, []);

  const completeAuth = useCallback(
    async (nextMe: Me, redirectTo?: string | null) => {
      setNeedsSetup(false);
      setSessionExpiredNotice(false);
      setMe(nextMe);
      await Promise.all([loadSkills(), refreshRooms()]);
      if (redirectTo !== undefined) {
        const safe = sanitizeNextPath(redirectTo ?? null);
        navigate(safe ?? "/", { replace: true });
      }
    },
    [loadSkills, refreshRooms, setMe],
  );

  const logout = useCallback(
    async (options?: { redirectToLogin?: boolean }) => {
      const redirectToLogin = options?.redirectToLogin ?? true;
      try {
        await api.logout();
      } catch {
        // ignore logout network errors and clear local session
      }
      setMe(null);
      setRooms([]);
      setRoomsLoaded(false);
      setGlobalQuotaExhausted(false);
      setGlobalQuotaDismissed(false);
      setSessionExpiredNotice(false);
      if (redirectToLogin) {
        navigate("/login", { replace: true });
      }
    },
    [setMe],
  );

  const markRoomUnreadLocal = useCallback((roomId: string, unread: boolean) => {
    setRooms((prev) =>
      prev.map((item) => (item.id === roomId ? { ...item, unread } : item)),
    );
  }, []);

  const reportGlobalQuotaExhausted = useCallback(() => {
    setGlobalQuotaExhausted(true);
    setGlobalQuotaDismissed(false);
  }, []);

  const dismissGlobalQuotaBanner = useCallback(() => {
    setGlobalQuotaDismissed(true);
  }, []);

  const markSetupComplete = useCallback(() => {
    setNeedsSetup(false);
  }, []);

  const clearSessionExpiredNotice = useCallback(() => {
    setSessionExpiredNotice(false);
  }, []);

  // Initial boot sequence: check /api/setup -> /api/me -> /api/skills + /api/rooms
  useEffect(() => {
    let active = true;
    async function boot() {
      try {
        const setup = await api.getSetup();
        if (!active) return;
        setNeedsSetup(setup.needsSetup);
        const route = parseLocation();
        if (setup.needsSetup) {
          if (route.name !== "setup") {
            navigate("/setup", { replace: true });
          }
          setBooting(false);
          return;
        }
        if (route.name === "setup") {
          navigate("/login", { replace: true });
        }

        try {
          const { me: currentMe } = await api.getMe();
          if (!active) return;
          setMe(currentMe);
          await Promise.all([loadSkills(), refreshRooms()]);
          if (!active) return;
          const postRoute = parseLocation();
          if (postRoute.name === "login") {
            navigate(postRoute.next ?? "/", { replace: true });
          }
        } catch (err) {
          if (!active) return;
          if (isApiError(err) && err.status === 401) {
            setMe(null);
            const cur = parseLocation();
            if (cur.name !== "login" && cur.name !== "invite") {
              const next = sanitizeNextPath(currentPathWithSearch());
              const target = next && next !== "/" ? `/login?next=${encodeURIComponent(next)}` : "/login";
              navigate(target, { replace: true });
            }
          } else setBootError(formatErrorMessage(err, "无法读取登录状态，请重试。"));
        }
      } catch (error) {
        if (active) setBootError(formatErrorMessage(error, "暂时无法连接服务，请重试。"));
      } finally {
        if (active) setBooting(false);
      }
    }
    void boot();
    return () => {
      active = false;
    };
  }, [bootAttempt, loadSkills, refreshRooms, setMe]);

  // Refresh room list whenever returning to foreground
  useEffect(() => {
    const onVisibility = () => {
      if (document.visibilityState === "visible" && meRef.current) {
        void refreshRooms();
      }
    };
    document.addEventListener("visibilitychange", onVisibility);
    return () => document.removeEventListener("visibilitychange", onVisibility);
  }, [refreshRooms]);

  useEffect(() => {
    return () => {
      if (refreshRoomsTimerRef.current !== null) {
        window.clearTimeout(refreshRoomsTimerRef.current);
      }
      if (liveClearTimerRef.current !== null) {
        window.clearTimeout(liveClearTimerRef.current);
      }
    };
  }, []);

  const globalQuotaBannerVisible =
    globalQuotaExhausted && !globalQuotaDismissed;

  const value = useMemo<AppContextValue>(
    () => ({
      booting,
      bootError, retryBoot,
      needsSetup,
      me,
      skills,
      skillsFailed,
      managedTools,
      loadSkills,
      rooms,
      roomsLoading,
      roomsLoaded,
      roomsError,
      sessionExpiredNotice,
      globalQuotaExhausted,
      globalQuotaBannerVisible,
      liveAnnouncement,
      announce,
      setMe,
      markSetupComplete,
      clearSessionExpiredNotice,
      reportGlobalQuotaExhausted,
      dismissGlobalQuotaBanner,
      refreshMe,
      refreshRooms,
      scheduleRefreshRooms,
      markRoomUnreadLocal,
      completeAuth,
      handleUnauthenticated,
      logout,
    }),
    [
      booting,
      bootError, retryBoot,
      needsSetup,
      me,
      skills,
      skillsFailed,
      managedTools,
      loadSkills,
      rooms,
      roomsLoading,
      roomsLoaded,
      roomsError,
      sessionExpiredNotice,
      globalQuotaExhausted,
      globalQuotaBannerVisible,
      liveAnnouncement,
      announce,
      setMe,
      markSetupComplete,
      clearSessionExpiredNotice,
      reportGlobalQuotaExhausted,
      dismissGlobalQuotaBanner,
      refreshMe,
      refreshRooms,
      scheduleRefreshRooms,
      markRoomUnreadLocal,
      completeAuth,
      handleUnauthenticated,
      logout,
    ],
  );

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) {
    throw new Error("useApp must be used inside AppProvider");
  }
  return ctx;
}

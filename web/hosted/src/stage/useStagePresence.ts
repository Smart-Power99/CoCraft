import { useEffect, useMemo, useState } from "react";
import { artifactsApi, type Presence, type PresenceInput, type StageView } from "../api/artifacts";

const HEARTBEAT = 15_000;
const EXPIRY = 45_000;
const RATE_WINDOW_MS = 1_100;
const RATE_MAX_REQUESTS = 2;

type Reporter = {
  report: (update: PresenceInput) => void;
  cancel: () => void;
};

// Share one 2-req/window reporter per room so rapid switches stay within server rate limits (2/s).
const reporters = new Map<string, Reporter>();

function getPresenceReporter(roomId: string): Reporter {
  const existing = reporters.get(roomId);
  if (existing) return existing;

  let pending: PresenceInput | null = null;
  let running = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const sentAt: number[] = [];

  function nextAllowedAt(now: number): number {
    while (sentAt.length > 0 && now - sentAt[0]! >= RATE_WINDOW_MS) {
      sentAt.shift();
    }
    if (sentAt.length < RATE_MAX_REQUESTS) return now;
    return sentAt[0]! + RATE_WINDOW_MS;
  }

  function schedule() {
    clearTimeout(timer);
    if (!pending || running || document.visibilityState !== "visible") return;
    const delay = Math.max(0, nextAllowedAt(Date.now()) - Date.now());
    timer = setTimeout(() => {
      const update = pending;
      if (!update || document.visibilityState !== "visible") return;
      pending = null;
      running = true;
      sentAt.push(Date.now());
      void artifactsApi
        .postPresence(roomId, update)
        .catch(() => undefined)
        .finally(() => {
          running = false;
          schedule();
        });
    }, delay);
  }

  const reporter: Reporter = {
    report(update: PresenceInput) {
      pending = update;
      schedule();
    },
    cancel() {
      pending = null;
      clearTimeout(timer);
    },
  };
  reporters.set(roomId, reporter);
  return reporter;
}

export function useStagePresence(
  roomId: string,
  artifactId: string,
  view: StageView,
  blockId: string | null,
  active: boolean,
) {
  useEffect(() => {
    if (!active) return;
    const reporter = getPresenceReporter(roomId);
    const report = () =>
      reporter.report({ artifactId, view, blockId, activity: blockId ? "editing" : "viewing" });
    report();
    const interval = setInterval(report, HEARTBEAT);
    document.addEventListener("visibilitychange", report);
    return () => {
      clearInterval(interval);
      reporter.cancel();
      document.removeEventListener("visibilitychange", report);
    };
  }, [active, artifactId, blockId, roomId, view]);
}

export function useActivePresence(presence: Presence[] | undefined): Presence[] {
  const [time, setTime] = useState(Date.now);
  const now = Math.max(time, Date.now());
  const active = (presence ?? []).filter((entry) => Date.parse(entry.at) + EXPIRY > now);
  const expires = Math.min(...active.map(({ at }) => Date.parse(at) + EXPIRY));
  useEffect(() => {
    if (!Number.isFinite(expires)) return;
    const timer = setTimeout(() => setTime(Date.now()), Math.max(0, expires - Date.now()));
    return () => clearTimeout(timer);
  }, [expires]);
  return useMemo(
    () =>
      active.slice().sort((a, b) => {
        const aEdit = a.activity === "editing" ? 0 : 1;
        const bEdit = b.activity === "editing" ? 0 : 1;
        if (aEdit !== bEdit) return aEdit - bEdit;
        return Date.parse(b.at) - Date.parse(a.at);
      }),
    [active],
  );
}

export function useEditingPresence(
  presence: Presence[] | undefined,
  artifactId: string,
  meId: string,
) {
  const active = useActivePresence(presence);
  return useMemo(() => {
    const labels = new Map<string, Presence[]>();
    for (const entry of active) {
      if (entry.artifactId !== artifactId || entry.userId === meId) continue;
      if (entry.activity !== "editing" || !entry.blockId) continue;
      const current = labels.get(entry.blockId) ?? [];
      current.push(entry);
      labels.set(entry.blockId, current);
    }
    return labels;
  }, [active, artifactId, meId]);
}

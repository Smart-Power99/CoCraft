import { useEffect, useMemo, useState } from "react";
import { artifactsApi, type Presence, type PresenceInput, type StageView } from "../api/artifacts";

const HEARTBEAT = 15_000;
const EXPIRY = 45_000;
const REPORT_INTERVAL = 550;

// Throttle rapid focus changes to two reports per second and send them in order.
function presenceReporter(roomId: string) {
  let pending: PresenceInput | null = null;
  let running = false;
  let lastSent = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  function schedule() {
    clearTimeout(timer);
    if (!pending || running || document.visibilityState !== "visible") return;
    timer = setTimeout(() => {
      const update = pending;
      if (!update || document.visibilityState !== "visible") return;
      pending = null;
      running = true;
      lastSent = Date.now();
      void artifactsApi
        .postPresence(roomId, update)
        .catch(() => undefined)
        .finally(() => {
          running = false;
          schedule();
        });
    }, Math.max(0, lastSent + REPORT_INTERVAL - Date.now()));
  }

  return {
    report(update: PresenceInput) {
      pending = update;
      schedule();
    },
    cancel() {
      pending = null;
      clearTimeout(timer);
    },
  };
}

export function useStagePresence(
  roomId: string,
  artifactId: string,
  view: StageView,
  blockId: string | null,
  active: boolean,
) {
  const reporter = useMemo(() => presenceReporter(roomId), [roomId]);
  useEffect(() => {
    if (!active) return;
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
  }, [active, artifactId, blockId, reporter, view]);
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

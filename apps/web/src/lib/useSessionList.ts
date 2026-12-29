import { useCallback, useEffect, useRef, useState } from "react";
import type { Session } from "@cocraft/protocol";
import { api, describeError } from "../api.ts";
import { combineSessions } from "./session-list.ts";
const pageSize = 100;

export function useSessionList(activeId: string | null) {
  const [sessions, setSessions] = useState<Session[] | null>(null);
  const [sessionsError, fail] = useState<string | null>(null);
  const [hasMore, setMore] = useState(false);
  const [loading, setLoading] = useState(false);
  const request = useRef(0);
  const pages = useRef(1);
  const retryAppend = useRef(false);
  // Deep links can point outside the loaded pages. Keep the project context available.
  useEffect(() => {
    if (!activeId || !hasMore || !sessions || sessions.some((item) => item.id === activeId)) return;
    let live = true;
    api
      .session(activeId)
      .then((item) => {
        if (live) setSessions((current) => combineSessions(current ?? [], [item]));
      })
      .catch((error) => {
        if (live) {
          retryAppend.current = false;
          fail(describeError(error));
        }
      });
    return () => {
      live = false;
    };
  }, [activeId, hasMore, sessions]);
  const loadSessions = useCallback((append = false) => {
    const ticket = ++request.current;
    setLoading(true);
    fail(null);
    async function read() {
      const records: Session[] = [];
      const end = pages.current + Number(append);
      for (let i = append ? pages.current : 0; i < end; i++) {
        const page = (await api.sessions(pageSize + 1, i * pageSize)).sessions;
        if (request.current !== ticket) return;
        records.push(...page.slice(0, pageSize));
        if (page.length <= pageSize || i + 1 === end) {
          pages.current = i + 1;
          setMore(page.length > pageSize);
          setSessions((previous) => combineSessions(append ? (previous ?? []) : [], records));
          return;
        }
      }
    }
    void read()
      .catch((error) => {
        if (ticket === request.current) {
          retryAppend.current = append;
          fail(describeError(error));
        }
      })
      .finally(() => {
        if (ticket === request.current) setLoading(false);
      });
  }, []);
  const retrySessions = () => loadSessions(retryAppend.current);
  return { sessions, setSessions, retrySessions, sessionsError, loadSessions, hasMore, loading };
}

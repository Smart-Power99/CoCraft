import { useEffect, useState } from "react";

export type Route =
  | { name: "setup" }
  | { name: "login"; next: string | null }
  | { name: "invite"; token: string }
  | { name: "rooms" }
  | { name: "room"; roomId: string }
  | { name: "chat"; roomId: string }
  | { name: "settings"; section: string | null };

const listeners = new Set<() => void>();

export function sanitizeNextPath(raw: string | null): string | null {
  if (!raw) return null;
  if (!raw.startsWith("/") || raw.startsWith("//")) return null;
  if (raw === "/login" || raw.startsWith("/login?") || raw === "/setup") return null;
  return raw;
}

export function parseLocation(pathname = window.location.pathname, search = window.location.search): Route {
  if (pathname === "/setup") return { name: "setup" };
  if (pathname === "/login") {
    const params = new URLSearchParams(search);
    return { name: "login", next: sanitizeNextPath(params.get("next")) };
  }
  if (pathname === "/settings") return { name: "settings", section: new URLSearchParams(search).get("section") };

  const inviteMatch = pathname.match(/^\/invite\/([^/]+)\/?$/);
  if (inviteMatch && inviteMatch[1]) {
    return { name: "invite", token: decodeURIComponent(inviteMatch[1]) };
  }

  const roomMatch = pathname.match(/^\/rooms\/([^/]+)\/?$/);
  if (roomMatch && roomMatch[1]) {
    return { name: "room", roomId: decodeURIComponent(roomMatch[1]) };
  }
  const chatMatch = /^\/chats\/([^/]+)\/?$/.exec(pathname);
  if (chatMatch) return { name: "chat", roomId: decodeURIComponent(chatMatch[1]!) };

  return { name: "rooms" };
}

export function currentPathWithSearch(): string {
  return window.location.pathname + window.location.search;
}

export function navigate(to: string, options?: { replace?: boolean; fromSettingsIndex?: boolean }): void {
  const current = currentPathWithSearch();
  if (current === to) return;
  if (options?.replace) {
    window.history.replaceState(null, "", to);
  } else {
    window.history.pushState(options?.fromSettingsIndex ? { fromSettingsIndex: true } : null, "", to);
  }
  for (const listener of listeners) {
    listener();
  }
}

export function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseLocation());

  useEffect(() => {
    const onChange = () => setRoute(parseLocation());
    listeners.add(onChange);
    window.addEventListener("popstate", onChange);
    return () => {
      listeners.delete(onChange);
      window.removeEventListener("popstate", onChange);
    };
  }, []);

  return route;
}

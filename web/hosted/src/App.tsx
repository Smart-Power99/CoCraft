import { useEffect } from "react";
import { Avatar } from "./components/Avatar";
import { BrandMark } from "./components/BrandMark";
import { RoomList } from "./components/RoomList";
import { navigate, useRoute } from "./lib/router";
import { installViewportSync, useIsDesktop } from "./lib/viewport";
import { InvitePage } from "./pages/InvitePage";
import { LoginPage } from "./pages/LoginPage";
import { RoomPage } from "./pages/RoomPage";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { AppProvider, useApp } from "./state/AppContext";

function AppShell() {
  const route = useRoute();
  const isDesktop = useIsDesktop();
  const { booting, needsSetup, me, liveAnnouncement } = useApp();

  useEffect(() => {
    if (booting) return;
    if (needsSetup && route.name !== "setup") {
      navigate("/setup", { replace: true });
      return;
    }
    if (!needsSetup && route.name === "setup") {
      navigate("/login", { replace: true });
      return;
    }
    if (!me && route.name !== "login" && route.name !== "invite" && route.name !== "setup") {
      const next =
        route.name === "room"
          ? `/rooms/${encodeURIComponent(route.roomId)}`
          : route.name === "chat"
            ? `/chats/${encodeURIComponent(route.roomId)}`
          : route.name === "settings"
            ? "/settings"
            : null;
      const target = next ? `/login?next=${encodeURIComponent(next)}` : "/login";
      navigate(target, { replace: true });
    }
  }, [booting, me, needsSetup, route]);

  if (booting) {
    return (
      <main className="loading-screen">
        <p className="loading-line">加载中…</p>
      </main>
    );
  }

  let content = null;

  if (route.name === "setup") {
    content = <SetupPage />;
  } else if (route.name === "login") {
    content = <LoginPage next={route.next} />;
  } else if (route.name === "invite") {
    content = <InvitePage token={route.token} />;
  } else if (!me) {
    content = (
      <main className="loading-screen">
        <p className="loading-line">加载中…</p>
      </main>
    );
  } else if (route.name === "room") {
    content = <RoomPage key={route.roomId} roomId={route.roomId} isDesktop={isDesktop} studio />;
  } else if (isDesktop) {
    const activeChatId = route.name === "chat" ? route.roomId : null;
    content = (
      <div className="shell-desktop">
        <aside className="rail" aria-label="房间导航">
          <div className="rail__head">
            <a
              href="/"
              className="rail__brand-link"
              onClick={(e) => {
                e.preventDefault();
                navigate("/");
              }}
            >
              <BrandMark />
            </a>
          </div>
          <div className="rail__body">
            <RoomList activeRoomId={null} activeChatId={activeChatId} />
          </div>
          <div className="rail__foot">
            <div className="rail__me">
              <Avatar userId={me.id} name={me.name} />
              <span className="rail__me-name">{me.name}</span>
            </div>
            <button
              type="button"
              className={`btn btn--ghost btn--compact${route.name === "settings" ? " is-active-nav" : ""}`}
              onClick={() => navigate("/settings")}
            >
              设置
            </button>
          </div>
        </aside>

        <main className="shell-main">
          {route.name === "chat" ? (
            <RoomPage key={route.roomId} roomId={route.roomId} isDesktop />
          ) : route.name === "settings" ? (
            <SettingsPage isDesktop />
          ) : (
            <div className="shell-empty">选一个房间，或新建一个</div>
          )}
        </main>
      </div>
    );
  } else {
    // Mobile (< 1024px)
    if (route.name === "chat") {
      content = <RoomPage key={route.roomId} roomId={route.roomId} isDesktop={false} />;
    } else if (route.name === "settings") {
      content = <SettingsPage isDesktop={false} />;
    } else {
      content = (
        <div className="mobile-rooms-page">
          <header className="topbar">
            <BrandMark />
            <button
              type="button"
              className="icon-btn"
              aria-label={`打开设置（${me.name}）`}
              onClick={() => navigate("/settings")}
            >
              <Avatar userId={me.id} name={me.name} />
            </button>
          </header>
          <main>
            <RoomList activeRoomId={null} />
          </main>
        </div>
      );
    }
  }

  return (
    <>
      {content}
      <div className="sr-only" aria-live="polite" aria-atomic="true">
        {liveAnnouncement}
      </div>
    </>
  );
}

export function App() {
  useEffect(() => installViewportSync(), []);

  return (
    <AppProvider>
      <AppShell />
    </AppProvider>
  );
}

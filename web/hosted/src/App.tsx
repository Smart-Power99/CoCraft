import { useEffect } from "react";
import { Avatar } from "./components/Avatar";
import { BrandMark } from "./components/BrandMark";
import { BinderClip, InkRule, Tape } from "./components/PaperProps";
import { RoomList } from "./components/RoomList";
import { Ink } from "./ink";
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
        <div className="sticky-note sticky-note--loading">
          <p className="loading-line">加载中…</p>
        </div>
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
        <div className="sticky-note sticky-note--loading">
          <p className="loading-line">加载中…</p>
        </div>
      </main>
    );
  } else if (isDesktop) {
    const activeRoomId = route.name === "room" ? route.roomId : null;
    content = (
      <div className="shell-desktop">
        <aside className="rail" aria-label="房间导航">
          <BinderClip />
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
          <InkRule seed="rail-head-rule" tone="blue" />
          <div className="rail__body">
            <RoomList activeRoomId={activeRoomId} />
          </div>
          <InkRule seed="rail-foot-rule" tone="blue" />
          <div className="rail__foot">
            <div className="rail__me">
              <Avatar userId={me.id} name={me.name} />
              <span className="rail__me-name">{me.name}</span>
            </div>
            <button
              type="button"
              className={`btn btn--secondary btn--compact ink-host${route.name === "settings" ? " is-active-nav" : ""}`}
              onClick={() => navigate("/settings")}
            >
              <Ink seed="rail-settings-btn" shape="rect" radius={6} className="ink-frame--ink" />
              <span className="btn__label">设置</span>
            </button>
          </div>
        </aside>

        <main className="shell-main">
          {route.name === "room" ? (
            <RoomPage roomId={route.roomId} isDesktop />
          ) : route.name === "settings" ? (
            <SettingsPage isDesktop />
          ) : (
            <div className="shell-empty">
              <div className="sticky-note sticky-note--shell-empty">
                <Tape position="top" />
                <p className="shell-empty__text">选一个房间，或新建一个</p>
              </div>
            </div>
          )}
        </main>
      </div>
    );
  } else {
    // Mobile (< 1024px)
    if (route.name === "room") {
      content = <RoomPage roomId={route.roomId} isDesktop={false} />;
    } else if (route.name === "settings") {
      content = <SettingsPage isDesktop={false} />;
    } else {
      content = (
        <div className="mobile-rooms-page">
          <div className="page-sheet page-sheet--pad">
            <Tape position="top" />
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
            <InkRule seed="mobile-rooms-rule" tone="blue" />
            <main className="mobile-rooms-main">
              <RoomList activeRoomId={null} />
            </main>
          </div>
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

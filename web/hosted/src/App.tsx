import { useCallback, useEffect, useRef, useState } from "react";
import { Avatar } from "./components/Avatar";
import { BrandMark } from "./components/BrandMark";
import { DesktopRail } from "./components/DesktopRail";
import { MobileRoomDrawer } from "./components/MobileRoomDrawer";
import { PanelResizeHandle } from "./components/PanelResizeHandle";
import { RoomList } from "./components/RoomList";
import { RequestError } from "./components/RequestError";
import { useRailCollapsed } from "./lib/railState";
import { currentPathWithSearch, navigate, useRoute } from "./lib/router";
import { starterPrompts } from "./lib/starterPrompts";
import { installViewportSync, useIsDesktop } from "./lib/viewport";
import { InvitePage } from "./pages/InvitePage";
import { LoginPage } from "./pages/LoginPage";
import { RoomPage } from "./pages/RoomPage";
import { RoomHome } from "./pages/RoomHome";
import { SettingsPage } from "./pages/SettingsPage";
import { SetupPage } from "./pages/SetupPage";
import { AppProvider, useApp } from "./state/AppContext";

function AppShell() {
  const route = useRoute();
  const isDesktop = useIsDesktop();
  const { booting, bootError, retryBoot, needsSetup, me, liveAnnouncement, managedTools } = useApp();
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);
  const mobileDrawerTriggerRef = useRef<HTMLButtonElement | null>(null);
  const inDesktopShell = Boolean(
    !booting &&
      me &&
      isDesktop &&
      route.name !== "setup" &&
      route.name !== "login" &&
      route.name !== "invite",
  );
  const rail = useRailCollapsed(inDesktopShell);

  useEffect(() => {
    setMobileDrawerOpen(false);
  }, [isDesktop, route]);

  const openMobileDrawer = useCallback(() => setMobileDrawerOpen(true), []);
  const closeMobileDrawer = useCallback(() => setMobileDrawerOpen(false), []);

  useEffect(() => {
    if (booting || bootError) return;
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
          ? `/rooms/${encodeURIComponent(route.roomId)}${route.taskId ? `?task=${encodeURIComponent(route.taskId)}` : ""}`
          : route.name === "chat"
            ? `/chats/${encodeURIComponent(route.roomId)}${route.starter ? `?starter=${route.starter}` : ""}`
          : route.name === "settings"
            ? currentPathWithSearch()
            : null;
      const target = next ? `/login?next=${encodeURIComponent(next)}` : "/login";
      navigate(target, { replace: true });
    }
  }, [booting, bootError, me, needsSetup, route]);

  if (booting) {
    return (
      <main className="loading-screen">
        <p className="loading-line" role="status">加载中…</p>
      </main>
    );
  }
  if (bootError) return <main className="loading-screen">
    <section className="entry-card boot-error">
      <h1>暂时无法打开 CoCraft</h1>
      <RequestError message={bootError} onRetry={retryBoot} />
    </section>
  </main>;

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
  } else if (managedTools && route.name === "rooms") {
    content = (
      <div className="mobile-rooms-page room-home-page">
        <header className="topbar">
          <BrandMark />
          <button type="button" className="icon-btn" aria-label={`打开设置（${me.name}）`} onClick={() => navigate("/settings")}>
            <Avatar userId={me.id} name={me.name} />
          </button>
        </header>
        <main><RoomHome /></main>
      </div>
    );
  } else if (isDesktop) {
    const activeRoomId = route.name === "room" ? route.roomId : null;
    const activeChatId = route.name === "chat" ? route.roomId : null;
    const isStudioRoute = route.name === "room";
    content = (
      <div
        className={`shell-desktop${isStudioRoute ? " shell-desktop--studio" : ""}${rail.collapsed ? " is-rail-collapsed" : ""}`}
      >
        <DesktopRail
          me={me}
          collapsed={rail.collapsed}
          onToggle={rail.toggle}
          onExpand={rail.expand}
          activeRoomId={activeRoomId}
          activeChatId={activeChatId}
          isSettings={route.name === "settings"}
        />
        {isStudioRoute && !rail.collapsed && <PanelResizeHandle label="调整房间栏宽度"
          controls="desktop-room-rail" axis="x" sizeProperty="--room-rail-size" />}

        <main className="shell-main">
          {route.name === "room" ? (
            <RoomPage key={route.roomId + (route.taskId ?? "")} roomId={route.roomId} taskId={route.taskId} isDesktop studio />
          ) : route.name === "chat" ? (
            <RoomPage key={route.roomId} roomId={route.roomId} isDesktop modelDialogue
              initialPrompt={managedTools && route.starter ? starterPrompts[route.starter].prompt : undefined} />
          ) : route.name === "settings" ? (
            <SettingsPage section={route.section} isDesktop />
          ) : (
            <div className="shell-empty">选一个房间，或新建一个</div>
          )}
        </main>
      </div>
    );
  } else {
    // Mobile / tablet (< 1024px)
    if (route.name === "room") {
      content = (
        <>
          <RoomPage
            key={route.roomId + (route.taskId ?? "")}
            roomId={route.roomId}
            taskId={route.taskId}
            isDesktop={false}
            studio
            onOpenRoomDrawer={openMobileDrawer}
            roomDrawerOpen={mobileDrawerOpen}
            roomDrawerTriggerRef={mobileDrawerTriggerRef}
          />
          <MobileRoomDrawer
            open={mobileDrawerOpen}
            onClose={closeMobileDrawer}
            returnFocusRef={mobileDrawerTriggerRef}
            activeRoomId={route.roomId}
            activeChatId={null}
            me={me}
          />
        </>
      );
    } else if (route.name === "chat") {
      content = (
        <>
          <RoomPage
            key={route.roomId}
            roomId={route.roomId}
            isDesktop={false}
            modelDialogue
            initialPrompt={managedTools && route.starter ? starterPrompts[route.starter].prompt : undefined}
            onOpenRoomDrawer={openMobileDrawer}
            roomDrawerOpen={mobileDrawerOpen}
            roomDrawerTriggerRef={mobileDrawerTriggerRef}
          />
          <MobileRoomDrawer
            open={mobileDrawerOpen}
            onClose={closeMobileDrawer}
            returnFocusRef={mobileDrawerTriggerRef}
            activeRoomId={null}
            activeChatId={route.roomId}
            me={me}
          />
        </>
      );
    } else if (route.name === "settings") {
      content = <SettingsPage section={route.section} isDesktop={false} />;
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

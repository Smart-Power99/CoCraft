import { lazy, Suspense, StrictMode, useSyncExternalStore } from "react";
import { createRoot } from "react-dom/client";
import { AccountGate, type GuestDraft } from "./Account.tsx";
import { App } from "./App.tsx";
import "./app.css";
import "./garden.css";
import "./workspace.css";
import "./home-sky.css";
import "./rooms/design-board.css";

const Rooms = lazy(() => import("./rooms/Rooms.tsx"));
function subscribeRoomRoute(notify: () => void) {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}
function Workspace({ draft }: { draft: GuestDraft }) {
  const hash = useSyncExternalStore(subscribeRoomRoute, () => location.hash);
  const rooms = (
    <Suspense fallback="正在打开房间…">
      <Rooms />
    </Suspense>
  );
  if (hash === "#rooms") return <App initialDraft={draft} directory={rooms} />;
  return hash.startsWith("#room") ? rooms : <App initialDraft={draft} />;
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AccountGate>{(draft) => <Workspace draft={draft} />}</AccountGate>
  </StrictMode>,
);

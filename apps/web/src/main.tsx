import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { AccountGate } from "./Account.tsx";
import { App } from "./App.tsx";
import "./app.css";
import "./garden.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <AccountGate>{(draft) => <App initialDraft={draft} />}</AccountGate>
  </StrictMode>,
);

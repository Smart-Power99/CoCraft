import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";

function PlaceholderApp() {
  return (
    <main style={{ padding: 24 }}>
      <p style={{ fontSize: 14, color: "var(--muted)" }}>加载中…</p>
    </main>
  );
}

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <PlaceholderApp />
    </StrictMode>,
  );
}

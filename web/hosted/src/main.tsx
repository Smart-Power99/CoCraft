import "../../shared/theme";
import "../../shared/theme.css";
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "./styles/tokens.css";
import "./styles/common.css";
import "./styles/layout.css";
import "./styles/panel.css";
import "./styles/room-content.css";
import "./styles/room-studio.css";
import "./styles/paper.css";
import "./styles/auto-summary.css";
import "./styles/images.css";
import "./styles/chat-polish.css";
import "./styles/model-dialogue.css";
import "./styles/home.css";
import "./styles/leibox-composer.css";
import "./styles/settings.css";
import { App } from "./App";
import { ToastStack } from "./components/toast/ToastStack";

const root = document.getElementById("root");
if (root) {
  createRoot(root).render(
    <StrictMode>
      <App />
      <ToastStack />
    </StrictMode>,
  );
}

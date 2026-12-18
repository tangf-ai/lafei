import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./index.css";
import "./workbench.css";
import "./wallpaper.css";
import { bootstrapDatabase } from "./db";
import { isTauri } from "./lib/util";
import { initializeFolderSync } from "./lib/folderSync";
import { initializeAgentExport } from "./lib/agentExport";
import { initializeSharedAgentExport } from "./lib/sharedAgentExport";
import { initializeAgentWriteQueue } from "./lib/agentWrite";

document.documentElement.dataset.shell = isTauri ? "tauri" : "web";
document.documentElement.dataset.design = "workbench";

async function start() {
  try {
    await bootstrapDatabase();
  } catch (error) {
    console.error("Failed to bootstrap database", error);
  }

  initializeSharedAgentExport();

  createRoot(document.getElementById("root")!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );

  if (import.meta.env.PROD && !isTauri && "serviceWorker" in navigator) {
    void import("virtual:pwa-register").then(({ registerSW }) => {
      registerSW({ immediate: true });
    });
  }

  window.setTimeout(() => {
    initializeAgentExport();
    initializeAgentWriteQueue();
    void initializeFolderSync();
  }, 300);
}

void start();

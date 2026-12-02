import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { App } from "./App.js";
import { initializeNativePlatform, isNativePlatform } from "./services/platform.js";
import "./styles.css";

void initializeNativePlatform().catch((error: unknown) => {
  console.error("Could not initialize native ConnectSphere features:", error);
});

if (!isNativePlatform() && import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
  void navigator.serviceWorker.register("/sw.js").catch((error: unknown) => {
    console.error("Could not register the ConnectSphere service worker:", error);
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element is missing.");
}

createRoot(rootElement).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
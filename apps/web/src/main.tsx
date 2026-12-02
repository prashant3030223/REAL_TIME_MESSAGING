import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { App } from "./App.js";
import { initializeNativePlatform, isNativePlatform } from "./services/platform.js";
import "@fontsource-variable/figtree/wght.css";
import "./styles.css";

void initializeNativePlatform().catch((error: unknown) => {
  console.error("Could not initialize native ConnectSphere features:", error);
});

if (!isNativePlatform() && import.meta.env.PROD && "serviceWorker" in navigator && window.isSecureContext) {
  const hadServiceWorkerController = Boolean(navigator.serviceWorker.controller);
  void navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((registration) => {
    const announceUpdate = () => {
      window.dispatchEvent(new Event("connectsphere:update-available"));
    };
    const watchInstallingWorker = () => {
      const installing = registration.installing;
      if (!installing) return;
      installing.addEventListener("statechange", () => {
        if (installing.state === "installed" && navigator.serviceWorker.controller) {
          announceUpdate();
        }
      });
    };

    if (registration.waiting && navigator.serviceWorker.controller) announceUpdate();
    registration.addEventListener("updatefound", watchInstallingWorker);
    window.addEventListener("connectsphere:apply-update", () => {
      registration.waiting?.postMessage({ type: "SKIP_WAITING" });
    });
    if (hadServiceWorkerController) {
      navigator.serviceWorker.addEventListener("controllerchange", () => {
        window.location.reload();
      }, { once: true });
    }
  }).catch((error: unknown) => {
    console.error("Could not register the ConnectSphere service worker:", error);
  });
}

const rootElement = document.getElementById("root");
if (!rootElement) {
  throw new Error("Root element is missing.");
}

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      staleTime: 30_000,
      gcTime: 5 * 60_000,
      retry: 1,
    },
  },
});

createRoot(rootElement).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <App />
    </QueryClientProvider>
  </StrictMode>,
);
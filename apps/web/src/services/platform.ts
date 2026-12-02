import { App as CapacitorApp } from "@capacitor/app";
import { Capacitor } from "@capacitor/core";
import { Keyboard, KeyboardResize } from "@capacitor/keyboard";
import { SplashScreen } from "@capacitor/splash-screen";
import { StatusBar, Style } from "@capacitor/status-bar";
import { realtime } from "./realtime.js";
import { initializeOneSignal } from "./oneSignal.js";

export type AppPlatform = "android" | "ios" | "web";

export function getAppPlatform(): AppPlatform {
  const platform = Capacitor.getPlatform();
  return platform === "android" || platform === "ios" ? platform : "web";
}

export function isNativePlatform(): boolean {
  return Capacitor.isNativePlatform();
}

function openCustomDeepLink(url: string): void {
  const incomingUrl = new URL(url);
  if (incomingUrl.protocol !== "connectsphere:") return;

  const appUrl = new URL("/", window.location.origin);
  appUrl.search = incomingUrl.search;
  appUrl.hash = incomingUrl.hash;
  window.location.assign(appUrl.toString());
}

export async function initializeNativePlatform(): Promise<void> {
  if (!Capacitor.isNativePlatform()) return;

  document.documentElement.dataset.platform = getAppPlatform();
  try {
    await initializeOneSignal();
  } catch (error) {
    console.error("Could not initialize OneSignal push notifications:", error);
  }

  const nativeSetup = [
    StatusBar.setStyle({ style: Style.Light }),
    StatusBar.setOverlaysWebView({ overlay: false }),
    Keyboard.setResizeMode({ mode: KeyboardResize.Body }),
  ];
  if (Capacitor.getPlatform() === "android") {
    nativeSetup.push(StatusBar.setBackgroundColor({ color: "#070d12" }));
  }
  const setupResults = await Promise.allSettled(nativeSetup);
  for (const result of setupResults) {
    if (result.status === "rejected") {
      console.error("A native system-bar or keyboard setting could not be applied:", result.reason);
    }
  }
  await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
  await SplashScreen.hide();

  await CapacitorApp.addListener("appStateChange", ({ isActive }) => {
    document.documentElement.dataset.appState = isActive ? "active" : "inactive";
    if (isActive) realtime.reconnect();
  });

  await CapacitorApp.addListener("appUrlOpen", ({ url }) => {
    openCustomDeepLink(url);
  });
  const launchUrl = await CapacitorApp.getLaunchUrl();
  if (launchUrl?.url) openCustomDeepLink(launchUrl.url);
}

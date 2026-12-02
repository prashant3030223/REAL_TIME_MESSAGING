import { Capacitor } from "@capacitor/core";
import OneSignal from "@onesignal/capacitor-plugin";
import { realtime } from "./realtime.js";

const oneSignalAppId = import.meta.env.VITE_ONESIGNAL_APP_ID?.trim() ?? "";
let initialization: Promise<boolean> | null = null;
let synchronizedExternalId: string | null = null;
let identitySynchronized = false;
let warnedMissingAppId = false;

export function isOneSignalConfigured(): boolean {
  return Boolean(oneSignalAppId);
}

export async function initializeOneSignal(): Promise<boolean> {
  if (!Capacitor.isNativePlatform()) return false;
  if (!oneSignalAppId) {
    if (!warnedMissingAppId) {
      console.warn("OneSignal push is not configured: set VITE_ONESIGNAL_APP_ID for native builds.");
      warnedMissingAppId = true;
    }
    return false;
  }

  if (!initialization) {
    initialization = OneSignal.initialize(oneSignalAppId)
      .then(() => {
        OneSignal.Notifications.addEventListener("foregroundWillDisplay", (event) => {
          if (document.visibilityState === "visible" && realtime.isConnectionOpen()) {
            event.preventDefault();
          }
        });
        return true;
      })
      .catch((error: unknown) => {
        initialization = null;
        throw error;
      });
  }
  return initialization;
}

export async function syncOneSignalIdentity(externalId: string | null): Promise<void> {
  if (!await initializeOneSignal()) return;
  if (identitySynchronized && synchronizedExternalId === externalId) return;

  if (externalId) await OneSignal.login(externalId);
  else await OneSignal.logout();

  synchronizedExternalId = externalId;
  identitySynchronized = true;
}

export async function getOneSignalPushStatus(): Promise<{
  configured: boolean;
  enabled: boolean;
}> {
  if (!await initializeOneSignal()) {
    return { configured: false, enabled: false };
  }

  const [permission, optedIn] = await Promise.all([
    OneSignal.Notifications.hasPermission(),
    OneSignal.User.pushSubscription.getOptedInAsync(),
  ]);
  return { configured: true, enabled: permission && optedIn };
}

export async function enableOneSignalPush(): Promise<boolean> {
  if (!await initializeOneSignal()) {
    throw new Error("OneSignal is not configured in this app build.");
  }

  const permissionGranted = await OneSignal.Notifications.requestPermission(true);
  if (!permissionGranted) return false;

  await OneSignal.User.pushSubscription.optIn();
  return OneSignal.Notifications.hasPermission();
}

export async function disableOneSignalPush(): Promise<void> {
  if (!await initializeOneSignal()) {
    throw new Error("OneSignal is not configured in this app build.");
  }
  await OneSignal.User.pushSubscription.optOut();
}

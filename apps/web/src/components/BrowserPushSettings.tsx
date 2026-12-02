import { useEffect, useState } from "react";
import { Capacitor } from "@capacitor/core";
import {
  disableBrowserPush,
  enableBrowserPush,
  getBrowserPushStatus,
  type BrowserPushStatus,
} from "../services/pushNotifications.js";
import {
  disableOneSignalPush,
  enableOneSignalPush,
  getOneSignalPushStatus,
  isOneSignalConfigured,
} from "../services/oneSignal.js";

export function BrowserPushSettings() {
  const [status, setStatus] = useState<BrowserPushStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let active = true;
    void getBrowserPushStatus().then(
      (nextStatus) => {
        if (active) setStatus(nextStatus);
      },
      (reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Could not check notification support.");
        }
      },
    );
    return () => {
      active = false;
    };
  }, []);

  async function toggleNotifications() {
    setBusy(true);
    setError(null);
    try {
      if (status?.subscribed) {
        await disableBrowserPush();
      } else {
        await enableBrowserPush();
      }
      setStatus(await getBrowserPushStatus());
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update notification settings.");
      try {
        setStatus(await getBrowserPushStatus());
      } catch (statusError) {
        setError(
          statusError instanceof Error
            ? statusError.message
            : "Could not check notification support.",
        );
      }
    } finally {
      setBusy(false);
    }
  }

  const supported = status?.supported ?? true;
  const blocked = status?.permission === "denied";

  return (
    <div className="tg">
      <div>
        <strong>Message &amp; Call Notifications</strong>
        <p>
          {status?.requiresHomeScreenInstall
            ? "On iPhone or iPad, add ConnectSphere to your Home Screen, then open the installed app."
            : blocked
              ? "Notifications are blocked. Allow them in your browser or device settings."
              : !supported
                ? "Push notifications are unavailable in this browser or have not been set up."
              : status?.subscribed
                ? "This device can receive message alerts and incoming-call notifications in the background."
                : "Allow alerts for new messages and incoming calls when ConnectSphere is in the background."}
        </p>
        {error && <p role="alert">{error}</p>}
      </div>
      <button
        type="button"
        className={status?.subscribed ? "secondary-btn" : "primary-btn"}
        onClick={() => void toggleNotifications()}
        disabled={busy || !supported || blocked || Boolean(status?.requiresHomeScreenInstall)}
      >
        {busy
          ? "Updating..."
          : status?.subscribed
            ? "Turn off"
            : supported
              ? "Enable notifications"
              : "Not supported"}
      </button>
    </div>
  );
}

function NativePushSettings() {
  const [enabled, setEnabled] = useState(false);
  const [checking, setChecking] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const configured = isOneSignalConfigured();

  useEffect(() => {
    let active = true;
    if (!configured) {
      setChecking(false);
      return () => {
        active = false;
      };
    }

    void getOneSignalPushStatus().then(
      (status) => {
        if (active) setEnabled(status.enabled);
      },
      (reason: unknown) => {
        if (active) {
          setError(reason instanceof Error ? reason.message : "Could not check notification permission.");
        }
      },
    ).finally(() => {
      if (active) setChecking(false);
    });

    return () => {
      active = false;
    };
  }, [configured]);

  async function enableNotifications() {
    setBusy(true);
    setError(null);
    try {
      if (enabled) {
        await disableOneSignalPush();
        setEnabled(false);
      } else {
        setEnabled(await enableOneSignalPush());
      }
    } catch (reason) {
      setError(reason instanceof Error ? reason.message : "Could not update push notification settings.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="tg">
      <span>
        Message &amp; Call Notifications
        <small className="d">
          {!configured
            ? "OneSignal needs to be configured for this app build."
            : enabled
              ? "This device can receive alerts while Connect Sphere is in the background."
              : "Enable alerts for new messages and incoming calls."}
        </small>
      </span>
      <button
        type="button"
        className="btn ghost"
        onClick={() => void enableNotifications()}
        disabled={!configured || checking || busy}
      >
        {checking
          ? "Checking…"
          : busy
            ? enabled ? "Turning off…" : "Enabling…"
            : enabled
              ? "Turn off"
              : configured
                ? "Enable"
                : "Unavailable"}
      </button>
      {error && <small className="d" role="alert">{error}</small>}
    </div>
  );
}

export function PushNotificationSettings() {
  return Capacitor.isNativePlatform()
    ? <NativePushSettings />
    : <BrowserPushSettings />;
}

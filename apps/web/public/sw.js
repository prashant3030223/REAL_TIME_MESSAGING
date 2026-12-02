// ConnectSphere Production Service Worker
const CACHE_NAME = "connect-sphere-v2";
const STATIC_ASSETS = [
  "/",
  "/index.html",
  "/icon.svg",
  "/icon-180.png",
  "/icon-192.png",
  "/icon-512.png",
  "/manifest.webmanifest",
];

// Install Event - Precache critical shell
self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => {
      return cache.addAll(STATIC_ASSETS).catch((err) => {
        console.warn("Pre-caching some assets skipped:", err);
      });
    }).then(() => self.skipWaiting())
  );
});

// Activate Event - Clean up stale caches
self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) => {
      return Promise.all(
        keys.map((key) => {
          if (key !== CACHE_NAME) {
            return caches.delete(key);
          }
        })
      );
    }).then(() => self.clients.claim())
  );
});

function decodeApplicationServerKey(value) {
  const padded = value.replace(/-/g, "+").replace(/_/g, "/").padEnd(
    Math.ceil(value.length / 4) * 4,
    "="
  );
  const decoded = atob(padded);
  return Uint8Array.from(decoded, (character) => character.charCodeAt(0));
}

self.addEventListener("pushsubscriptionchange", (event) => {
  event.waitUntil((async () => {
    let subscription = event.newSubscription;
    if (!subscription) {
      const keyResponse = await fetch("/api/push/public-key", { credentials: "same-origin" });
      if (!keyResponse.ok) throw new Error("The Web Push server key could not be refreshed.");
      const { publicKey } = await keyResponse.json();
      if (typeof publicKey !== "string") throw new Error("The Web Push server key is missing.");
      subscription = await self.registration.pushManager.subscribe({
        userVisibleOnly: true,
        applicationServerKey: decodeApplicationServerKey(publicKey),
      });
    }

    const response = await fetch("/api/push/subscribe", {
      method: "POST",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(subscription.toJSON()),
    });
    if (!response.ok) throw new Error("The refreshed Web Push subscription could not be saved.");
  })().catch((error) => {
    console.error("Could not renew the ConnectSphere push subscription:", error);
  }));
});

// Fetch Event - Stale-while-revalidate for static files, Network-first for API
self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Let the browser request third-party images and media under the page's CSP.
  if (url.origin !== self.location.origin) {
    return;
  }

  // Never intercept WebSocket or API calls
  if (url.pathname.startsWith("/ws") || url.pathname.startsWith("/api/")) {
    return;
  }

  // Non-GET requests (e.g. POST) bypass cache
  if (event.request.method !== "GET") {
    return;
  }

  // Navigation requests (HTML SPA fallback)
  if (event.request.mode === "navigate") {
    event.respondWith(
      fetch(event.request).catch(async () => {
        const cached = await caches.match("/index.html");
        return cached || new Response("ConnectSphere is currently offline.", {
          status: 503,
          headers: { "Content-Type": "text/html" },
        });
      })
    );
    return;
  }

  // Cache-first / Stale-while-revalidate for static assets
  event.respondWith(
    caches.match(event.request).then((cachedResponse) => {
      const fetchPromise = fetch(event.request)
        .then((networkResponse) => {
          if (
            networkResponse &&
            networkResponse.status === 200 &&
            (url.pathname.startsWith("/assets/") || url.pathname.endsWith(".svg") || url.pathname.endsWith(".css") || url.pathname.endsWith(".js"))
          ) {
            const responseToCache = networkResponse.clone();
            caches.open(CACHE_NAME).then((cache) => {
              cache.put(event.request, responseToCache);
            });
          }
          return networkResponse;
        })
        .catch(() => cachedResponse || new Response("This resource is unavailable offline.", {
          status: 503,
          headers: { "Content-Type": "text/plain" },
        }));

      return cachedResponse || fetchPromise;
    })
  );
});

// Push Notification Handling
self.addEventListener("push", (event) => {
  let data = {
    type: "message",
    title: "ConnectSphere",
    body: "New activity incoming.",
    icon: "/icon.svg",
    url: "/",
  };
  try {
    if (event.data) {
      data = { ...data, ...event.data.json() };
    }
  } catch (error) {
    console.warn("Could not parse a push notification payload:", error);
  }

  if (data.type === "call-ended") {
    const tag = data.tag || `call-${data.callId || "incoming"}`;
    event.waitUntil(
      self.registration.getNotifications({ tag }).then((notifications) => {
        for (const notification of notifications) notification.close();
      })
    );
    return;
  }

  const isCall = data.type === "call";
  event.waitUntil(
    self.registration.showNotification(data.title || "ConnectSphere", {
      body: data.body || "New activity incoming.",
      icon: data.icon || "/icon-192.png",
      badge: "/icon-192.png",
      vibrate: isCall ? [250, 120, 250, 120, 500] : [100, 50, 100],
      requireInteraction: isCall,
      tag: data.tag || (isCall ? `call-${data.callId || "incoming"}` : undefined),
      renotify: isCall,
      actions: isCall
        ? [{ action: "accept", title: "Accept" }, { action: "decline", title: "Decline" }]
        : [],
      data: {
        ...data,
        url: data.url || "/",
      },
    })
  );
});

// Notification Click -> Focus or Open Client
self.addEventListener("notificationclick", (event) => {
  const notificationData = event.notification.data || {};
  event.notification.close();
  event.waitUntil(
    self.clients.matchAll({ type: "window", includeUncontrolled: true }).then(async (clientList) => {
      const requestedUrl = new URL(notificationData.url || "/", self.location.origin);
        if (event.action === "accept" || event.action === "decline") {
          requestedUrl.searchParams.set("pushAction", event.action);
          if (typeof notificationData.callId === "string") {
            requestedUrl.searchParams.set("callId", notificationData.callId);
          }
        }
        const targetUrl = requestedUrl.origin === self.location.origin
        ? requestedUrl.href
        : self.location.origin + "/";
      for (const client of clientList) {
        if ("focus" in client) {
          if (client.url !== targetUrl && "navigate" in client) {
            await client.navigate(targetUrl);
          }
            client.postMessage({
              type: "push-notification-click",
              payload: notificationData,
              action: event.action || "open",
            });
          return client.focus();
        }
      }
      if (self.clients.openWindow) {
        return self.clients.openWindow(targetUrl);
      }
    })
  );
});

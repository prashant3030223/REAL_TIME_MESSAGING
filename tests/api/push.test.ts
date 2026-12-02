import test from "node:test";
import assert from "node:assert/strict";
import { createLogger } from "../../apps/api/src/logger.js";
import { createPushDelivery } from "../../apps/api/src/push.js";

test("OneSignal push targets the authenticated app user with call expiry", async () => {
  const originalFetch = globalThis.fetch;
  let requestUrl = "";
  let requestInit: RequestInit | undefined;
  globalThis.fetch = async (input, init) => {
    requestUrl = String(input);
    requestInit = init;
    return new Response(JSON.stringify({ id: "notification-id" }), { status: 200 });
  };

  try {
    const delivery = createPushDelivery(undefined, createLogger({ nodeEnv: "test" }), {
      nodeEnv: "test",
      port: 3001,
      logLevel: "silent",
      oneSignalAppId: "00000000-0000-4000-8000-000000000001",
      oneSignalRestApiKey: "test-rest-api-key",
    });

    await delivery.sendToUser("user-123", {
      type: "call",
      title: "Incoming voice call",
      body: "Alex is calling you",
      callId: "call-123",
    });

    assert.equal(requestUrl, "https://api.onesignal.com/notifications");
    assert.equal(new Headers(requestInit?.headers).get("authorization"), "Key test-rest-api-key");
    assert.deepEqual(JSON.parse(String(requestInit?.body)), {
      app_id: "00000000-0000-4000-8000-000000000001",
      include_aliases: { external_id: ["user-123"] },
      target_channel: "push",
      headings: { en: "Incoming voice call" },
      contents: { en: "Alex is calling you" },
      data: {
        type: "call",
        title: "Incoming voice call",
        body: "Alex is calling you",
        callId: "call-123",
      },
      ttl: 60,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("OneSignal does not display a call-ended event as a new notification", async () => {
  const originalFetch = globalThis.fetch;
  let fetchCalled = false;
  globalThis.fetch = async () => {
    fetchCalled = true;
    return new Response(null, { status: 200 });
  };

  try {
    const delivery = createPushDelivery(undefined, createLogger({ nodeEnv: "test" }), {
      nodeEnv: "test",
      port: 3001,
      logLevel: "silent",
      oneSignalAppId: "00000000-0000-4000-8000-000000000001",
      oneSignalRestApiKey: "test-rest-api-key",
    });

    await delivery.sendToUser("user-123", {
      type: "call-ended",
      title: "Call ended",
      body: "The call has ended",
      callId: "call-123",
    });

    assert.equal(fetchCalled, false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

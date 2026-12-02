import test from "node:test";
import assert from "node:assert/strict";
import { generateVAPIDKeys, WebPushError } from "web-push";
import type { Pool } from "pg";
import { createLogger } from "../../apps/api/src/logger.js";
import { createPushDelivery } from "../../apps/api/src/push.js";

const userId = "00000000-0000-4000-8000-000000000001";
const subscription = {
  endpoint: "https://fcm.googleapis.com/fcm/send/subscription-id",
  p256dh: "p".repeat(32),
  auth: "a".repeat(16),
};

function createTestPushDelivery(
  query: (sql: string, values?: unknown[]) => Promise<{ rows: unknown[] }>,
  sendNotification: typeof import("web-push").sendNotification,
) {
  const keys = generateVAPIDKeys();
  const database = { query } as unknown as Pool;
  const delivery = createPushDelivery(database, createLogger({ nodeEnv: "test" }), {
    nodeEnv: "test",
    port: 3001,
    logLevel: "silent",
    webPushPublicKey: keys.publicKey,
    webPushPrivateKey: keys.privateKey,
    webPushSubject: "mailto:test@connectsphere.io",
  }, {
    sendNotification,
  });
  return delivery;
}

test("Web Push queues delivery to all subscriptions without blocking the caller", async () => {
  let releaseDelivery: (() => void) | undefined;
  let markStarted: (() => void) | undefined;
  const started = new Promise<void>((resolve) => {
    markStarted = resolve;
  });
  const deliveryFinished = new Promise<void>((resolve) => {
    releaseDelivery = resolve;
  });
  let deliveries = 0;
  const delivery = createTestPushDelivery(
    async (sql) => sql.includes("SELECT endpoint")
      ? { rows: [subscription, { ...subscription, endpoint: "https://updates.push.services.mozilla.com/wpush/v2/subscription-id" }] }
      : { rows: [] },
    async () => {
      deliveries += 1;
      markStarted?.();
      await deliveryFinished;
      return {};
    },
  );

  await delivery.notifyUser(userId, {
    type: "message",
    title: "New message",
    body: "A new message",
    conversationId: "conversation-1",
    tag: "conversation-1",
  });
  await started;
  assert.equal(deliveries, 2);
  releaseDelivery?.();
});

test("Web Push retries transient delivery errors with backoff", async () => {
  let attempts = 0;
  let markDone: (() => void) | undefined;
  const done = new Promise<void>((resolve) => {
    markDone = resolve;
  });
  const delivery = createTestPushDelivery(
    async (sql) => sql.includes("SELECT endpoint") ? { rows: [subscription] } : { rows: [] },
    async () => {
      attempts += 1;
      if (attempts < 3) throw new Error("temporary network failure");
      markDone?.();
      return {};
    },
  );

  await delivery.notifyUser(userId, {
    type: "message",
    title: "New message",
    body: "A new message",
  });
  await done;
  assert.equal(attempts, 3);
});

test("Web Push removes expired subscriptions", async () => {
  let deletedEndpoint: string | undefined;
  let markDeleted: (() => void) | undefined;
  const deleted = new Promise<void>((resolve) => {
    markDeleted = resolve;
  });
  const delivery = createTestPushDelivery(
    async (sql, values) => {
      if (sql.includes("SELECT endpoint")) return { rows: [subscription] };
      if (sql.includes("DELETE FROM app_push_subscriptions")) {
        deletedEndpoint = values?.[0] as string;
        markDeleted?.();
      }
      return { rows: [] };
    },
    async () => {
      throw new WebPushError("subscription expired", 410, new Headers(), "", subscription.endpoint);
    },
  );

  await delivery.notifyUser(userId, {
    type: "message",
    title: "New message",
    body: "A new message",
  });
  await deleted;
  assert.equal(deletedEndpoint, subscription.endpoint);
});

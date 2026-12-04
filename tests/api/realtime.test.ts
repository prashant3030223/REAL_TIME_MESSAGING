import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import pino from "pino";
import { WebSocket } from "ws";
import * as Y from "yjs";
import type { Pool } from "pg";
import { createApp } from "../../apps/api/src/app.js";
import { createRealtimeGateway, type RealtimeMessage } from "../../apps/api/src/realtime.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";
import type { PushNotificationPayload } from "../../apps/api/src/push.js";
import type { R2AttachmentStorage } from "../../apps/api/src/objectStorage.js";

async function withRealtimeServer(
  run: (wsUrl: string, gateway: ReturnType<typeof createRealtimeGateway>) => Promise<void>,
  database?: Pool,
  notifyPushToUser?: (userId: string, payload: PushNotificationPayload) => Promise<void>,
  attachmentStorage?: R2AttachmentStorage,
) {
  const logger = pino({ enabled: false });
  let gateway: ReturnType<typeof createRealtimeGateway>;
  const app = createApp({
    logger,
    ...(database ? { database } : {}),
    notifyMessageReaction: (payload) => gateway.broadcastMessageReaction(payload),
  });
  const server = createServer(app);
  gateway = createRealtimeGateway(server, logger, database, attachmentStorage, notifyPushToUser);

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const wsUrl = `ws://127.0.0.1:${address.port}/ws`;

  try {
    await run(wsUrl, gateway);
  } finally {
    gateway.shutdown();
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

function createConnectedClient(wsUrl: string, sessionToken?: string) {
  const origin = new URL(wsUrl).origin.replace(/^ws:/, "http:");
  const ws = new WebSocket(wsUrl, sessionToken
    ? { headers: { Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`, Origin: origin } }
    : { headers: { Origin: origin } });
  const messages: any[] = [];
  const waiting: {
    predicate: (msg: any) => boolean;
    resolve: (msg: any) => void;
    afterIndex: number;
  }[] = [];

  ws.on("message", (data) => {
    try {
      const parsed = JSON.parse(data.toString());
      const messageIndex = messages.length;
      messages.push(parsed);
      for (let i = waiting.length - 1; i >= 0; i--) {
        const item = waiting[i];
        if (item && messageIndex >= item.afterIndex && item.predicate(parsed)) {
          item.resolve(parsed);
          waiting.splice(i, 1);
        }
      }
    } catch {}
  });

  const waitFor = (predicate: (msg: any) => boolean, timeoutMs = 3000): Promise<any> => {
    const existing = messages.find(predicate);
    if (existing) return Promise.resolve(existing);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for WebSocket message"));
      }, timeoutMs);
      waiting.push({
        predicate,
        afterIndex: 0,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });
  };

  const waitForNext = (predicate: (msg: any) => boolean, timeoutMs = 3000): Promise<any> =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        reject(new Error("Timed out waiting for the next WebSocket message"));
      }, timeoutMs);
      waiting.push({
        predicate,
        afterIndex: messages.length,
        resolve: (msg) => {
          clearTimeout(timer);
          resolve(msg);
        },
      });
    });

  const openPromise = new Promise<void>((resolve) => ws.on("open", () => resolve()));

  return {
    ws,
    openPromise,
    waitFor,
    waitForNext,
    hasMessage: (predicate: (msg: any) => boolean) => messages.some(predicate),
    countMessages: (predicate: (msg: any) => boolean) => messages.filter(predicate).length,
  };
}

test("WebSocket gateway rejects an untrusted Origin", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const ws = new WebSocket(wsUrl, { headers: { Origin: "https://attacker.example" } });
    const statusCode = await new Promise<number | undefined>((resolve, reject) => {
      ws.once("unexpected-response", (_request, response) => {
        response.resume();
        resolve(response.statusCode);
      });
      ws.once("error", reject);
    });
    assert.equal(statusCode, 403);
  });
});

test("WebSocket clients receive connection:ack and presence updates", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const c1 = createConnectedClient(wsUrl);
    const c2 = createConnectedClient(wsUrl);

    await Promise.all([c1.openPromise, c2.openPromise]);

    const ack1 = await c1.waitFor((m) => m.type === "connection:ack");
    const ack2 = await c2.waitFor((m) => m.type === "connection:ack");
    assert.ok(ack1.payload.clientId);
    assert.ok(ack2.payload.clientId);

    // Client 1 identifies as Dr. Sarah Chen
    const presencePromise = c2.waitFor((m) => m.type === "presence:update");

    c1.ws.send(JSON.stringify({
      type: "identify",
      payload: {
        userId: "user-sarah",
        username: "sarah",
        displayName: "Dr. Sarah Chen",
      },
    }));

    const presence = await presencePromise;
    assert.equal(presence.type, "presence:update");
    assert.ok(presence.payload.onlineUsers.some((u: any) => u.userId === "user-sarah"));

    const offlinePresencePromise = c2.waitFor(
      (message) => message.type === "presence:update" &&
        !message.payload.onlineUsers.some((user: any) => user.userId === "user-sarah")
    );
    c1.ws.close();
    const offlinePresence = await offlinePresencePromise;
    assert.ok(!offlinePresence.payload.onlineUsers.some((u: any) => u.userId === "user-sarah"));
    c2.ws.close();
  });
});

test("connection request events are delivered only to the intended user", async () => {
  const recipientId = "recipient-user";
  await withRealtimeServer(async (wsUrl, gateway) => {
    const recipient = createConnectedClient(wsUrl);
    const sender = createConnectedClient(wsUrl);
    const otherUser = createConnectedClient(wsUrl);
    const waitForPresence = (client: ReturnType<typeof createConnectedClient>, userId: string) =>
      client.waitFor((message) => message.type === "presence:update" &&
        message.payload.onlineUsers.some((user: any) => user.userId === userId));

    await Promise.all([recipient.openPromise, sender.openPromise, otherUser.openPromise]);
    const recipientPresence = waitForPresence(recipient, recipientId);
    const senderPresence = waitForPresence(sender, "sender-user");
    const otherPresence = waitForPresence(otherUser, "other-user");
    recipient.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: recipientId, username: "recipient", displayName: "Recipient" },
    }));
    sender.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "sender-user", username: "sender", displayName: "Sender" },
    }));
    otherUser.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "other-user", username: "other", displayName: "Other" },
    }));
    await Promise.all([recipientPresence, senderPresence, otherPresence]);

    const request = {
      requestId: "request-123",
      sender: { id: "sender-user", displayName: "Sender", username: "sender" },
    };
    const requestReceived = recipient.waitFor((message) => message.type === "connection:request");
    gateway.notifyConnectionRequest(recipientId, request);

    assert.deepEqual((await requestReceived).payload, request);
    assert.equal(sender.hasMessage((message) => message.type === "connection:request"), false);
    assert.equal(otherUser.hasMessage((message) => message.type === "connection:request"), false);
    recipient.ws.close();
    sender.ws.close();
    otherUser.ws.close();
  });
});

test("authenticated WebSocket subscriptions work while profile hydration is pending", async () => {
  const userId = "00000000-0000-4000-8000-000000000101";
  const conversationId = "00000000-0000-4000-8000-000000000102";
  let markProfileQueryStarted!: () => void;
  const profileQueryStarted = new Promise<void>((resolve) => {
    markProfileQueryStarted = resolve;
  });
  let resolveProfileQuery!: (result: { rows: Array<Record<string, unknown>> }) => void;
  const profileQuery = new Promise<{ rows: Array<Record<string, unknown>> }>((resolve) => {
    resolveProfileQuery = resolve;
  });
  const database = {
    query: async (sql: string) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        markProfileQueryStarted();
        return profileQuery;
      }
      if (sql.includes("FROM app_conversation_members")) {
        return { rows: [{ user_id: userId }] };
      }
      throw new Error(`Unexpected realtime startup race query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const client = createConnectedClient(wsUrl, "a".repeat(43));
    try {
      await client.openPromise;
      await client.waitFor((message) => message.type === "connection:ack");
      await profileQueryStarted;
      client.ws.send(JSON.stringify({
        type: "conversation:subscribe",
        payload: { conversationId },
      }));
      const subscribed = await client.waitFor(
        (message) => message.type === "conversation:subscribed",
        1000,
      );
      assert.equal(subscribed.payload.conversationId, conversationId);
    } finally {
      resolveProfileQuery({
        rows: [{
          username: "realtime-user",
          display_name: "Realtime User",
          avatar: null,
          phone: null,
        }],
      });
      client.ws.close();
    }
  }, database);
});

test("realtime story posts include a signed video URL for recipients", async () => {
  const ownerId = "00000000-0000-4000-8000-000000000101";
  const recipientId = "00000000-0000-4000-8000-000000000102";
  const storyId = "00000000-0000-4000-8000-000000000103";
  const mediaId = "00000000-0000-4000-8000-000000000104";
  const videoPath = `/api/stories/media/${ownerId}/${mediaId}`;
  const tokenUsers = new Map<string, string>();
  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    tokenUsers.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const userId = tokenUsers.get((values[0] as Buffer).toString("hex"));
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const userId = String(values[0]);
        return {
          rows: [{
            username: userId === ownerId ? "story-owner" : "story-recipient",
            display_name: userId === ownerId ? "Story Owner" : "Story Recipient",
            avatar: null,
            phone: null,
          }],
        };
      }
      if (sql.includes("SELECT story.content, user_profile.display_name")) {
        assert.deepEqual(values, [storyId, ownerId]);
        return {
          rows: [{
            content: { audience: "connections", video: videoPath },
            displayName: "Story Owner",
            username: "story-owner",
          }],
        };
      }
      if (sql.includes("FROM app_user_connections connection")) {
        return { rows: [{ id: recipientId }] };
      }
      throw new Error(`Unexpected realtime story test query: ${sql}`);
    },
  } as unknown as Pool;
  const presignedRequests: Array<{ key: string; expiresInSeconds: number }> = [];
  const attachmentStorage: R2AttachmentStorage = {
    async uploadObject() {},
    async headObject() {
      throw new Error("Unexpected object metadata request");
    },
    async getObject() {
      throw new Error("Unexpected object download");
    },
    async getPresignedObjectUrl(key, expiresInSeconds) {
      presignedRequests.push({ key, expiresInSeconds });
      return "https://r2.example.test/story-video?signature=test";
    },
    async deleteObject() {},
  };

  await withRealtimeServer(async (wsUrl) => {
    const owner = createConnectedClient(wsUrl, makeToken(ownerId));
    const recipient = createConnectedClient(wsUrl, makeToken(recipientId));
    await Promise.all([owner.openPromise, recipient.openPromise]);
    await owner.waitFor((message) =>
      message.type === "presence:update" &&
      [ownerId, recipientId].every((userId) =>
        message.payload.onlineUsers.some((user: any) => user.userId === userId)
      )
    );

    const storyPost = recipient.waitFor((message) =>
      message.type === "story:post" && message.payload.story.id === storyId
    );
    owner.ws.send(JSON.stringify({
      type: "story:post",
      payload: { story: { id: storyId } },
    }));

    const received = await storyPost;
    assert.equal(received.payload.story.video, videoPath);
    assert.equal(received.payload.playbackUrl, "https://r2.example.test/story-video?signature=test");
    assert.deepEqual(presignedRequests, [{
      key: `stories/${ownerId}/${mediaId}`,
      expiresInSeconds: 5 * 60,
    }]);
    owner.ws.close();
    recipient.ws.close();
  }, database, undefined, attachmentStorage);
});

test("profile updates refresh the avatar shared through online presence", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const user = createConnectedClient(wsUrl);
    const observer = createConnectedClient(wsUrl);
    await Promise.all([user.openPromise, observer.openPromise]);

    const initialPresence = observer.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((online: any) => online.userId === "avatar-user")
    );
    user.ws.send(JSON.stringify({
      type: "identify",
      payload: {
        userId: "avatar-user",
        username: "avatar_user",
        displayName: "Avatar User",
        avatar: "/avatars/boy.png",
      },
    }));
    await initialPresence;

    const updatedPresence = observer.waitForNext((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((online: any) =>
        online.userId === "avatar-user" && online.avatar === "data:image/webp;base64,custom"
      )
    );
    user.ws.send(JSON.stringify({
      type: "profile:update",
      payload: { avatar: "data:image/webp;base64,custom" },
    }));

    const presence = await updatedPresence;
    assert.ok(presence.payload.onlineUsers.some((online: any) =>
      online.userId === "avatar-user" && online.avatar === "data:image/webp;base64,custom"
    ));
    user.ws.close();
    observer.ws.close();
  });
});

test("accepted calls remain resumable after a participant reconnects", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const callerId = "11111111-1111-4111-8111-111111111111";
    const calleeId = "22222222-2222-4222-8222-222222222222";
    const caller = createConnectedClient(wsUrl);
    const callee = createConnectedClient(wsUrl);
    const observer = createConnectedClient(wsUrl);
    await Promise.all([caller.openPromise, callee.openPromise, observer.openPromise]);

    const identify = (client: ReturnType<typeof createConnectedClient>, userId: string) => {
      client.ws.send(JSON.stringify({
        type: "identify",
        payload: { userId, username: userId, displayName: userId },
      }));
    };
    const waitForPresence = (userId: string, online: boolean) => observer.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((user: { userId: string }) =>
        user.userId === userId
      ) === online
    );

    identify(observer, "33333333-3333-4333-8333-333333333333");
    const callerPresence = waitForPresence(callerId, true);
    identify(caller, callerId);
    await callerPresence;
    const calleePresence = waitForPresence(calleeId, true);
    identify(callee, calleeId);
    await calleePresence;

    const callId = "call-resume-test";
    const invite = callee.waitFor((message) => message.type === "call:invite" && message.callId === callId);
    const ringing = caller.waitFor((message) => message.type === "call:ringing" && message.callId === callId);
    caller.ws.send(JSON.stringify({
      type: "call:invite",
      callId,
      payload: { callId, targetUserId: calleeId, peerName: "Callee", isVideo: false },
    }));
    await Promise.all([invite, ringing]);

    const accepted = caller.waitFor((message) => message.type === "call:accept" && message.callId === callId);
    callee.ws.send(JSON.stringify({ type: "call:accept", callId, payload: { callId } }));
    await accepted;

    const calleeOffline = observer.waitForNext((message) =>
      message.type === "presence:update" &&
      !message.payload.onlineUsers.some((user: { userId: string }) => user.userId === calleeId)
    );
    callee.ws.close();
    await calleeOffline;

    const reconnectedCallee = createConnectedClient(wsUrl);
    await reconnectedCallee.openPromise;
    const calleeOnline = waitForPresence(calleeId, true);
    identify(reconnectedCallee, calleeId);
    await calleeOnline;

    const resumed = reconnectedCallee.waitFor((message) =>
      message.type === "call:resume:ready" && message.callId === callId
    );
    const participantRejoined = caller.waitFor((message) =>
      message.type === "call:participant-rejoined" &&
      message.callId === callId &&
      message.payload.participantId === calleeId
    );
    reconnectedCallee.ws.send(JSON.stringify({ type: "call:resume", callId, payload: { callId } }));
    const [resumeMessage] = await Promise.all([resumed, participantRejoined]);
    assert.equal(resumeMessage.payload.accepted, true);

    const signal = caller.waitFor((message) =>
      message.type === "webrtc:signal" &&
      message.callId === callId &&
      message.payload.toUserId === callerId
    );
    reconnectedCallee.ws.send(JSON.stringify({
      type: "webrtc:signal",
      callId,
      payload: {
        toUserId: callerId,
        signal: { type: "offer", sdp: "test-sdp" },
      },
    }));
    const relayedSignal = await signal;
    assert.equal(relayedSignal.payload.fromUserId, calleeId);

    caller.ws.close();
    reconnectedCallee.ws.close();
    observer.ws.close();
  });
});

test("authenticated chat reactions relay add and remove events to the other client", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl);
    const recipient = createConnectedClient(wsUrl);
    await Promise.all([sender.openPromise, recipient.openPromise]);

    const senderPresence = recipient.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((user: any) => user.userId === "reaction-sender")
    );
    sender.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "reaction-sender", username: "sender", displayName: "Sender" },
    }));
    await senderPresence;

    const messageId = "11111111-1111-4111-8111-111111111111";
    const conversationId = "22222222-2222-4222-8222-222222222222";
    const addPromise = recipient.waitFor((message) =>
      message.type === "chat:reaction" && message.payload.messageId === messageId
    );
    sender.ws.send(JSON.stringify({
      type: "chat:reaction",
      conversationId,
      payload: { messageId, emoji: "❤️", isReacting: true },
    }));
    const added = await addPromise;
    assert.equal(added.conversationId, conversationId);
    assert.equal(added.payload.userId, "reaction-sender");
    assert.equal(added.payload.isReacting, true);

    const removePromise = recipient.waitFor((message) =>
      message.type === "chat:reaction" &&
      message.payload.messageId === messageId &&
      message.payload.isReacting === false
    );
    sender.ws.send(JSON.stringify({
      type: "chat:reaction",
      conversationId,
      payload: { messageId, emoji: "❤️", isReacting: false },
    }));
    const removed = await removePromise;
    assert.equal(removed.payload.emoji, "❤️");
    assert.equal(removed.payload.isReacting, false);

    sender.ws.close();
    recipient.ws.close();
  });
});

test("direct chat delivery targets the username and uses the sender profile identity once", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl);
    const recipient = createConnectedClient(wsUrl);
    const unrelated = createConnectedClient(wsUrl);
    await Promise.all([sender.openPromise, recipient.openPromise, unrelated.openPromise]);

    const senderPresence = sender.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((user: any) => user.userId === "sender-id")
    );
    const recipientPresence = recipient.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((user: any) => user.userId === "recipient-id")
    );
    const unrelatedPresence = unrelated.waitFor((message) =>
      message.type === "presence:update" &&
      message.payload.onlineUsers.some((user: any) => user.userId === "unrelated-id")
    );
    sender.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "sender-id", username: "alpha", displayName: "Alpha Profile" },
    }));
    recipient.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "recipient-id", username: "king", displayName: "King Profile" },
    }));
    unrelated.ws.send(JSON.stringify({
      type: "identify",
      payload: { userId: "unrelated-id", username: "other", displayName: "Other Profile" },
    }));
    await Promise.all([senderPresence, recipientPresence, unrelatedPresence]);

    const subscribedPromise = recipient.waitFor((message) =>
      message.type === "conversation:subscribed" &&
      message.payload?.conversationId === "direct-conversation"
    );
    recipient.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId: "direct-conversation",
    }));
    recipient.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId: "direct-conversation",
    }));
    await subscribedPromise;

    const receivedPromise = recipient.waitFor((message) =>
      message.type === "chat:message" && message.payload?.id === "targeted-message"
    );
    const deliveryPromise = sender.waitFor((message) =>
      message.type === "chat:delivered" && message.payload?.messageId === "targeted-message"
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId: "direct-conversation",
      conversationType: "direct",
      payload: {
        id: "targeted-message",
        conversationId: "direct-conversation",
        conversationType: "direct",
        targetUsername: "king",
        targetChatName: "King Profile",
        senderName: "Forged Name",
        senderUsername: "forged",
        text: "Hello",
      },
    }));

    const [received] = await Promise.all([receivedPromise, deliveryPromise]);
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(received.payload.senderId, "sender-id");
    assert.equal(received.conversationId, "direct-conversation");
    assert.equal(received.conversationType, "direct");
    assert.equal(received.payload.conversationId, "direct-conversation");
    assert.equal(received.payload.conversationType, "direct");
    assert.equal(received.payload.senderName, "Alpha Profile");
    assert.equal(received.payload.senderUsername, "alpha");
    assert.equal(recipient.countMessages((message) =>
      message.type === "chat:message" && message.payload?.id === "targeted-message"
    ), 1);
    assert.equal(unrelated.hasMessage((message) =>
      message.type === "chat:message" && message.payload?.id === "targeted-message"
    ), false);

    const unsubscribePromise = recipient.waitFor((message) =>
      message.type === "conversation:unsubscribed" &&
      message.payload?.conversationId === "direct-conversation"
    );
    recipient.ws.send(JSON.stringify({
      type: "conversation:unsubscribe",
      conversationId: "direct-conversation",
    }));
    await unsubscribePromise;
    const notDeliveredPromise = sender.waitFor((message) =>
      message.type === "chat:sent" && message.payload?.messageId === "after-unsubscribe"
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId: "direct-conversation",
      conversationType: "direct",
      payload: {
        id: "after-unsubscribe",
        conversationId: "direct-conversation",
        conversationType: "direct",
        targetUsername: "king",
        text: "Should not be delivered",
      },
    }));
    await notDeliveredPromise;
    assert.equal(recipient.hasMessage((message) =>
      message.type === "chat:message" && message.payload?.id === "after-unsubscribe"
    ), false);

    const statusPromise = sender.waitFor((message) =>
      message.type === "chat:status" && message.payload?.messageId === "targeted-message"
    );
    recipient.ws.send(JSON.stringify({
      type: "chat:status",
      conversationId: "direct-conversation",
      payload: { messageId: "targeted-message", status: "delivered" },
    }));
    await statusPromise;

    sender.ws.close();
    recipient.ws.close();
    unrelated.ws.close();
  });
});

test("WebSocket relays chat messages, echoes delivery receipts, and forwards WebRTC signals", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const c1 = createConnectedClient(wsUrl);
    const c2 = createConnectedClient(wsUrl);

    await Promise.all([c1.openPromise, c2.openPromise]);

    const typingPromise = c2.waitFor((m) =>
      m.type === "chat:typing" && m.payload.conversationId === "conv-1" && m.payload.isTyping
    );
    c1.ws.send(JSON.stringify({
      type: "chat:typing",
      conversationId: "conv-1",
      payload: {
        conversationId: "conv-1",
        isTyping: true,
        user: { id: "client1-user", displayName: "Sender" },
      },
    }));
    const typingEvent = await typingPromise;
    assert.equal(typingEvent.payload.user.displayName, "Sender");
    const stoppedTypingPromise = c2.waitFor((m) =>
      m.type === "chat:typing" && m.payload.conversationId === "conv-1" && !m.payload.isTyping
    );
    c1.ws.send(JSON.stringify({
      type: "chat:typing",
      conversationId: "conv-1",
      payload: {
        conversationId: "conv-1",
        isTyping: false,
        user: { id: "client1-user", displayName: "Sender" },
      },
    }));
    const stoppedTypingEvent = await stoppedTypingPromise;
    assert.equal(stoppedTypingEvent.payload.isTyping, false);

    // 1. Chat message exchange
    const subscribedPromise = c2.waitFor((message) =>
      message.type === "conversation:subscribed" && message.payload.conversationId === "conv-1"
    );
    c2.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId: "conv-1",
    }));
    await subscribedPromise;
    const deliveredPromise = c1.waitFor((m) => m.type === "chat:delivered");
    const peerReceivePromise = c2.waitFor((m) => m.type === "chat:message");

    const testMsg = {
      id: "msg-realtime-test-1",
      conversationId: "conv-1",
      text: "Real-time WebRTC and PCR test",
      senderId: "client1-user",
    };

    c1.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId: "conv-1",
      conversationType: "direct",
      payload: testMsg,
    }));

    const [delivered, received] = await Promise.all([deliveredPromise, peerReceivePromise]);
    assert.equal(delivered.payload.messageId, "msg-realtime-test-1");
    assert.equal(delivered.payload.status, "delivered");
    assert.equal(received.payload.text, "Real-time WebRTC and PCR test");
    assert.equal(received.conversationId, "conv-1");
    assert.equal(received.conversationType, "direct");

    const readReceiptPromise = c1.waitFor((m) =>
      m.type === "chat:read" && m.payload.messageIds?.includes("msg-realtime-test-1")
    );
    c2.ws.send(JSON.stringify({
      type: "chat:read",
      conversationId: "conv-1",
      payload: { messageIds: ["msg-realtime-test-1"] },
    }));
    const readReceipt = await readReceiptPromise;
    assert.deepEqual(readReceipt.payload.messageIds, ["msg-realtime-test-1"]);

    // 2. WebRTC signal relay
    const signalPromise = c2.waitFor((m) => m.type === "webrtc:signal");

    c1.ws.send(JSON.stringify({
      type: "webrtc:signal",
      callId: "call-xyz",
      payload: { signal: { sdp: { type: "offer", sdp: "dummy-sdp-test" } } },
    }));

    const signal = await signalPromise;
    assert.equal(signal.callId, "call-xyz");
    assert.equal(signal.payload.signal.sdp.type, "offer");

    // Call readiness and acceptance are scoped to the same call identifier.
    const readyPromise = c1.waitFor((m) => m.type === "call:ready" && m.payload.callId === "call-xyz");
    c2.ws.send(JSON.stringify({
      type: "call:ready",
      callId: "call-xyz",
      payload: { callId: "call-xyz" },
    }));
    const ready = await readyPromise;
    assert.equal(ready.payload.callId, "call-xyz");

    const acceptPromise = c1.waitFor((m) => m.type === "call:accept" && m.payload.callId === "call-xyz");
    c2.ws.send(JSON.stringify({
      type: "call:accept",
      callId: "call-xyz",
      payload: { callId: "call-xyz" },
    }));
    const accepted = await acceptPromise;
    assert.equal(accepted.payload.callId, "call-xyz");

    // 3. Collaborative Whiteboard and Notes
    const strokePromise = c2.waitFor((m) => m.type === "whiteboard:stroke");
    c1.ws.send(JSON.stringify({
      type: "whiteboard:stroke",
      payload: { points: [{ x: 10, y: 20 }], color: "#10b981", width: 3 },
    }));
    const stroke = await strokePromise;
    assert.equal(stroke.payload.color, "#10b981");

    // 4. Real-time Telemetry PCR Estimator Evaluation
    const estimatePromise = c1.waitFor((m) => m.type === "telemetry:estimate");
    c1.ws.send(JSON.stringify({
      type: "telemetry:sample",
      payload: {
        sample: {
          timestampMs: Date.now(),
          roundTripTimeMs: 35,
          jitterMs: 4,
          packetLossPercent: 0,
          availableOutgoingBitrateBps: 3_200_000,
        },
      },
    }));
    const estMsg = await estimatePromise;
    assert.ok(estMsg.payload.estimate);
    assert.ok(["UNKNOWN", "NORMAL", "ELEVATED", "HIGH", "CRITICAL"].includes(estMsg.payload.estimate.level));

    c1.ws.close();
    c2.ws.close();
  });
});

test("persisted group realtime is conversation-scoped and never falls back to a DM", async () => {
  const senderId = "group-sender";
  const recipientId = "group-recipient";
  const directRecipientId = "direct-only-recipient";
  const conversationId = "00000000-0000-4000-8000-000000000101";
  const messageId = "00000000-0000-4000-8000-000000000102";
  const directConversationId = "00000000-0000-4000-8000-000000000103";
  const missingConversationMessageId = "00000000-0000-4000-8000-000000000104";
  const usersByTokenHash = new Map<string, string>();
  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    usersByTokenHash.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const senderToken = makeToken(senderId);
  const recipientToken = makeToken(recipientId);
  const directRecipientToken = makeToken(directRecipientId);
  let savedMessage: { conversationId: string; senderId: string; text: string } | undefined;
  const membersByConversation = new Map([
    [conversationId, new Set([senderId, recipientId])],
    [directConversationId, new Set([senderId, recipientId, directRecipientId])],
  ]);
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const userId = usersByTokenHash.get((values[0] as Buffer).toString("hex"));
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const userId = String(values[0]);
        const displayNames: Record<string, string> = {
          [senderId]: "Group sender",
          [recipientId]: "Group recipient",
          [directRecipientId]: "Direct-only recipient",
        };
        return {
          rows: [{
            username: userId,
            display_name: displayNames[userId] || "Realtime user",
            avatar: null,
            phone: null,
          }],
        };
      }
      if (sql.includes("SELECT 1") && sql.includes("FROM app_conversation_members")) {
        const members = membersByConversation.get(String(values[0]));
        return {
          rows: members?.has(String(values[1])) ? [{ "?column?": 1 }] : [],
        };
      }
      if (sql.includes("LEFT JOIN app_messages message")) {
        const requestedConversationId = String(values[0]);
        return {
          rows: [{
            type: requestedConversationId === conversationId ? "group" : "direct",
            role: String(values[1]) === senderId ? "member" : null,
            message_sender_id: savedMessage?.conversationId === requestedConversationId
              ? savedMessage.senderId
              : null,
            message_text: savedMessage?.conversationId === requestedConversationId
              ? savedMessage.text
              : null,
          }],
        };
      }
      if (sql.includes("SELECT member.user_id, member.is_locked, conversation.type")) {
        const members = membersByConversation.get(String(values[0]));
        return {
          rows: [...(members || [])].map((userId) => ({
            user_id: userId,
            type: String(values[0]) === conversationId ? "group" : "direct",
            is_locked: false,
          })),
        };
      }
      if (sql.includes("UPDATE app_message_receipts") || sql.includes("UPDATE app_messages")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected group realtime query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl, senderToken);
    const recipient = createConnectedClient(wsUrl, recipientToken);
    const directRecipient = createConnectedClient(wsUrl, directRecipientToken);
    await Promise.all([sender.openPromise, recipient.openPromise, directRecipient.openPromise]);

    const groupSubscribed = recipient.waitFor((message) =>
      message.type === "conversation:subscribed" &&
      message.payload?.conversationId === conversationId
    );
    const directSubscribed = recipient.waitFor((message) =>
      message.type === "conversation:subscribed" &&
      message.payload?.conversationId === directConversationId
    );
    const directRecipientSubscribed = directRecipient.waitFor((message) =>
      message.type === "conversation:subscribed" &&
      message.payload?.conversationId === directConversationId
    );
    recipient.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId,
    }));
    recipient.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId: directConversationId,
    }));
    directRecipient.ws.send(JSON.stringify({
      type: "conversation:subscribe",
      conversationId: directConversationId,
    }));
    await Promise.all([groupSubscribed, directSubscribed, directRecipientSubscribed]);

    const missingConversationRejected = sender.waitFor((message) =>
      message.type === "chat:send_rejected" &&
      message.payload.messageId === missingConversationMessageId
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationType: "group",
      payload: {
        id: missingConversationMessageId,
        targetUserId: directRecipientId,
        targetUsername: "direct-only-recipient",
        text: "Must not fall back to a DM",
      },
    }));
    await missingConversationRejected;
    assert.equal(directRecipient.hasMessage((message) =>
      message.type === "chat:message" && message.payload?.id === missingConversationMessageId
    ), false);

    const rejectedPromise = sender.waitFor((message) =>
      message.type === "chat:send_rejected" && message.payload.messageId === messageId
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId,
      conversationType: "group",
      payload: { id: messageId, conversationId, conversationType: "group", text: "Not persisted" },
    }));
    await rejectedPromise;
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(recipient.hasMessage((message) =>
      message.type === "chat:message" && message.payload?.id === messageId
    ), false);

    savedMessage = { conversationId, senderId, text: "Saved message" };
    const deliveredPromise = recipient.waitFor((message) =>
      message.type === "chat:message" && message.payload?.id === messageId
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId,
      conversationType: "direct",
      payload: {
        id: messageId,
        conversationId: directConversationId,
        conversationType: "direct",
        targetUserId: directRecipientId,
        targetUsername: "direct-only-recipient",
        text: savedMessage.text,
      },
    }));
    const delivered = await deliveredPromise;
    assert.equal(delivered.payload.text, "Saved message");
    assert.equal(delivered.conversationId, conversationId);
    assert.equal(delivered.conversationType, "group");
    assert.equal(delivered.payload.conversationId, conversationId);
    assert.equal(delivered.payload.conversationType, "group");
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(recipient.countMessages((message) =>
      message.type === "chat:message" && message.payload?.id === messageId
    ), 1);
    assert.equal(directRecipient.hasMessage((message) =>
      message.type === "chat:message" && message.payload?.id === messageId
    ), false);

    sender.ws.close();
    recipient.ws.close();
    directRecipient.ws.close();
  }, database);
});

test("persisted direct messages reach online members before they subscribe to the conversation", async () => {
  const senderId = "00000000-0000-4000-8000-000000000201";
  const recipientId = "00000000-0000-4000-8000-000000000202";
  const conversationId = "00000000-0000-4000-8000-000000000203";
  const messageId = "00000000-0000-4000-8000-000000000204";
  const usersByTokenHash = new Map<string, string>();
  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    usersByTokenHash.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const senderToken = makeToken(senderId);
  const recipientToken = makeToken(recipientId);
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const userId = usersByTokenHash.get((values[0] as Buffer).toString("hex"));
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const userId = String(values[0]);
        return {
          rows: [{
            username: userId === senderId ? "sender" : "recipient",
            display_name: userId === senderId ? "Sender" : "Recipient",
            avatar: null,
            phone: null,
          }],
        };
      }
      if (sql.includes("LEFT JOIN app_messages message")) {
        assert.deepEqual(values, [conversationId, senderId, messageId]);
        return {
          rows: [{
            type: "direct",
            role: "member",
            message_sender_id: senderId,
            message_text: "Hi",
          }],
        };
      }
      if (sql.includes("SELECT member.user_id, member.is_locked, conversation.type")) {
        assert.deepEqual(values, [conversationId]);
        return {
          rows: [
            { user_id: senderId, type: "direct", is_locked: false },
            { user_id: recipientId, type: "direct", is_locked: false },
          ],
        };
      }
      if (sql.includes("FROM app_user_connections connection")) {
        return { rows: [{ connected: true }] };
      }
      if (sql.includes("UPDATE app_message_receipts") || sql.includes("UPDATE app_messages")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected direct-message delivery query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl, senderToken);
    const recipient = createConnectedClient(wsUrl, recipientToken);
    await Promise.all([sender.openPromise, recipient.openPromise]);

    const recipientMessage = recipient.waitFor((message) =>
      message.type === "chat:message" && message.payload?.id === messageId
    );
    const senderDelivered = sender.waitFor((message) =>
      message.type === "chat:delivered" && message.payload?.messageId === messageId
    );
    sender.ws.send(JSON.stringify({
      type: "chat:message",
      conversationId,
      conversationType: "direct",
      payload: {
        id: messageId,
        conversationId,
        conversationType: "direct",
        text: "Hi",
      },
    }));

    const [received, delivered] = await Promise.all([recipientMessage, senderDelivered]);
    assert.equal(received.payload.text, "Hi");
    assert.equal(delivered.payload.status, "delivered");

    sender.ws.close();
    recipient.ws.close();
  }, database);
});

test("WebSocket relays live workspace collaboration events to other clients", async () => {
  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl);
    const receiver = createConnectedClient(wsUrl);
    await Promise.all([sender.openPromise, receiver.openPromise]);

    const eventTypes = [
      "whiteboard:stroke",
      "whiteboard:clear",
      "collab:notes",
      "collab:task",
      "collab:sticky",
    ];
    const received = eventTypes.map((type) =>
      receiver.waitFor((message) => message.type === type)
    );

    sender.ws.send(JSON.stringify({
      type: "whiteboard:stroke",
      payload: {
        points: [{ x: 0.1, y: 0.2 }, { x: 0.3, y: 0.4 }],
        normalized: true,
        color: "#10b981",
        width: 0.005,
        tool: "pen",
      },
    }));
    sender.ws.send(JSON.stringify({ type: "whiteboard:clear", payload: {} }));
    sender.ws.send(JSON.stringify({ type: "collab:notes", payload: { content: "Updated notes" } }));
    sender.ws.send(JSON.stringify({ type: "collab:task", payload: { taskId: "task-1", completed: true } }));
    sender.ws.send(JSON.stringify({ type: "collab:sticky", payload: { action: "move", id: 1, x: 10, y: 20 } }));

    const messages = await Promise.all(received);
    assert.deepEqual(messages.map((message) => message.type), eventTypes);
    assert.equal(messages[0].payload.normalized, true);
    assert.equal(messages[2].payload.content, "Updated notes");
    assert.equal(messages[3].payload.completed, true);
    assert.equal(messages[4].payload.action, "move");
    sender.ws.close();
    receiver.ws.close();
  });
});

test("authenticated workspace events persist and reach only workspace members", async () => {
  const ownerId = "00000000-0000-4000-8000-000000000401";
  const memberId = "00000000-0000-4000-8000-000000000402";
  const outsiderId = "00000000-0000-4000-8000-000000000403";
  const workspaceId = "00000000-0000-4000-8000-000000000404";
  const userIdsByTokenHash = new Map<string, string>();
  const tokenFor = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    userIdsByTokenHash.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const ownerToken = tokenFor(ownerId);
  const memberToken = tokenFor(memberId);
  const outsiderToken = tokenFor(outsiderId);
  const persistedNotes: string[] = [];
  let latestPersistedNotes = "";
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("FROM app_sessions")) {
        const tokenHash = Buffer.isBuffer(values[0]) ? values[0].toString("hex") : "";
        const userId = userIdsByTokenHash.get(tokenHash);
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("FROM app_users WHERE id = $1")) {
        return {
          rows: [{
            username: "workspace-user",
            display_name: "Workspace User",
            avatar: null,
            phone: null,
          }],
        };
      }
      if (sql.includes("SELECT user_id FROM app_workspace_members")) {
        return { rows: [{ user_id: ownerId }, { user_id: memberId }] };
      }
      if (sql.includes("SELECT notes FROM app_workspaces WHERE id = $1")) {
        return { rows: [{ notes: latestPersistedNotes }] };
      }
      if (sql.includes("UPDATE app_workspaces SET notes = $2")) {
        const content = String(values[1]);
        if (content === "Older edit") {
          await new Promise((resolve) => setTimeout(resolve, 35));
        }
        persistedNotes.push(content);
        latestPersistedNotes = content;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected workspace realtime query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const owner = createConnectedClient(wsUrl, ownerToken);
    const member = createConnectedClient(wsUrl, memberToken);
    const outsider = createConnectedClient(wsUrl, outsiderToken);
    await Promise.all([owner.openPromise, member.openPromise, outsider.openPromise]);

    const delivered = member.waitFor((message) =>
      message.type === "collab:notes" && message.payload.workspaceId === workspaceId
    );
    owner.ws.send(JSON.stringify({
      type: "collab:notes",
      payload: { workspaceId, content: "Shared notes" },
    }));
    const received = await delivered;
    assert.equal(received.payload.content, "Shared notes");
    assert.equal(outsider.hasMessage((message) =>
      message.type === "collab:notes" && message.payload.workspaceId === workspaceId
    ), false);
    assert.deepEqual(persistedNotes, ["Shared notes"]);

    const olderEditDelivery = member.waitFor((message) =>
      message.type === "collab:notes" && message.payload.content === "Older edit"
    );
    const latestEditDelivery = member.waitFor((message) =>
      message.type === "collab:notes" && message.payload.content === "Latest edit"
    );
    owner.ws.send(JSON.stringify({
      type: "collab:notes",
      payload: { workspaceId, content: "Older edit" },
    }));
    owner.ws.send(JSON.stringify({
      type: "collab:notes",
      payload: { workspaceId, content: "Latest edit" },
    }));
    await Promise.all([olderEditDelivery, latestEditDelivery]);
    assert.deepEqual(persistedNotes, ["Shared notes", "Older edit", "Latest edit"]);
    assert.equal(latestPersistedNotes, "Latest edit");

    const ydoc = new Y.Doc();
    ydoc.getMap("test").set("value", "merged update");
    const update = Buffer.from(Y.encodeStateAsUpdate(ydoc)).toString("base64");
    const richDelivery = member.waitFor((message) =>
      message.type === "collab:notes" &&
      message.payload.workspaceId === workspaceId &&
      message.payload.version === 2
    );
    owner.ws.send(JSON.stringify({
      type: "collab:notes",
      payload: {
        workspaceId,
        version: 2,
        update,
        content: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Rich notes" }] }] },
      },
    }));
    const richMessage = await richDelivery;
    assert.equal(richMessage.payload.update, update);
    const storedRichNotes = JSON.parse(latestPersistedNotes) as { version: number; update: string };
    assert.equal(storedRichNotes.version, 2);
    const restoredDoc = new Y.Doc();
    Y.applyUpdate(restoredDoc, Buffer.from(storedRichNotes.update, "base64"));
    assert.equal(restoredDoc.getMap("test").get("value"), "merged update");
    ydoc.destroy();
    restoredDoc.destroy();

    owner.ws.close();
    member.ws.close();
    outsider.ws.close();
  }, database);
});

test("online users can invite each other to a validated Tic-Tac-Toe match", async () => {
  const playerXId = "00000000-0000-4000-8000-000000000411";
  const playerOId = "00000000-0000-4000-8000-000000000412";
  const userIdsByTokenHash = new Map<string, string>();
  const tokenFor = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    userIdsByTokenHash.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const playerXToken = tokenFor(playerXId);
  const playerOToken = tokenFor(playerOId);
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("FROM app_sessions")) {
        const tokenHash = Buffer.isBuffer(values[0]) ? values[0].toString("hex") : "";
        const userId = userIdsByTokenHash.get(tokenHash);
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT id FROM app_users WHERE id = $1")) {
        return { rows: [{ id: values[0] }] };
      }
      if (sql.includes("FROM app_user_blocks")) return { rows: [] };
      if (sql.includes("FROM app_users WHERE id = $1")) {
        const id = String(values[0]);
        return {
          rows: [{
            id,
            username: id === playerXId ? "player-x" : "player-o",
            display_name: id === playerXId ? "Player X" : "Player O",
            avatar: null,
            phone: null,
          }],
        };
      }
      throw new Error(`Unexpected Tic-Tac-Toe query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const playerX = createConnectedClient(wsUrl, playerXToken);
    await playerX.openPromise;

    const inviteSent = playerX.waitFor((message) => message.type === "game:invite:sent");
    playerX.ws.send(JSON.stringify({
      type: "game:invite",
      payload: { targetUserId: playerOId, gameType: "tic-tac-toe" },
    }));
    const sent = await inviteSent;
    assert.equal(sent.payload.isOnline, false);

    const playerO = createConnectedClient(wsUrl, playerOToken);
    await playerO.openPromise;
    const receivedInvite = await playerO.waitFor((message) => message.type === "game:invitation");
    assert.equal(receivedInvite.payload.inviteId, sent.payload.inviteId);

    const startedX = playerX.waitFor((message) => message.type === "game:started");
    const startedO = playerO.waitFor((message) => message.type === "game:started");
    playerO.ws.send(JSON.stringify({
      type: "game:invite:respond",
      payload: { inviteId: receivedInvite.payload.inviteId, accepted: true },
    }));
    const [gameForX, gameForO] = await Promise.all([startedX, startedO]);
    const gameId = gameForX.payload.gameId;
    assert.equal(gameForO.payload.gameId, gameId);
    assert.equal(gameForX.payload.players.X.id, playerXId);
    assert.equal(gameForX.payload.players.O.id, playerOId);

    const wrongTurn = playerO.waitFor((message) => message.type === "game:move:error");
    playerO.ws.send(JSON.stringify({ type: "game:move", payload: { gameId, cellIndex: 0 } }));
    await wrongTurn;

    const makeMove = async (client: ReturnType<typeof createConnectedClient>, cellIndex: number) => {
      const stateForX = playerX.waitForNext((message) => message.type === "game:state");
      const stateForO = playerO.waitForNext((message) => message.type === "game:state");
      client.ws.send(JSON.stringify({ type: "game:move", payload: { gameId, cellIndex } }));
      const [xState] = await Promise.all([stateForX, stateForO]);
      return xState;
    };
    await makeMove(playerX, 0);
    await makeMove(playerO, 3);
    await makeMove(playerX, 1);
    await makeMove(playerO, 4);
    const winningMove = await makeMove(playerX, 2);
    assert.equal(winningMove.payload.winnerUserId, playerXId);
    assert.deepEqual(winningMove.payload.board, ["X", "X", "X", "O", "O", null, null, null, null]);

    playerX.ws.close();
    playerO.ws.close();
  }, database);
});

test("persisted direct-chat reactions reach other conversation members", async () => {
  const senderId = "00000000-0000-4000-8000-000000000311";
  const recipientId = "00000000-0000-4000-8000-000000000312";
  const conversationId = "00000000-0000-4000-8000-000000000313";
  const messageId = "00000000-0000-4000-8000-000000000314";
  const usersByTokenHash = new Map<string, string>();
  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    usersByTokenHash.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const senderToken = makeToken(senderId);
  const recipientToken = makeToken(recipientId);
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const userId = usersByTokenHash.get((values[0] as Buffer).toString("hex"));
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const userId = String(values[0]);
        return {
          rows: [{
            username: userId === senderId ? "sender" : "recipient",
            display_name: userId === senderId ? "Sender" : "Recipient",
            avatar: null,
            phone: null,
          }],
        };
      }
      if (sql.includes("UPDATE app_messages AS m")) {
        assert.match(sql, /app_user_blocks/);
        assert.doesNotMatch(sql, /app_user_connections/);
        assert.deepEqual(values.slice(0, 3), [messageId, conversationId, senderId]);
        return { rows: [{ reactions: { "❤️": [senderId] } }], rowCount: 1 };
      }
      if (sql.includes("SELECT member.user_id, member.is_locked, conversation.type")) {
        return {
          rows: [
            { user_id: senderId, type: "direct" },
            { user_id: recipientId, type: "direct" },
          ],
        };
      }
      throw new Error(`Unexpected direct-reaction query: ${sql}`);
    },
  } as unknown as Pool;

  await withRealtimeServer(async (wsUrl) => {
    const sender = createConnectedClient(wsUrl, senderToken);
    const recipient = createConnectedClient(wsUrl, recipientToken);
    await Promise.all([sender.openPromise, recipient.openPromise]);
    await Promise.all([
      sender.waitFor((message) => message.type === "presence:update" &&
        message.payload.onlineUsers.some((user: any) => user.userId === senderId)),
      recipient.waitFor((message) => message.type === "presence:update" &&
        message.payload.onlineUsers.some((user: any) => user.userId === recipientId)),
    ]);

    const reactionPromise = recipient.waitFor((message) =>
      message.type === "chat:reaction" && message.payload.messageId === messageId
    );
    const selfEchoPromise = sender.waitFor((message) =>
      message.type === "chat:reaction" && message.payload.messageId === messageId
    );
    const response = await fetch(new URL(wsUrl).origin.replace(/^ws:/, "http:") +
      `/api/conversations/${conversationId}/messages/${messageId}/reactions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${senderToken}`,
      },
      body: JSON.stringify({ emoji: "❤️", isReacting: true }),
    });
    assert.equal(response.status, 200);
    const [reaction, selfEcho] = await Promise.all([reactionPromise, selfEchoPromise]);
    assert.equal(reaction.payload.userId, senderId);
    assert.equal(reaction.payload.emoji, "❤️");
    assert.equal(reaction.payload.isSelfEcho, undefined);
    assert.equal(selfEcho.payload.userId, senderId);
    assert.equal(selfEcho.payload.isSelfEcho, true);

    sender.ws.close();
    recipient.ws.close();
  }, database);
});

test("authenticated call signaling is routed only to participants, including phone-only targets", async () => {
  const tokenUsers = new Map<string, string>();
  const profiles = new Map([
    ["caller-user", { username: "caller", display_name: "Caller", avatar: null, phone: "+15551230001" }],
    ["callee-user", { username: "callee", display_name: "Callee", avatar: null, phone: "+15551230002" }],
    ["other-user", { username: "other", display_name: "Other", avatar: null, phone: "+15551230003" }],
    ["outsider-user", { username: "outsider", display_name: "Outsider", avatar: null, phone: "+15551230004" }],
  ]);
  const extraUserIds = Array.from({ length: 7 }, (_, index) => `extra-user-${index + 1}`);
  const overflowUserId = "overflow-user";
  let readReceiptsEnabled = true;
  const readsByMessage = new Map<string, Set<string>>();
  for (const [index, userId] of [...extraUserIds, overflowUserId].entries()) {
    profiles.set(userId, {
      username: userId,
      display_name: `Participant ${index + 1}`,
      avatar: null,
      phone: `+155512301${String(index).padStart(2, "0")}`,
    });
  }
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const tokenHash = (values[0] as Buffer).toString("hex");
        const userId = tokenUsers.get(tokenHash);
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const profile = profiles.get(String(values[0]));
        return { rows: profile ? [profile] : [] };
      }
      if (sql.includes("right(regexp_replace(COALESCE(phone")) {
        const targetPhone = String(values[0]);
        const match = [...profiles.entries()].find(([, profile]) =>
          profile.phone?.replace(/\D/g, "").endsWith(targetPhone)
        );
        return { rows: match ? [{ id: match[0] }] : [] };
      }
      if (sql.includes("INSERT INTO app_message_receipts AS receipt")) {
        assert.match(sql, /ON CONFLICT \(message_id, user_id\) DO UPDATE/);
        assert.match(sql, /message\.conversation_id = \$2/);
        assert.match(sql, /member\.user_id = \$3/);
        assert.match(sql, /receipt_state = 'read'/);
        const ids = Array.isArray(values[0]) ? values[0] as string[] : [String(values[0])];
        const readerId = String(values[2]);
        for (const id of ids) {
          const readers = readsByMessage.get(id) ?? new Set<string>();
          readers.add(readerId);
          readsByMessage.set(id, readers);
        }
        return { rows: ids.map((id) => ({ id, readReceiptsEnabled })) };
      }
      if (sql.includes("UPDATE app_messages message")) {
        const ids = values[0] as string[];
        const completed = ids.filter((id) => {
          const readers = readsByMessage.get(id);
          return readers?.has("callee-user") && readers.has(extraUserIds[0] ?? "");
        });
        return { rows: completed.map((id) => ({ id })) };
      }
      if (
        sql.includes("UPDATE app_messages") &&
        !sql.includes("UPDATE app_messages m") &&
        !sql.includes("UPDATE app_messages AS m")
      ) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("UPDATE app_messages m")) {
        return { rows: (values[0] as string[]).map((id) => ({ id })) };
      }
      if (sql.includes("SELECT member.user_id, member.is_locked, conversation.type")) {
        return {
          rows: [
            { user_id: "caller-user", type: "group" },
            { user_id: "callee-user", type: "group" },
            { user_id: extraUserIds[0], type: "group" },
          ],
        };
      }
      if (sql.includes("SELECT user_id FROM app_conversation_members")) {
        return { rows: [{ user_id: "caller-user" }, { user_id: "callee-user" }] };
      }
      if (sql.includes("FROM app_user_connections connection")) {
        return { rows: [{ connected: true }] };
      }
      throw new Error(`Unexpected realtime test database query: ${sql}`);
    },
  } as unknown as Pool;

  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    tokenUsers.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };

  await withRealtimeServer(async (wsUrl) => {
    const caller = createConnectedClient(wsUrl, makeToken("caller-user"));
    const callee = createConnectedClient(wsUrl, makeToken("callee-user"));
    const unrelated = createConnectedClient(wsUrl, makeToken("other-user"));
    const outsider = createConnectedClient(wsUrl, makeToken("outsider-user"));
    const extraClients = extraUserIds.map((userId) => createConnectedClient(wsUrl, makeToken(userId)));
    const overflowClient = createConnectedClient(wsUrl, makeToken(overflowUserId));
    const allClients = [caller, callee, unrelated, outsider, ...extraClients, overflowClient];
    await Promise.all(allClients.map(({ openPromise }) => openPromise));

    await Promise.all([
      ...allClients.map((connectedClient) =>
        connectedClient.waitFor((message) => message.type === "presence:update" && message.payload.onlineUsers.length === 12)
      ),
    ]);

    const callId = "phone-targeted-call";
    const invitePromise = callee.waitFor((message) => message.type === "call:invite" && message.callId === callId);
    const ringingPromise = caller.waitFor((message) => message.type === "call:ringing" && message.callId === callId);
    caller.ws.send(JSON.stringify({
      type: "call:invite",
      callId,
      payload: {
        callId,
        targetPhone: "5551230002",
        peerName: "Recipient's name shown on caller device",
        fromUser: { id: "spoofed-user", displayName: "Spoofed caller" },
        isVideo: true,
      },
    }));
    const [invite] = await Promise.all([invitePromise, ringingPromise]);
    assert.equal(invite.payload.fromUser.id, "caller-user");
    assert.equal(invite.payload.fromUser.displayName, "Caller");
    assert.equal(invite.payload.peerName, "Recipient's name shown on caller device");

    callee.ws.send(JSON.stringify({
      type: "call:chat",
      callId,
      payload: {
        id: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        text: "Call has not been accepted yet",
      },
    }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(callee.hasMessage((message) => message.type === "call:chat"), false);

    const acceptPromise = caller.waitFor((message) => message.type === "call:accept" && message.callId === callId);
    callee.ws.send(JSON.stringify({ type: "call:accept", callId, payload: { callId } }));
    await acceptPromise;

    const participantAddedPromise = caller.waitFor((message) =>
      message.type === "call:participant-invited" &&
      message.callId === callId &&
      message.payload.participant.id === "other-user"
    );
    const addedInvitePromise = unrelated.waitFor((message) =>
      message.type === "call:invite" && message.callId === callId && message.payload.groupInvite
    );
    callee.ws.send(JSON.stringify({
      type: "call:add-participant",
      callId,
      payload: { targetUserId: "other-user", isVideo: true },
    }));
    const [participantAdded, addedInvite] = await Promise.all([participantAddedPromise, addedInvitePromise]);
    assert.equal(participantAdded.payload.participant.displayName, "Other");
    assert.equal(addedInvite.payload.fromUser.id, "callee-user");

    const groupSnapshotPromise = caller.waitFor((message) =>
      message.type === "call:participants" &&
      message.callId === callId &&
      message.payload.participants.some((participant: { id: string }) => participant.id === "other-user")
    );
    unrelated.ws.send(JSON.stringify({ type: "call:accept", callId, payload: { callId } }));
    const groupSnapshot = await groupSnapshotPromise;
    assert.deepEqual(
      groupSnapshot.payload.participants.map((participant: { id: string }) => participant.id).sort(),
      ["callee-user", "caller-user", "other-user"],
    );

    for (const [index, participantClient] of extraClients.entries()) {
      const targetUserId = extraUserIds[index];
      assert.ok(targetUserId);
      const invitePromise = participantClient.waitFor((message) =>
        message.type === "call:invite" && message.callId === callId && message.payload.groupInvite
      );
      callee.ws.send(JSON.stringify({
        type: "call:add-participant",
        callId,
        payload: { targetUserId, isVideo: true },
      }));
      await invitePromise;

      const participantSnapshotPromise = caller.waitFor((message) =>
        message.type === "call:participants" &&
        message.callId === callId &&
        message.payload.participants.some((participant: { id: string }) => participant.id === targetUserId)
      );
      participantClient.ws.send(JSON.stringify({ type: "call:accept", callId, payload: { callId } }));
      await participantSnapshotPromise;
    }

    const capacityErrorPromise = callee.waitFor((message) =>
      message.type === "call:add-participant:error" &&
      message.callId === callId &&
      message.payload.reason.includes("10-person")
    );
    callee.ws.send(JSON.stringify({
      type: "call:add-participant",
      callId,
      payload: { targetUserId: overflowUserId, isVideo: true },
    }));
    await capacityErrorPromise;
    assert.equal(
      overflowClient.hasMessage((message) => message.type === "call:invite" && message.callId === callId),
      false,
    );

    const callStrokeCallerPromise = caller.waitFor((message) =>
      message.type === "whiteboard:stroke" && message.callId === callId
    );
    const callStrokeGroupPromise = unrelated.waitFor((message) =>
      message.type === "whiteboard:stroke" && message.callId === callId
    );
    callee.ws.send(JSON.stringify({
      type: "whiteboard:stroke",
      callId,
      payload: { points: [{ x: 0.1, y: 0.2 }], color: "#10b981", width: 3 },
    }));
    await Promise.all([callStrokeCallerPromise, callStrokeGroupPromise]);
    await new Promise((resolve) => setTimeout(resolve, 30));
    assert.equal(outsider.hasMessage((message) => message.type === "whiteboard:stroke" && message.callId === callId), false);

    const readyPromise = caller.waitFor((message) => message.type === "call:ready" && message.callId === callId);
    callee.ws.send(JSON.stringify({ type: "call:ready", callId, payload: { callId } }));
    const ready: RealtimeMessage = await readyPromise;
    assert.equal(ready.payload?.fromUserId, "callee-user");

    const signalPromise = caller.waitFor((message) =>
      message.type === "webrtc:signal" &&
      message.callId === callId &&
      message.payload.toUserId === "caller-user"
    );
    callee.ws.send(JSON.stringify({
      type: "webrtc:signal",
      callId,
      payload: {
        callId,
        toUserId: "caller-user",
        signal: { candidate: { candidate: "candidate:1", sdpMid: "0" } },
      },
    }));
    const signal = await signalPromise;
    assert.equal(signal.payload.fromUserId, "callee-user");

    const callChatPromise = callee.waitFor((message) =>
      message.type === "call:chat" && message.callId === callId
    );
    const groupChatPromise = unrelated.waitFor((message) =>
      message.type === "call:chat" && message.callId === callId
    );
    caller.ws.send(JSON.stringify({
      type: "call:chat",
      callId,
      payload: {
        id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        text: "Ephemeral call message",
        senderId: "spoofed-user",
        senderName: "Spoofed sender",
      },
    }));
    const [callChat, groupChat] = await Promise.all([callChatPromise, groupChatPromise]);
    assert.equal(callChat.payload.senderId, "caller-user");
    assert.equal(callChat.payload.senderName, "Caller");
    assert.equal(callChat.payload.text, "Ephemeral call message");
    assert.equal(groupChat.payload.id, callChat.payload.id);

    outsider.ws.send(JSON.stringify({
      type: "call:chat",
      callId,
      payload: {
        id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        text: "Should not be routed",
      },
    }));

    const messageId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const partialReadPromise = caller.waitFor((message) =>
      message.type === "chat:read" &&
      message.payload.messageIds?.includes(messageId) &&
      message.payload.status === "delivered"
    );
    callee.ws.send(JSON.stringify({
      type: "chat:read",
      conversationId: "conversation-1",
      payload: { messageIds: [messageId] },
    }));
    const partialRead = await partialReadPromise;
    assert.deepEqual(partialRead.payload.messageIds, [messageId]);
    assert.equal(partialRead.payload.status, "delivered");

    const fullReadPromise = caller.waitFor((message) =>
      message.type === "chat:read" &&
      message.payload.messageIds?.includes(messageId) &&
      message.payload.status === "read"
    );
    extraClients[0]?.ws.send(JSON.stringify({
      type: "chat:read",
      conversationId: "conversation-1",
      payload: { messageIds: [messageId] },
    }));
    const fullRead = await fullReadPromise;
    assert.equal(fullRead.payload.status, "read");

    readReceiptsEnabled = false;
    const privateMessageId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    callee.ws.send(JSON.stringify({
      type: "chat:read",
      conversationId: "conversation-1",
      payload: { messageIds: [privateMessageId] },
    }));
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(readsByMessage.get(privateMessageId)?.has("callee-user"), true);
    assert.equal(
      caller.hasMessage((message) =>
        message.type === "chat:read" && message.payload.messageIds?.includes(privateMessageId)
      ),
      false,
    );

    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(outsider.hasMessage((message) => message.callId === callId), false);
    assert.equal(caller.hasMessage((message) => message.type === "call:chat" && message.payload?.text === "Should not be routed"), false);
    caller.ws.close();
    callee.ws.close();
    unrelated.ws.close();
    outsider.ws.close();
    for (const participantClient of extraClients) participantClient.ws.close();
    overflowClient.ws.close();
  }, database);
});

test("offline call invitations send push alerts and replay when the recipient reconnects", async () => {
  const callerId = "00000000-0000-4000-8000-000000000101";
  const recipientId = "00000000-0000-4000-8000-000000000102";
  const tokenUsers = new Map<string, string>();
  const profiles = new Map([
    [callerId, { username: "caller", display_name: "Caller", avatar: null, phone: null }],
    [recipientId, { username: "recipient", display_name: "Recipient", avatar: null, phone: null }],
  ]);
  const makeToken = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    tokenUsers.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const tokenHash = (values[0] as Buffer).toString("hex");
        const userId = tokenUsers.get(tokenHash);
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT username, display_name, avatar, phone FROM app_users")) {
        const profile = profiles.get(String(values[0]));
        return { rows: profile ? [profile] : [] };
      }
      if (sql.includes("SELECT id FROM app_users WHERE id = $1")) {
        const userId = String(values[0]);
        return { rows: profiles.has(userId) ? [{ id: userId }] : [] };
      }
      if (sql.includes("FROM app_user_connections connection")) {
        return { rows: [{ connected: true }] };
      }
      throw new Error(`Unexpected offline-call test database query: ${sql}`);
    },
  } as unknown as Pool;
  const sentPushes: Array<{ userId: string; payload: PushNotificationPayload }> = [];
  const callId = "00000000-0000-4000-8000-000000000103";

  await withRealtimeServer(async (wsUrl) => {
    const caller = createConnectedClient(wsUrl, makeToken(callerId));
    await caller.openPromise;
    await caller.waitFor((message) => message.type === "connection:ack");
    caller.ws.send(JSON.stringify({
      type: "call:invite",
      callId,
      payload: { callId, targetUserId: recipientId, isVideo: false },
    }));

    await caller.waitFor((message) => message.type === "call:ringing" && message.callId === callId);
    assert.deepEqual(sentPushes, [{
      userId: recipientId,
      payload: {
        type: "call",
        title: "Incoming voice call",
        body: "Caller is calling you",
        url: "/",
        callId,
        isVideo: false,
        tag: `call-${callId}`,
      },
    }]);

    const recipient = createConnectedClient(wsUrl, makeToken(recipientId));
    await recipient.openPromise;
    const invite = await recipient.waitFor(
      (message) => message.type === "call:invite" && message.callId === callId,
    );
    assert.equal(invite.payload.fromUser.id, callerId);
    assert.equal(invite.payload.fromUser.displayName, "Caller");

    const accepted = caller.waitFor(
      (message) => message.type === "call:accept" && message.callId === callId,
    );
    recipient.ws.send(JSON.stringify({ type: "call:accept", callId, payload: { callId } }));
    await accepted;
    caller.ws.close();
    recipient.ws.close();
  }, database, async (userId, payload) => {
    sentPushes.push({ userId, payload });
  });
});

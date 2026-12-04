import test from "node:test";
import assert from "node:assert/strict";
import { createHash, randomBytes, randomUUID } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp, mkdir, writeFile, rm } from "node:fs/promises";
import { Readable } from "node:stream";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";
import type { DocumentAnnotation, DocumentAnnotationEvent } from "../../apps/api/src/conversations.js";
import type { LinkPreviewFetcher } from "../../apps/api/src/linkPreviews.js";
import type { R2AttachmentStorage } from "../../apps/api/src/objectStorage.js";

async function withServer(
  database: Pool | undefined,
  run: (baseUrl: string) => Promise<void>,
  options: {
    staticDir?: string;
    corsOrigin?: string;
    trustProxy?: boolean;
    notifyReadReceipt?: (conversationId: string, readerId: string, messageIds: string[]) => Promise<void>;
    notifyMessageDeleted?: (payload: {
      messageId: string;
      conversationId: string;
      deletedBy: string;
      ghostUnsend?: boolean;
      moderated?: boolean;
    }) => Promise<void>;
    notifyMessageReaction?: (payload: {
      messageId: string;
      conversationId: string;
      userId: string;
      emoji: string;
      isReacting: boolean;
    }) => Promise<void>;
    notifyDocumentAnnotation?: (payload: DocumentAnnotationEvent) => Promise<void>;
    notifyConnectionRequest?: (
      userId: string,
      payload: { requestId: string; sender: { id: string; displayName: string; username: string } },
    ) => void;
    pushDelivery?: { isConfigured: boolean; publicKey: string | null };
    attachmentStorage?: R2AttachmentStorage;
    linkPreviewFetcher?: LinkPreviewFetcher;
  } = {},
) {
  const logger = pino({ enabled: false });
  const app = createApp({ logger, ...(database ? { database } : {}), ...options });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  try {
    await run(`http://127.0.0.1:${address.port}`);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
}

test("liveness endpoint returns a request ID and healthy response", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/live`);
    assert.equal(response.status, 200);
    assert.match(response.headers.get("x-request-id") ?? "", /^[0-9a-f-]{36}$/);
    assert.deepEqual(await response.json(), { status: "ok" });
  });
});

test("read receipt privacy preference is persisted for the authenticated user", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000021";
  let savedValue: boolean | undefined;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("UPDATE app_users") && sql.includes("read_receipts_enabled")) {
        savedValue = values[0] as boolean;
        assert.equal(values[1], userId);
        return {
          rows: [{
            id: userId,
            username: "reader",
            displayName: "Reader",
            readReceiptsEnabled: savedValue,
          }],
        };
      }
      throw new Error(`Unexpected privacy-settings query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/privacy-settings`, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ readReceiptsEnabled: false }),
    });

    assert.equal(response.status, 200);
    assert.equal(savedValue, false);
    assert.equal((await response.json() as { user: { readReceiptsEnabled: boolean } }).user.readReceiptsEnabled, false);
  });
});

test("workspace state initializes once and accepts shared whiteboard snapshots", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const ownerId = "00000000-0000-4000-8000-000000000022";
  const workspaceId = "00000000-0000-4000-8000-000000000023";
  let stateInitialized = false;
  let savedState = {
    notes: "",
    tasks: [] as [string, boolean][],
    stickyCards: [] as { id: number; x: number; y: number; text: string; bg: string }[],
    whiteboardSnapshot: null as string | null,
  };
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: ownerId }] };
      }
      if (sql.includes("INSERT INTO app_workspaces")) {
        return { rows: [{ id: workspaceId }] };
      }
      if (sql.includes("INSERT INTO app_workspace_members")) {
        return { rows: [] };
      }
      if (sql.includes("SELECT workspace.id")) {
        return {
          rows: [{
            id: workspaceId,
            ownerUserId: ownerId,
            notes: savedState.notes,
            tasks: savedState.tasks,
            stickyCards: savedState.stickyCards,
            whiteboardSnapshot: savedState.whiteboardSnapshot,
            stateInitialized,
          }],
        };
      }
      if (sql.includes("SELECT member.user_id AS id")) {
        return {
          rows: [{
            id: ownerId,
            role: "owner",
            displayName: "Workspace Owner",
            username: "workspace-owner",
            avatar: null,
          }],
        };
      }
      if (sql.includes("UPDATE app_workspaces workspace")) {
        if (stateInitialized) return { rows: [], rowCount: 0 };
        savedState = {
          notes: String(values[2]),
          tasks: JSON.parse(String(values[3])) as [string, boolean][],
          stickyCards: JSON.parse(String(values[4])) as typeof savedState.stickyCards,
          whiteboardSnapshot: String(values[5]),
        };
        stateInitialized = true;
        return { rows: [{ id: workspaceId }], rowCount: 1 };
      }
      throw new Error(`Unexpected workspace state query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const cookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
    const initialResponse = await fetch(`${baseUrl}/api/workspaces`, {
      headers: { cookie },
    });
    assert.equal(initialResponse.status, 200);
    const initial = await initialResponse.json() as { workspace: { id: string; state: unknown } };
    assert.equal(initial.workspace.id, workspaceId);
    assert.equal(initial.workspace.state, null);

    const snapshot = `data:image/png;base64,${Buffer.alloc(60_000).toString("base64")}`;
    const firstInitialization = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/state`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        notes: "Shared notes",
        tasks: [["Review", false]],
        stickyCards: [],
        whiteboardSnapshot: snapshot,
      }),
    });
    assert.equal(firstInitialization.status, 200);
    assert.deepEqual(await firstInitialization.json(), { initialized: true });

    const repeatedInitialization = await fetch(`${baseUrl}/api/workspaces/${workspaceId}/state`, {
      method: "PUT",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        notes: "Should not replace shared notes",
        tasks: [],
        stickyCards: [],
        whiteboardSnapshot: null,
      }),
    });
    assert.deepEqual(await repeatedInitialization.json(), { initialized: false });

    const loadedResponse = await fetch(`${baseUrl}/api/workspaces`, { headers: { cookie } });
    const loaded = await loadedResponse.json() as {
      workspace: { state: typeof savedState };
    };
    assert.equal(loadedResponse.status, 200);
    assert.equal(loaded.workspace.state.notes, "Shared notes");
    assert.equal(loaded.workspace.state.whiteboardSnapshot, snapshot);
  });
});

test("read receipt details show timestamps only when a recipient allows them", async () => {
  const senderId = "00000000-0000-4000-8000-000000000031";
  const readerId = "00000000-0000-4000-8000-000000000032";
  const hiddenId = "00000000-0000-4000-8000-000000000033";
  const conversationId = "00000000-0000-4000-8000-000000000034";
  const messageId = "00000000-0000-4000-8000-000000000035";
  const tokens = new Map<string, string>();
  const tokenFor = (userId: string) => {
    const token = randomBytes(32).toString("base64url");
    tokens.set(createHash("sha256").update(token).digest("hex"), userId);
    return token;
  };
  const senderToken = tokenFor(senderId);
  const recipientToken = tokenFor(readerId);
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        const userId = tokens.get((values[0] as Buffer).toString("hex"));
        return { rows: userId ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.includes("SELECT sender_id") && sql.includes("FROM app_messages")) {
        return { rows: [{ sender_id: senderId }] };
      }
      if (sql.includes("LEFT JOIN app_message_receipts")) {
        assert.match(sql, /CASE WHEN recipient\.read_receipts_enabled THEN receipt\.read_at END/);
        return {
          rows: [
            {
              userId: readerId,
              name: "Reader",
              avatar: "/reader.png",
              status: "read",
              deliveredAt: "2025-01-01T12:00:00.000Z",
              readAt: "2025-01-01T12:01:00.000Z",
            },
            {
              userId: hiddenId,
              name: "Private reader",
              avatar: "",
              status: "unavailable",
              deliveredAt: null,
              readAt: null,
            },
          ],
        };
      }
      throw new Error(`Unexpected read-receipt query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/read-receipts`;
    const response = await fetch(endpoint, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${senderToken}` },
    });

    assert.equal(response.status, 200);
    const result = await response.json() as {
      receipts: Array<{ userId: string; status: string; deliveredAt?: string | null; readAt?: string | null }>;
    };
    assert.equal(result.receipts[0]?.status, "read");
    assert.equal(result.receipts[0]?.readAt, "2025-01-01T12:01:00.000Z");
    assert.equal(result.receipts[1]?.status, "unavailable");
    assert.equal(result.receipts[1]?.deliveredAt, null);
    assert.equal(result.receipts[1]?.readAt, null);

    const forbidden = await fetch(endpoint, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${recipientToken}` },
    });
    assert.equal(forbidden.status, 403);
  });
});

test("authenticated message reactions persist and notify conversation members", async () => {
  const userId = "00000000-0000-4000-8000-000000000041";
  const conversationId = "00000000-0000-4000-8000-000000000042";
  const messageId = "00000000-0000-4000-8000-000000000043";
  const sessionToken = randomBytes(32).toString("base64url");
  const sessionTokenHash = createHash("sha256").update(sessionToken).digest("hex");
  let savedValues: unknown[] | undefined;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: (values[0] as Buffer).toString("hex") === sessionTokenHash ? [{ user_id: userId }] : [] };
      }
      if (sql.includes("UPDATE app_messages AS m")) {
        assert.match(sql, /app_conversation_members/);
        assert.match(sql, /app_user_blocks/);
        savedValues = values;
        return { rows: [{ reactions: { "❤️": [userId] } }], rowCount: 1 };
      }
      throw new Error(`Unexpected message-reaction query: ${sql}`);
    },
  } as unknown as Pool;
  let notification: unknown;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/reactions`,
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
        body: JSON.stringify({ emoji: "❤️", isReacting: true }),
      },
    );

    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { reactions: { "❤️": [userId] } });
  }, {
    notifyMessageReaction: async (payload) => {
      notification = payload;
    },
  });

  assert.deepEqual(savedValues?.slice(0, 5), [messageId, conversationId, userId, "❤️", true]);
  assert.deepEqual(notification, {
    messageId,
    conversationId,
    userId,
    emoji: "❤️",
    isReacting: true,
  });
});

test("link previews require a session and return fetched metadata", async () => {
  let fetchedUrl: string | null = null;
  let fetchCount = 0;
  const database = {
    query: async () => ({ rows: [{ user_id: "00000000-0000-4000-8000-000000000001" }] }),
  } as unknown as Pool;
  const linkPreviewFetcher: LinkPreviewFetcher = async (url) => {
    fetchedUrl = url;
    fetchCount += 1;
    return {
      url,
      hostname: "example.com",
      title: "Example",
      description: "An example website.",
    };
  };

  await withServer(database, async (baseUrl) => {
    const url = "https://example.com/article";
    const unauthorized = await fetch(`${baseUrl}/api/link-previews?url=${encodeURIComponent(url)}`);
    assert.equal(unauthorized.status, 401);

    const authorized = await fetch(`${baseUrl}/api/link-previews?url=${encodeURIComponent(url)}`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${"a".repeat(43)}` },
    });
    assert.equal(authorized.status, 200);
    assert.deepEqual(await authorized.json(), {
      preview: {
        url,
        hostname: "example.com",
        title: "Example",
        description: "An example website.",
      },
    });
    assert.equal(fetchedUrl, url);
    assert.equal(authorized.headers.get("cache-control"), "private, no-store");

    const invalid = await fetch(`${baseUrl}/api/link-previews?url=${encodeURIComponent("file://example.com/secret")}`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${"a".repeat(43)}` },
    });
    assert.equal(invalid.status, 400);
    assert.equal(fetchCount, 1);
  }, { linkPreviewFetcher });
});

test("reopening the same direct chat reuses one conversation", async () => {
  await withServer(undefined, async (baseUrl) => {
    const peerUserId = "00000000-0000-4000-8000-000000000010";
    const payload = {
      name: "Arushi",
      type: "direct",
      peerUserId,
    };
    const first = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    const second = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(payload),
    });
    assert.equal(first.status, 201);
    assert.equal(second.status, 201);
    const firstBody = await first.json() as { conversation: { id: string } };
    const secondBody = await second.json() as { conversation: { id: string } };
    assert.equal(firstBody.conversation.id, secondBody.conversation.id);

    const list = await fetch(`${baseUrl}/api/conversations`);
    const listBody = await list.json() as { conversations: Array<{ peerUserId?: string }> };
    assert.equal(listBody.conversations.filter((conversation) => conversation.peerUserId === peerUserId).length, 1);
  });
});

test("conversation lock and preferences are persisted in the member record", async () => {
  const sessionToken = "b".repeat(43);
  const userId = "00000000-0000-4000-8000-000000000031";
  const peerId = "00000000-0000-4000-8000-000000000032";
  const conversationId = "00000000-0000-4000-8000-000000000033";
  const saved = {
    isLocked: false,
    isMuted: false,
    mutedUntil: null as string | null,
    accentColorId: null as string | null,
    nickname: null as string | null,
  };
  let pinVerified = false;
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("app_pin_verified_until")) {
        return { rows: pinVerified ? [{ "?column?": 1 }] : [] };
      }
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{ is_locked: saved.isLocked }] };
      }
      if (sql.includes("FROM app_users")) {
        return { rows: [{ has_pin: true }] };
      }
      if (sql.includes("UPDATE app_conversation_members") && sql.includes("SET is_locked")) {
        saved.isLocked = values[2] as boolean;
        return { rows: [{ is_locked: saved.isLocked }] };
      }
      if (sql.includes("UPDATE app_conversation_members") && sql.includes("accent_color_id")) {
        if (sql.includes("is_muted =")) saved.isMuted = values[0] as boolean;
        if (sql.includes("muted_until =")) saved.mutedUntil = values[1] as string | null;
        const accentParameter = sql.match(/accent_color_id = \$(\d+)/)?.[1];
        if (accentParameter) saved.accentColorId = values[Number(accentParameter) - 1] as string | null;
        const nicknameParameter = sql.match(/nickname = \$(\d+)/)?.[1];
        if (nicknameParameter) saved.nickname = values[Number(nicknameParameter) - 1] as string | null;
        return {
          rows: [{
            is_muted: saved.isMuted,
            muted_until: saved.mutedUntil,
            accent_color_id: saved.accentColorId,
            nickname: saved.nickname,
          }],
        };
      }
      if (sql.includes("SELECT c.id, c.type, c.name")) {
        return {
          rows: [{
            id: conversationId,
            type: "direct",
            name: "Peer",
            description: "",
            avatar: "",
            current_user_role: "owner",
            is_locked: saved.isLocked,
            is_muted: saved.isMuted,
            muted_until: saved.mutedUntil,
            accent_color_id: saved.accentColorId,
            nickname: saved.nickname,
            members: null,
            peer_user_id: peerId,
            peer_username: "peer",
            peer_name: "Peer",
            peer_avatar: "/avatars/boy.png",
            peer_phone: null,
            peer_last_seen_at: null,
            last_message_id: "00000000-0000-4000-8000-000000000034",
            last_message_sender_id: peerId,
            last_message_sender_name: "Peer",
            last_message_sender_avatar: "/avatars/boy.png",
            last_message_text: "private preview",
            last_message_status: "sent",
            last_message_created_at: new Date().toISOString(),
            last_message_expires_at: null,
            unread_count: 3,
            disappearing_timer_hours: 0,
            group_permissions: null,
            updated_at: new Date().toISOString(),
          }],
        };
      }
      throw new Error(`Unexpected conversation preference query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const headers = {
      "Content-Type": "application/json",
      Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    };
    const lockResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/lock`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ isLocked: true }),
    });
    assert.equal(lockResponse.status, 200);

    const preferenceRequest = () => fetch(`${baseUrl}/api/conversations/${conversationId}/preferences`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ isMuted: true, mutedUntil: null, accentColorId: "green", nickname: "Don" }),
    });
    const lockedPreferencesResponse = await preferenceRequest();
    assert.equal(lockedPreferencesResponse.status, 423);
    pinVerified = true;
    const preferencesResponse = await preferenceRequest();
    assert.equal(preferencesResponse.status, 200);

    const listResponse = await fetch(`${baseUrl}/api/conversations`, { headers });
    assert.equal(listResponse.status, 200);
    const list = await listResponse.json() as { conversations: Array<Record<string, unknown>> };
    const conversation = list.conversations[0]!;
    assert.equal(conversation["isLocked"], true);
    assert.equal(conversation["isMuted"], true);
    assert.equal(conversation["accentColorId"], "green");
    assert.equal(conversation["nickname"], "Don");
    assert.equal(conversation["unreadCount"], 0);
    assert.equal("lastMessage" in conversation, false);
  });
});

test("readiness reports missing database as not ready", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(response.status, 503);
    assert.deepEqual(await response.json(), {
      status: "not_ready",
      dependencies: { database: "not_configured" },
    });
  });
});

test("cookie-authenticated mutations reject an untrusted browser origin", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/__origin-check`, {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${randomBytes(32).toString("base64url")}`,
        origin: "https://attacker.example",
        "content-type": "application/json",
      },
      body: "{}",
    });

    assert.equal(response.status, 403);
    assert.equal((await response.json() as { error: { code: string } }).error.code, "UNTRUSTED_ORIGIN");
  }, { corsOrigin: "*" });
});

test("production cookie-authenticated mutations require an Origin header", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/__origin-check`, {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${randomBytes(32).toString("base64url")}`,
        "content-type": "application/json",
      },
      body: "{}",
    });

    assert.equal(response.status, 403);
    assert.equal((await response.json() as { error: { code: string } }).error.code, "UNTRUSTED_ORIGIN");
  }, { secureCookies: true });
});

test("cookie-authenticated mutations accept same-origin and Capacitor origins", async () => {
  await withServer(undefined, async (baseUrl) => {
    for (const origin of [baseUrl, "https://web.example", "capacitor://localhost", "https://localhost"]) {
      const response = await fetch(`${baseUrl}/api/__origin-check`, {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${randomBytes(32).toString("base64url")}`,
          origin,
          "content-type": "application/json",
        },
        body: "{}",
      });

      assert.equal(response.status, 404, `origin ${origin} should reach API route resolution`);
    }
  }, { corsOrigin: "https://web.example" });
});

test("account routes report unavailable without database configuration", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        email: "person@example.com",
        username: "person",
        displayName: "Person",
        password: "a-long-enough-password1!",
      }),
    });
    assert.equal(response.status, 503);
    const body = await response.json() as { error: { code: string } };
    assert.equal(body.error.code, "SERVICE_UNAVAILABLE");
  });
});

test("browser push API reports missing VAPID setup and rejects unauthenticated subscriptions", async () => {
  const database = {
    query: async () => ({ rows: [], rowCount: 0 }),
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const keyResponse = await fetch(`${baseUrl}/api/push/public-key`);
    assert.equal(keyResponse.status, 503);
    assert.equal(
      (await keyResponse.json() as { error: { code: string } }).error.code,
      "PUSH_UNAVAILABLE",
    );

    const subscriptionResponse = await fetch(`${baseUrl}/api/push/subscriptions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        endpoint: "https://fcm.googleapis.com/push/send/example",
        keys: { p256dh: "a-valid-enough-public-key-value", auth: "a-valid-auth-value" },
      }),
    });
    assert.equal(subscriptionResponse.status, 401);
    assert.equal(
      (await subscriptionResponse.json() as { error: { code: string } }).error.code,
      "UNAUTHENTICATED",
    );
  });
});

test("browser push subscriptions reject endpoints outside supported push services", async () => {
  const userId = "00000000-0000-4000-8000-000000000201";
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: userId }], rowCount: 1 };
      }
      throw new Error(`Unexpected push-subscription database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/push/subscriptions`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${randomBytes(32).toString("base64url")}`,
      },
      body: JSON.stringify({
        endpoint: "https://attacker.example/push",
        keys: { p256dh: "a-valid-enough-public-key-value", auth: "a-valid-auth-value" },
      }),
    });
    assert.equal(response.status, 400);
    assert.equal(
      (await response.json() as { error: { code: string } }).error.code,
      "INVALID_PUSH_SUBSCRIPTION",
    );
  }, {
    pushDelivery: { isConfigured: true, publicKey: "test-public-key" },
  });
});

test("database-backed conversations and messages require an authenticated session", async () => {
  const database = {
    query: async () => {
      throw new Error("Session lookup should be skipped when no cookie is present.");
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const conversations = await fetch(`${baseUrl}/api/conversations`);
    assert.equal(conversations.status, 401);
    assert.equal((await conversations.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const messages = await fetch(`${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/messages`);
    assert.equal(messages.status, 401);
    assert.equal((await messages.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const conversationLock = await fetch(
      `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/lock`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isLocked: true }),
      },
    );
    assert.equal(conversationLock.status, 401);
    assert.equal((await conversationLock.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const update = await fetch(
      `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/messages/00000000-0000-4000-8000-000000000002`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ metadata: { isStarred: true } }),
      },
    );
    assert.equal(update.status, 401);
    assert.equal((await update.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const pollVote = await fetch(
      `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/messages/00000000-0000-4000-8000-000000000002/poll-votes`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ optionId: "option-a", userId: "forged-user-id" }),
      },
    );
    assert.equal(pollVote.status, 401);
    assert.equal((await pollVote.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const scheduledMessage = await fetch(
      `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/scheduled-messages`,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          id: "00000000-0000-4000-8000-000000000004",
          text: "Scheduled without auth",
          scheduledFor: new Date(Date.now() + 60_000).toISOString(),
        }),
      },
    );
    assert.equal(scheduledMessage.status, 401);
    assert.equal((await scheduledMessage.json() as { error: { code: string } }).error.code, "UNAUTHENTICATED");

    const timer = await fetch(
      `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/disappearing-timer`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ hours: 24 }),
      },
    );
    assert.equal(timer.status, 401);
  });
});

test("connection requests are created with one atomic database operation", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000221";
  const targetId = "00000000-0000-4000-8000-000000000222";
  const requestId = "00000000-0000-4000-8000-000000000223";
  let notifiedRecipient: string | undefined;
  let notificationPayload: unknown;
  const statements: string[] = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push(sql);
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }], rowCount: 1 };
      }
      assert.match(sql, /WITH target AS MATERIALIZED/);
      assert.deepEqual(values, [userId, targetId]);
      return {
        rows: [{
          target_exists: true,
          is_blocked: false,
          connected: false,
          request_id: requestId,
          sender_display_name: "Request Sender",
          sender_username: "request_sender",
        }],
        rowCount: 1,
      };
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/connections/requests`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ userId: targetId }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(await response.json(), { requestId, status: "pending" });
    assert.equal(statements.length, 2);
  }, {
    notifyConnectionRequest: (recipientId, payload) => {
      notifiedRecipient = recipientId;
      notificationPayload = payload;
    },
  });
  assert.equal(notifiedRecipient, targetId);
  assert.deepEqual(notificationPayload, {
    requestId,
    sender: { id: userId, displayName: "Request Sender", username: "request_sender" },
  });
});

test("users can cancel sent requests and delete their own direct conversation", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000221";
  const requestId = "00000000-0000-4000-8000-000000000222";
  const conversationId = "00000000-0000-4000-8000-000000000223";
  const query = async (sql: string, values: unknown[] = []) => {
    if (sql.includes("SELECT user_id FROM app_sessions")) {
      return { rows: [{ user_id: userId }], rowCount: 1 };
    }
    if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
      return { rows: [], rowCount: 0 };
    }
    if (sql.includes("DELETE FROM app_contact_requests")) {
      assert.deepEqual(values, [requestId, userId]);
      return { rows: [{ id: requestId }], rowCount: 1 };
    }
    if (sql.includes("DELETE FROM app_conversation_members member")) {
      assert.deepEqual(values, [conversationId, userId]);
      assert.match(sql, /conversation\.type <> 'group'/);
      return { rows: [{ conversation_id: conversationId }], rowCount: 1 };
    }
    if (sql.includes("DELETE FROM app_conversations conversation")) {
      assert.deepEqual(values, [conversationId]);
      return { rows: [], rowCount: 0 };
    }
    throw new Error(`Unexpected request/chat deletion query: ${sql}`);
  };
  const database = {
    query,
    connect: async () => ({ query, release: () => undefined }),
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const cookie = `${SESSION_COOKIE_NAME}=${sessionToken}`;
    const cancelResponse = await fetch(`${baseUrl}/api/connections/requests/${requestId}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    assert.equal(cancelResponse.status, 200);
    assert.deepEqual(await cancelResponse.json(), { cancelled: true });

    const deleteResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "DELETE",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({}),
    });
    assert.equal(deleteResponse.status, 200);
    assert.deepEqual(await deleteResponse.json(), { deleted: true });
  });
});

test("conversation disappearing timer validates and persists member settings", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000011";
  const conversationId = "00000000-0000-4000-8000-000000000012";
  const statements: string[] = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      statements.push(sql);
      if (sql.includes("SELECT user_id FROM app_sessions")) return { rows: [{ user_id: userId }] };
      if (sql.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.includes("UPDATE app_conversations") && sql.includes("disappearing_timer_hours")) {
        assert.deepEqual(values, [conversationId, userId, 168]);
        return { rows: [{ disappearing_timer_hours: 168 }], rowCount: 1 };
      }
      throw new Error(`Unexpected disappearing-timer query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/conversations/${conversationId}/disappearing-timer`;
    const invalid = await fetch(endpoint, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ hours: 721 }),
    });
    assert.equal(invalid.status, 400);

    const response = await fetch(endpoint, {
      method: "PATCH",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ hours: 168 }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { disappearingTimerHours: 168 });
    assert.ok(statements.some((sql) => sql.includes("UPDATE app_conversations")));
  });
});

test("shared contacts are validated and included in message history", async () => {
  const peerUserId = "00000000-0000-4000-8000-000000000021";

  await withServer(undefined, async (baseUrl) => {
    const conversationResponse = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ name: "Contact share", type: "direct", peerUserId }),
    });
    assert.equal(conversationResponse.status, 201);
    const { conversation } = await conversationResponse.json() as { conversation: { id: string } };

    const invalid = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "",
        sharedContact: { name: "Invalid contact", phone: "javascript:alert(1)" },
      }),
    });
    assert.equal(invalid.status, 400);

    const invalidMetadata = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "",
        metadata: { sharedContact: { name: "Invalid contact", phone: "javascript:alert(1)" } },
      }),
    });
    assert.equal(invalidMetadata.status, 400);

    const contact = { name: "Riya Sharma", phone: "+1 (555) 010-2040", email: "riya@example.com" };
    const sent = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "", sharedContact: contact }),
    });
    assert.equal(sent.status, 201);
    assert.deepEqual(
      (await sent.json() as { message: { sharedContact: typeof contact } }).message.sharedContact,
      contact,
    );

    const historyResponse = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`);
    const history = (await historyResponse.json() as {
      messages: Array<{ sharedContact?: typeof contact }>;
    }).messages;
    assert.deepEqual(history[0]?.sharedContact, contact);
  });
});

test("message history uses 30-item cursor pages without duplicate messages", async () => {
  await withServer(undefined, async (baseUrl) => {
    const conversationResponse = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Cursor pagination",
        type: "direct",
        peerUserId: "00000000-0000-4000-8000-000000000022",
      }),
    });
    const { conversation } = await conversationResponse.json() as { conversation: { id: string } };
    const expectedIds = new Set<string>();

    for (let index = 0; index < 32; index += 1) {
      const id = randomUUID();
      expectedIds.add(id);
      const response = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ id, text: `Message ${index}` }),
      });
      assert.equal(response.status, 201);
    }

    const firstResponse = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`);
    const firstPage = await firstResponse.json() as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    assert.equal(firstPage.messages.length, 30);
    assert.equal(firstPage.hasMore, true);
    assert.ok(firstPage.nextCursor);

    const secondResponse = await fetch(
      `${baseUrl}/api/conversations/${conversation.id}/messages?cursor=${encodeURIComponent(firstPage.nextCursor!)}`,
    );
    const secondPage = await secondResponse.json() as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    assert.equal(secondPage.messages.length, 2);
    assert.equal(secondPage.hasMore, false);
    assert.equal(secondPage.nextCursor, null);
    assert.equal(
      new Set([...firstPage.messages, ...secondPage.messages].map((message) => message.id)).size,
      expectedIds.size,
    );
  });
});

test("message history supports an additive after-cursor delta query", async () => {
  await withServer(undefined, async (baseUrl) => {
    const conversationResponse = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Delta sync",
        type: "direct",
        peerUserId: "00000000-0000-4000-8000-000000000023",
      }),
    });
    const { conversation } = await conversationResponse.json() as { conversation: { id: string } };
    const first = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: randomUUID(), text: "Existing message" }),
    });
    const firstResult = await first.json() as { message: { id: string; createdAt: string } };
    const cursor = Buffer.from(JSON.stringify({
      id: firstResult.message.id,
      createdAt: firstResult.message.createdAt,
    })).toString("base64url");

    await new Promise((resolve) => setTimeout(resolve, 2));
    const newMessageId = randomUUID();
    const created = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ id: newMessageId, text: "Missed message" }),
    });
    assert.equal(created.status, 201);

    const deltaResponse = await fetch(
      `${baseUrl}/api/conversations/${conversation.id}/messages?after=${encodeURIComponent(cursor)}`,
    );
    const delta = await deltaResponse.json() as {
      messages: Array<{ id: string }>;
      hasMore: boolean;
      nextCursor: string | null;
    };
    assert.deepEqual(delta.messages.map((message) => message.id), [newMessageId]);
    assert.equal(delta.hasMore, false);
    assert.equal(delta.nextCursor, null);

    const ambiguous = await fetch(
      `${baseUrl}/api/conversations/${conversation.id}/messages?cursor=${encodeURIComponent(cursor)}&after=${encodeURIComponent(cursor)}`,
    );
    assert.equal(ambiguous.status, 400);
  });
});

test("forwarded-message metadata is preserved and validated", async () => {
  await withServer(undefined, async (baseUrl) => {
    const conversationResponse = await fetch(`${baseUrl}/api/conversations`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        name: "Forward destination",
        type: "direct",
        peerUserId: "00000000-0000-4000-8000-000000000022",
      }),
    });
    const { conversation } = await conversationResponse.json() as { conversation: { id: string } };

    const forwarded = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        text: "Forwarded content",
        metadata: { isForwarded: true, forwardingCaption: "Thought you might like this." },
      }),
    });
    assert.equal(forwarded.status, 201);
    const { message } = await forwarded.json() as {
      message: { isForwarded?: boolean; forwardingCaption?: string };
    };
    assert.equal(message.isForwarded, true);
    assert.equal(message.forwardingCaption, "Thought you might like this.");

    for (const metadata of [
      { isForwarded: "yes" },
      { forwardingCaption: "Caption without forwarded state" },
      { isForwarded: true, forwardingCaption: "x".repeat(1001) },
    ]) {
      const invalid = await fetch(`${baseUrl}/api/conversations/${conversation.id}/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "Invalid forward", metadata }),
      });
      assert.equal(invalid.status, 400);
    }
  });
});

test("core-contact auto-read sends a live read receipt", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000001";
  const botId = "00000000-0000-4000-8000-000000000002";
  const conversationId = "00000000-0000-4000-8000-000000000003";
  const messageId = "00000000-0000-4000-8000-000000000004";
  let resolveReceipt!: (receipt: { conversationId: string; readerId: string; messageIds: string[] }) => void;
  const receiptReceived = new Promise<{ conversationId: string; readerId: string; messageIds: string[] }>((resolve) => {
    resolveReceipt = resolve;
  });
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        assert.equal(
          (values[0] as Buffer).toString("hex"),
          createHash("sha256").update(sessionToken).digest("hex"),
        );
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{ "?column?": 1 }], rowCount: 1 };
      }
      if (sql.includes("SELECT conversation.type, member.role, conversation.group_permissions")) {
        return { rows: [{ type: "direct", role: "owner", group_permissions: {} }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO app_messages") && sql.includes("RETURNING id, conversation_id")) {
        assert.match(sql, /make_interval\(hours => disappearing_timer_hours\)/);
        return {
          rows: [{
            id: messageId,
            conversation_id: conversationId,
            sender_id: userId,
            text: "Hello",
            attachments: null,
            voice_note: null,
            status: "sent",
            metadata: {},
            created_at: new Date(),
            expires_at: new Date(Date.now() + 60 * 60 * 1000),
          }],
        };
      }
      if (sql.includes("INSERT INTO app_message_receipts")) return { rows: [], rowCount: 1 };
      if (sql.includes("SELECT display_name, avatar FROM app_users")) {
        return { rows: [{ display_name: "Sender", avatar: null }] };
      }
      if (sql.includes("SELECT m.user_id, u.display_name, u.username, u.email")) {
        return {
          rows: [{
            user_id: botId,
            display_name: "Sphere AI",
            username: "sphere-ai",
            email: "ai@connectsphere.io",
            is_locked: false,
            is_muted: false,
          }],
        };
      }
      if (sql.includes("UPDATE app_message_receipts")) return { rows: [{ id: messageId }] };
      if (sql.includes("UPDATE app_messages message")) return { rows: [{ id: messageId }] };
      if (sql.includes("SET status = CASE WHEN status = 'read' THEN 'read' ELSE 'delivered' END")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("UPDATE app_messages SET status = 'read'")) {
        return { rows: [{ id: messageId }] };
      }
      if (sql.includes("UPDATE app_conversations")) return { rows: [] };
      if (sql.includes("INSERT INTO app_messages (conversation_id, sender_id, text, status)")) {
        return { rows: [] };
      }
      throw new Error(`Unexpected conversations test database query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ id: messageId, text: "Hello" }),
    });
    assert.equal(response.status, 201);
    const savedMessage = (await response.json() as { message: Record<string, unknown> }).message;
    assert.equal(typeof savedMessage.expiresAt, "string");

    let receiptTimeout: ReturnType<typeof setTimeout> | undefined;
    const receipt = await Promise.race([
      receiptReceived,
      new Promise<never>((_, reject) => {
        receiptTimeout = setTimeout(() => reject(new Error("Timed out waiting for read receipt")), 2000);
      }),
    ]).finally(() => {
      if (receiptTimeout) clearTimeout(receiptTimeout);
    });
    assert.deepEqual(receipt, {
      conversationId,
      readerId: botId,
      messageIds: [messageId],
    });
  }, {
    notifyReadReceipt: async (readConversationId, readerId, messageIds) => {
      resolveReceipt({ conversationId: readConversationId, readerId, messageIds });
    },
  });
});

test("message metadata updates do not require message ownership when the text is unchanged", async () => {
  const currentUserId = "00000000-0000-4000-8000-000000000003";
  const messageOwnerId = "00000000-0000-4000-8000-000000000004";
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      if (query.includes("FROM app_conversation_members")) {
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, text, attachments FROM app_messages")) {
        return { rows: [{ sender_id: messageOwnerId, text: "Original message", attachments: null }], rowCount: 1 };
      }
      if (query.includes("SET text = COALESCE")) {
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const cookie = `${SESSION_COOKIE_NAME}=${"A".repeat(43)}`;
    const endpoint = `${baseUrl}/api/conversations/00000000-0000-4000-8000-000000000001/messages/00000000-0000-4000-8000-000000000002`;
    const metadataUpdate = await fetch(endpoint, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "Original message", metadata: { isStarred: true } }),
    });
    assert.equal(metadataUpdate.status, 200);

    const textUpdate = await fetch(endpoint, {
      method: "PATCH",
      headers: { "content-type": "application/json", cookie },
      body: JSON.stringify({ text: "Edited by another member" }),
    });
    assert.equal(textUpdate.status, 403);
    assert.equal((await textUpdate.json() as { error: { code: string } }).error.code, "MESSAGE_UPDATE_FORBIDDEN");
  });
});

test("message editing marks sent text as edited and rejects empty edits", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const currentUserId = "00000000-0000-4000-8000-000000000003";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  let updateValues: unknown[] | undefined;
  let updateQuery = "";
  const database = {
    query: async (query: string, values: unknown[] = []) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      if (query.includes("FROM app_conversation_members")) {
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, text, attachments FROM app_messages")) {
        return {
          rows: [{ sender_id: currentUserId, text: "Original text", attachments: null }],
          rowCount: 1,
        };
      }
      if (query.includes("SET text = COALESCE")) {
        updateQuery = query;
        updateValues = values;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected message-edit database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}`;
    const headers = {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    };
    const edited = await fetch(endpoint, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ text: "Updated text" }),
    });
    assert.equal(edited.status, 200);
    assert.deepEqual(await edited.json(), { updated: true });
    assert.deepEqual(JSON.parse(String(updateValues?.[1])), { isEdited: true });
    assert.equal(updateValues?.[8], true);
    assert.match(updateQuery, /COALESCE\(metadata->>'isDeleted', 'false'\) <> 'true'/);

    const emptyEdit = await fetch(endpoint, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ text: "   " }),
    });
    assert.equal(emptyEdit.status, 400);
    assert.equal((await emptyEdit.json() as { error: { code: string } }).error.code, "EMPTY_MESSAGE");
  });
});

test("group owners can assign moderators and inspect group audit history", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const ownerId = "00000000-0000-4000-8000-000000000003";
  const memberId = "00000000-0000-4000-8000-000000000004";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  let actorRole = "owner";
  let assignedRole: string | undefined;
  let auditEventCount = 0;
  let auditDetails: Record<string, unknown> | undefined;
  const client = {
    query: async (query: string, values: unknown[] = []) => {
      if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("SELECT member.role, conversation.type")) {
        return { rows: [{ role: actorRole, type: "group" }], rowCount: 1 };
      }
      if (query.includes("SELECT role FROM app_conversation_members")) {
        return { rows: [{ role: "member" }], rowCount: 1 };
      }
      if (query.includes("UPDATE app_conversation_members member")) {
        assignedRole = String(values[0]);
        return { rows: [{ user_id: memberId }], rowCount: 1 };
      }
      if (query.includes("INSERT INTO app_group_audit_log")) {
        auditEventCount += 1;
        auditDetails = JSON.parse(String(values[3])) as Record<string, unknown>;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected group-role database query: ${query}`);
    },
    release: () => {},
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: ownerId }], rowCount: 1 };
      }
      if (query.includes("SELECT member.role, conversation.type")) {
        return { rows: [{ role: actorRole, type: "group" }], rowCount: 1 };
      }
      if (query.includes("SELECT audit.id")) {
        return {
          rows: [{
            id: "00000000-0000-4000-8000-000000000005",
            action: "member_role_changed",
            details: { previousRole: "member", newRole: "moderator" },
            actor_name: "Owner",
            target_name: "Moderator",
            created_at: "2026-01-01T00:00:00.000Z",
          }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected group-audit database query: ${query}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const headers = {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    };
    const roleResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/members/${memberId}`,
      { method: "PATCH", headers, body: JSON.stringify({ role: "moderator" }) },
    );
    assert.equal(roleResponse.status, 200);
    assert.equal(assignedRole, "moderator");
    assert.equal(auditEventCount, 1);
    assert.deepEqual(auditDetails, { previousRole: "member", newRole: "moderator" });

    const auditResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/audit`, { headers });
    assert.equal(auditResponse.status, 200);
    assert.equal((await auditResponse.json() as { events: Array<{ action: string }> }).events[0]?.action, "member_role_changed");

    actorRole = "admin";
    const adminPromotionResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/members/${memberId}`,
      { method: "PATCH", headers, body: JSON.stringify({ role: "admin" }) },
    );
    assert.equal(adminPromotionResponse.status, 403);
    assert.equal(auditEventCount, 1);

    actorRole = "member";
    const forbiddenRoleResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/members/${memberId}`,
      { method: "PATCH", headers, body: JSON.stringify({ role: "admin" }) },
    );
    assert.equal(forbiddenRoleResponse.status, 403);
    assert.equal(auditEventCount, 1);
    const forbiddenAuditResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/audit`, { headers });
    assert.equal(forbiddenAuditResponse.status, 403);
  });
});

test("group moderators can remove another member's message and the action is audited", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const moderatorId = "00000000-0000-4000-8000-000000000003";
  const senderId = "00000000-0000-4000-8000-000000000004";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  let actorRole = "moderator";
  let auditEventCount = 0;
  let deletedMessage = false;
  const deletionNotices: Array<{ moderated?: boolean }> = [];
  const client = {
    query: async (query: string, values: unknown[] = []) => {
      if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("SELECT member.role, conversation.type")) {
        return { rows: [{ role: actorRole, type: "group" }], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, attachments, metadata") && query.includes("FOR UPDATE")) {
        return { rows: [{ sender_id: senderId, attachments: [], metadata: {} }], rowCount: 1 };
      }
      if (query.includes("UPDATE app_messages") && query.includes("moderatedByUserId")) {
        deletedMessage = true;
        assert.equal(values[0], messageId);
        assert.equal(values[1], conversationId);
        assert.equal(values[2], moderatorId);
        return { rows: [], rowCount: 1 };
      }
      if (query.includes("INSERT INTO app_group_audit_log")) {
        auditEventCount += 1;
        assert.equal(values[2], senderId);
        assert.equal(values[3], messageId);
        assert.deepEqual(JSON.parse(String(values[4])), { moderatorRole: "moderator" });
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected moderation database query: ${query}`);
    },
    release: () => {},
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: moderatorId }], rowCount: 1 };
      }
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, text, attachments FROM app_messages")) {
        return {
          rows: [{ sender_id: senderId, text: "Inappropriate message", attachments: [] }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected moderation pool query: ${query}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const endpoint = `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}`;
    const headers = {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    };
    const response = await fetch(endpoint, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        text: "🚫 This message was removed by a group moderator",
        metadata: { isDeleted: true },
        attachments: null,
        voiceNote: null,
      }),
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { updated: true, moderated: true });
    assert.equal(deletedMessage, true);
    assert.equal(auditEventCount, 1);
    assert.equal(deletionNotices[0]?.moderated, true);

    actorRole = "member";
    const forbiddenResponse = await fetch(endpoint, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        text: "🚫 This message was removed by a group moderator",
        metadata: { isDeleted: true },
        attachments: null,
        voiceNote: null,
      }),
    });
    assert.equal(forbiddenResponse.status, 403);
    assert.equal(deletedMessage, true);
    assert.equal(auditEventCount, 1);
  }, {
    notifyMessageDeleted: async (payload) => {
      deletionNotices.push(payload);
    },
  });
});

test("group invite links are admin-created, previewable, and joinable by the link holder", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const adminId = "00000000-0000-4000-8000-000000000003";
  const joiningUserId = "00000000-0000-4000-8000-000000000004";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const groupPermissions = {
    sendMessages: "everyone",
    sendMedia: "everyone",
    addMembers: "admins",
    editGroupInfo: "admins",
    pinMessages: "everyone",
    createPolls: "everyone",
  };
  let currentUserId = adminId;
  let actorRole = "owner";
  let storedTokenHash = "";
  let addedUserId: string | undefined;
  const client = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql === "BEGIN" || sql === "COMMIT" || sql === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (sql.includes("SELECT conversation.type, member.role")) {
        assert.deepEqual(values, [conversationId, adminId]);
        return { rows: [{ type: "group", role: actorRole }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO app_group_invites")) {
        assert.equal(values[0], conversationId);
        storedTokenHash = String(values[1]);
        assert.equal(values[2], adminId);
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT invite.conversation_id")) {
        assert.equal(values[0], storedTokenHash);
        return { rows: [{ conversation_id: conversationId }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO app_conversation_members")) {
        assert.deepEqual(values, [conversationId, joiningUserId]);
        addedUserId = joiningUserId;
        return { rows: [{ user_id: joiningUserId }], rowCount: 1 };
      }
      if (sql.includes("UPDATE app_conversations SET updated_at")) {
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT conversation.id, conversation.name")) {
        return {
          rows: [{
            id: conversationId,
            name: "Team",
            description: "Shared project group",
            avatar: "/team.png",
            group_permissions: groupPermissions,
            members: [
              { id: adminId, name: "Owner", avatar: "", role: "owner" },
              { id: joiningUserId, name: "New member", avatar: "", role: "member" },
            ],
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("SELECT role FROM app_conversation_members")) {
        return { rows: [{ role: "member" }], rowCount: 1 };
      }
      throw new Error(`Unexpected group-invite query: ${sql}`);
    },
    release: () => {},
  };
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      if (sql.includes("AS member_count")) {
        assert.equal(values[0], storedTokenHash);
        return {
          rows: [{
            name: "Team",
            description: "Shared project group",
            avatar: "/team.png",
            member_count: 2,
            expires_at: new Date(Date.now() + 60_000),
          }],
          rowCount: 1,
        };
      }
      throw new Error(`Unexpected group-invite pool query: ${sql}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const headers = { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` };
    const createResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/invites`, {
      method: "POST",
      headers,
    });
    assert.equal(createResponse.status, 201);
    const created = await createResponse.json() as { token: string; expiresAt: string };
    assert.match(created.token, /^[A-Za-z0-9_-]{43}$/);
    assert.ok(Date.parse(created.expiresAt) > Date.now());
    assert.equal(storedTokenHash, createHash("sha256").update(created.token).digest("hex"));

    const previewResponse = await fetch(
      `${baseUrl}/api/conversations/invites/${encodeURIComponent(created.token)}`,
    );
    assert.equal(previewResponse.status, 200);
    const preview = await previewResponse.json() as {
      invite: {
        name: string;
        description: string;
        avatar: string;
        memberCount: number;
        expiresAt: string;
      };
    };
    assert.equal(preview.invite.name, "Team");
    assert.equal(preview.invite.description, "Shared project group");
    assert.equal(preview.invite.avatar, "/team.png");
    assert.equal(preview.invite.memberCount, 2);
    assert.ok(Date.parse(preview.invite.expiresAt) > Date.now());

    actorRole = "member";
    const deniedCreateResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/invites`, {
      method: "POST",
      headers,
    });
    assert.equal(deniedCreateResponse.status, 403);

    currentUserId = joiningUserId;
    const acceptResponse = await fetch(
      `${baseUrl}/api/conversations/invites/${encodeURIComponent(created.token)}/accept`,
      { method: "POST", headers },
    );
    assert.equal(acceptResponse.status, 200);
    const accepted = await acceptResponse.json() as {
      alreadyMember: boolean;
      conversation: { id: string; name: string; currentUserRole: string; members: Array<{ id: string }> };
    };
    assert.equal(accepted.alreadyMember, false);
    assert.equal(accepted.conversation.id, conversationId);
    assert.equal(accepted.conversation.name, "Team");
    assert.equal(accepted.conversation.currentUserRole, "member");
    assert.ok(accepted.conversation.members.some((member) => member.id === addedUserId));
  });
});

test("group permissions persist and restrict messaging, media, polls, pins, and member adds", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000003";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  let actorRole = "owner";
  let savedGroupAvatar = "";
  let permissions = {
    sendMessages: "everyone",
    sendMedia: "everyone",
    addMembers: "admins",
    editGroupInfo: "admins",
    pinMessages: "everyone",
    createPolls: "everyone",
  };
  const client = {
    query: async (query: string) => {
      if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("SELECT role FROM app_conversation_members")) {
        return { rows: [{ role: actorRole }], rowCount: 1 };
      }
      if (query.includes("SELECT id, type, group_permissions FROM app_conversations")) {
        return { rows: [{ id: conversationId, type: "group", group_permissions: permissions }], rowCount: 1 };
      }
      throw new Error(`Unexpected permission transaction query: ${query}`);
    },
    release: () => {},
  };
  const database = {
    query: async (query: string, values: unknown[] = []) => {
      if (query.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }], rowCount: 1 };
      }
      if (query.includes("SELECT conversation.type, member.role, conversation.group_permissions")) {
        return { rows: [{ type: "group", role: actorRole, group_permissions: permissions }], rowCount: 1 };
      }
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("UPDATE app_conversations")) {
        assert.equal(values[4], conversationId);
        if (typeof values[2] === "string") savedGroupAvatar = values[2];
        if (values[3]) permissions = JSON.parse(String(values[3])) as typeof permissions;
        return { rows: [{ id: conversationId }], rowCount: 1 };
      }
      throw new Error(`Unexpected group-permission query: ${query}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const headers = {
      "content-type": "application/json",
      cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
    };
    const settingsResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({
        groupPermissions: {
          sendMessages: "admins",
          sendMedia: "admins",
          addMembers: "admins",
          editGroupInfo: "everyone",
          pinMessages: "admins",
          createPolls: "admins",
        },
      }),
    });
    assert.equal(settingsResponse.status, 200);
    assert.equal(permissions.sendMessages, "admins");

    const avatarPrefix = "data:image/webp;base64,";
    const groupAvatar = `${avatarPrefix}${"A".repeat(24 * 1024 - avatarPrefix.length)}`;
    const avatarResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ avatar: groupAvatar }),
    });
    assert.equal(avatarResponse.status, 200);
    assert.equal(savedGroupAvatar, groupAvatar);

    const invalidSettingsResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ groupPermissions: { ...permissions, unknownAction: "everyone" } }),
    });
    assert.equal(invalidSettingsResponse.status, 400);

    actorRole = "member";
    const messageResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "Not allowed" }),
    });
    assert.equal(messageResponse.status, 403);

    permissions = { ...permissions, sendMessages: "everyone", sendMedia: "admins" };
    const mediaResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "", attachments: [{ name: "file.txt" }] }),
    });
    assert.equal(mediaResponse.status, 403);

    permissions = { ...permissions, sendMessages: "admins", sendMedia: "everyone" };
    const adminOnlyMessageMediaResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "", attachments: [{ name: "file.txt" }] }),
    });
    assert.equal(adminOnlyMessageMediaResponse.status, 403);

    const contactResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "",
        sharedContact: { name: "Restricted contact", email: "contact@example.com" },
      }),
    });
    assert.equal(contactResponse.status, 403);

    const emptyMessageResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({ text: "" }),
    });
    assert.equal(emptyMessageResponse.status, 403);

    const uploadResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/attachments/${messageId}`,
      {
        method: "POST",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "x-attachment-type": "file",
          "x-file-name": "restricted.txt",
          "x-file-content-type": "text/plain",
        },
        body: "not uploaded",
      },
    );
    assert.equal(uploadResponse.status, 403);

    const pollResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        text: "📊 Poll: Question",
        metadata: {
          poll: {
            question: "Question",
            options: [
              { id: "yes", text: "Yes", votes: [] },
              { id: "no", text: "No", votes: [] },
            ],
          },
        },
      }),
    });
    assert.equal(pollResponse.status, 403);

    const addMemberResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/members`, {
      method: "POST",
      headers,
      body: JSON.stringify({ memberIds: ["00000000-0000-4000-8000-000000000004"] }),
    });
    assert.equal(addMemberResponse.status, 403);

    const scheduleResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/scheduled-messages`, {
      method: "POST",
      headers,
      body: JSON.stringify({
        id: messageId,
        text: "Schedule is restricted too",
        scheduledFor: new Date(Date.now() + 60_000).toISOString(),
      }),
    });
    assert.equal(scheduleResponse.status, 403);

    const groupInfoResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ name: "Members may edit this" }),
    });
    assert.equal(groupInfoResponse.status, 200);

    const permissionChangeResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ groupPermissions: permissions }),
    });
    assert.equal(permissionChangeResponse.status, 403);

    const pinResponse = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/pin`, {
      method: "PATCH",
      headers,
      body: JSON.stringify({ isPinned: true }),
    });
    assert.equal(pinResponse.status, 403);
  });
});

test("pinning a message replaces the conversation's previous pinned message", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const currentUserId = "00000000-0000-4000-8000-000000000003";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  const statements: string[] = [];
  let releaseCalled = false;
  const client = {
    query: async (query: string, values: unknown[] = []) => {
      statements.push(query);
      if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("FROM app_conversation_members")) {
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("FROM app_conversations")) {
        return { rows: [{ id: conversationId }], rowCount: 1 };
      }
      if (query.includes("FROM app_messages") && query.includes("FOR UPDATE")) {
        return { rows: [{ id: messageId }], rowCount: 1 };
      }
      if (query.includes("id <> $2 AND metadata->>'isPinned' = 'true'")) {
        assert.deepEqual(values, [conversationId, messageId]);
        return { rows: [], rowCount: 1 };
      }
      if (query.includes("SET metadata = jsonb_set") && query.includes("$3::jsonb")) {
        assert.deepEqual(values, [messageId, conversationId, "true"]);
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected pin-message database query: ${query}`);
    },
    release: () => { releaseCalled = true; },
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      throw new Error(`Unexpected pool query: ${query}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/pin`,
      {
        method: "PATCH",
        headers: {
          "content-type": "application/json",
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        },
        body: JSON.stringify({ isPinned: true }),
      },
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { isPinned: true });
  });

  assert.ok(statements.includes("BEGIN"));
  assert.ok(statements.includes("COMMIT"));
  assert.equal(statements.filter((query) => query.includes("id <> $2 AND metadata->>'isPinned' = 'true'")).length, 1);
  assert.equal(releaseCalled, true);
});

test("scheduled messages require authentication, persist for the sender, and can be cancelled", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const currentUserId = "00000000-0000-4000-8000-000000000003";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  const scheduledFor = new Date(Date.now() + 3_600_000).toISOString();
  let stored: Record<string, unknown> | null = null;
  const database = {
    query: async (query: string, values: unknown[] = []) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        assert.deepEqual(values, [conversationId, currentUserId]);
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("SELECT conversation.type, member.role, conversation.group_permissions")) {
        return { rows: [{ type: "direct", role: "owner", group_permissions: {} }], rowCount: 1 };
      }
      if (query.includes("SELECT display_name, avatar FROM app_users")) {
        return { rows: [{ display_name: "Test Sender", avatar: "/sender.svg" }], rowCount: 1 };
      }
      if (query.includes("INSERT INTO app_scheduled_messages")) {
        assert.deepEqual(values.slice(0, 4), [messageId, conversationId, currentUserId, "Send this later"]);
        stored = {
          id: messageId,
          conversation_id: conversationId,
          sender_id: currentUserId,
          sender_name: "Test Sender",
          sender_avatar: "/sender.svg",
          text: "Send this later",
          metadata: JSON.parse(String(values[4])) as Record<string, unknown>,
          scheduled_for: scheduledFor,
          created_at: new Date().toISOString(),
          state: "scheduled",
        };
        return { rows: [stored], rowCount: 1 };
      }
      if (query.includes("FROM app_messages m")) {
        assert.match(query, /m\.expires_at IS NULL OR m\.expires_at > now\(\)/);
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("FROM app_scheduled_messages scheduled") && query.includes("state = 'scheduled'")) {
        return { rows: stored ? [stored] : [], rowCount: stored ? 1 : 0 };
      }
      if (query.includes("UPDATE app_scheduled_messages")) {
        assert.deepEqual(values, [messageId, conversationId, currentUserId]);
        return { rows: [{ id: messageId }], rowCount: 1 };
      }
      throw new Error(`Unexpected scheduled-message database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const basePath = `${baseUrl}/api/conversations/${conversationId}/scheduled-messages`;
    const createResponse = await fetch(basePath, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({
        id: messageId,
        text: "Send this later",
        scheduledFor,
        metadata: {
          senderId: "forged-sender",
          senderName: "Forged sender",
          senderAvatar: "/forged.svg",
          replyTo: { id: "reply-1", senderName: "Teammate", text: "Original text" },
          linkPreviewDisabled: true,
        },
      }),
    });
    assert.equal(createResponse.status, 201);
    const created = (await createResponse.json() as { message: Record<string, unknown> }).message;
    assert.equal(created.status, "scheduled");
    assert.equal(created.senderId, currentUserId);
    assert.equal(created.senderName, "Test Sender");
    assert.equal(created.scheduledFor, scheduledFor);
    assert.deepEqual(created.replyTo, { id: "reply-1", senderName: "Teammate", text: "Original text" });
    assert.equal(created.linkPreviewDisabled, true);

    const historyResponse = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages`,
      { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` } },
    );
    assert.equal(historyResponse.status, 200);
    const history = (await historyResponse.json() as { messages: Array<Record<string, unknown>> }).messages;
    assert.equal(history.length, 1);
    assert.equal(history[0]?.status, "scheduled");
    assert.equal(history[0]?.senderId, currentUserId);
    assert.equal(history[0]?.linkPreviewDisabled, true);

    const cancelResponse = await fetch(`${basePath}/${messageId}`, {
      method: "DELETE",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
    });
    assert.equal(cancelResponse.status, 200);
    assert.deepEqual(await cancelResponse.json(), { cancelled: true });
  });
});

test("poll votes persist atomically and a single-choice vote moves between options", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const currentUserId = "00000000-0000-4000-8000-000000000003";
  const conversationId = "00000000-0000-4000-8000-000000000001";
  const messageId = "00000000-0000-4000-8000-000000000002";
  let storedPoll = {
    question: "Choose one",
    multipleAnswers: false,
    options: [
      { id: "option-a", text: "Option A", votes: [] as string[] },
      { id: "option-b", text: "Option B", votes: [] as string[] },
    ],
  };
  const client = {
    query: async (query: string, values: unknown[] = []) => {
      if (query === "BEGIN" || query === "COMMIT" || query === "ROLLBACK") {
        return { rows: [], rowCount: 0 };
      }
      if (query.includes("AS is_member") && query.includes("AS message_exists")) {
        assert.deepEqual(values, [messageId, conversationId, currentUserId]);
        return {
          rows: [{
            is_member: true,
            message_exists: true,
            metadata: { poll: storedPoll },
          }],
          rowCount: 1,
        };
      }
      if (query.includes("SET metadata = jsonb_set") && query.includes("'{poll}'")) {
        assert.deepEqual(values.slice(0, 2), [messageId, conversationId]);
        storedPoll = JSON.parse(String(values[2])) as typeof storedPoll;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected poll-vote database query: ${query}`);
    },
    release: () => {},
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("FROM app_sessions")) {
        return { rows: [{ user_id: currentUserId }], rowCount: 1 };
      }
      throw new Error(`Unexpected pool query: ${query}`);
    },
    connect: async () => client,
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const vote = async (optionId: string) => {
      const response = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}/poll-votes`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          },
          body: JSON.stringify({ optionId }),
        },
      );
      assert.equal(response.status, 200);
      return (await response.json() as { poll: typeof storedPoll }).poll;
    };

    const firstVote = await vote("option-a");
    assert.deepEqual(firstVote.options.map(({ votes }) => votes), [[currentUserId], []]);

    const changedVote = await vote("option-b");
    assert.deepEqual(changedVote.options.map(({ votes }) => votes), [[], [currentUserId]]);
    assert.deepEqual(storedPoll, changedVote);

    storedPoll = {
      ...storedPoll,
      multipleAnswers: true,
      options: storedPoll.options.map((option) => ({ ...option, votes: [] })),
    };
    const firstMultipleVote = await vote("option-a");
    const secondMultipleVote = await vote("option-b");
    assert.deepEqual(secondMultipleVote.options.map(({ votes }) => votes), [
      [currentUserId],
      [currentUserId],
    ]);
    assert.deepEqual(storedPoll, secondMultipleVote);
    assert.deepEqual(firstMultipleVote.options.map(({ votes }) => votes), [
      [currentUserId],
      [],
    ]);
  });
});

test("readiness and conversation lock endpoints", async (t) => {
  const availablePool = {
    query: async () => ({ rows: [{ "?column?": 1 }], rowCount: 1 }),
  } as unknown as Pool;
  await withServer(availablePool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      status: "ready",
      dependencies: { database: "available" },
    });
  });

  await t.test("conversation lock changes are scoped to the authenticated member", async () => {
    const sessionToken = randomBytes(32).toString("base64url");
    const userId = "00000000-0000-4000-8000-000000000001";
    const conversationId = "00000000-0000-4000-8000-000000000002";
    let membershipExists = true;
    let pinVerified = false;
    const database = {
      query: async (query: string, values: unknown[] = []) => {
        if (query.includes("app_pin_verified_until")) {
          return { rows: pinVerified ? [{ "?column?": 1 }] : [], rowCount: pinVerified ? 1 : 0 };
        }
        if (query.includes("FROM app_sessions")) {
          return { rows: [{ user_id: userId }], rowCount: 1 };
        }
        if (query.includes("FROM app_users")) {
          return { rows: [{ has_pin: true }], rowCount: 1 };
        }
        if (query.includes("FROM app_conversation_members own")) {
          return {
            rows: [{
              id: conversationId,
              type: "direct",
              current_user_role: "member",
              is_locked: true,
              name: "Private conversation",
              description: null,
              avatar: null,
              peer_user_id: null,
              peer_name: null,
              peer_avatar: null,
              peer_phone: null,
              members: null,
              last_message_id: null,
              last_message_conversation_id: null,
              last_message_sender_id: null,
              last_message_sender_name: null,
              last_message_sender_avatar: null,
              last_message_text: null,
              last_message_attachments: null,
              last_message_voice_note: null,
              last_message_status: null,
              last_message_metadata: null,
              last_message_created_at: null,
              unread_count: 2,
              updated_at: new Date().toISOString(),
            }],
            rowCount: 1,
          };
        }
        if (query.includes("UPDATE app_conversation_members") && query.includes("SET is_locked")) {
          assert.deepEqual(values.slice(0, 2), [conversationId, userId]);
          return membershipExists
            ? { rows: [{ is_locked: values[2] }], rowCount: 1 }
            : { rows: [], rowCount: 0 };
        }
        throw new Error(`Unexpected conversation lock query: ${query}`);
      },
    } as unknown as Pool;

    await withServer(database, async (baseUrl) => {
      const listResponse = await fetch(
        `${baseUrl}/api/conversations`,
        { headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` } },
      );
      assert.equal(listResponse.status, 200);
      const listResult = await listResponse.json() as { conversations: Array<{ id: string; isLocked: boolean }> };
      assert.deepEqual(listResult.conversations, [
        {
          id: conversationId,
          type: "direct",
          name: "Private conversation",
          description: "",
          avatar: "",
          currentUserRole: "member",
          isLocked: true,
          unreadCount: 0,
          updatedAt: listResult.conversations[0]?.updatedAt,
        },
      ]);

      const updateLock = (isLocked: boolean) => fetch(
        `${baseUrl}/api/conversations/${conversationId}/lock`,
        {
          method: "PATCH",
          headers: {
            "content-type": "application/json",
            cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          },
          body: JSON.stringify({ isLocked }),
        },
      );

      const lockResponse = await updateLock(true);
      assert.equal(lockResponse.status, 200);
      assert.deepEqual(await lockResponse.json(), { isLocked: true });

      const unlockResponse = await updateLock(false);
      assert.equal(unlockResponse.status, 423);
      assert.equal(
        (await unlockResponse.json() as { error: { code: string } }).error.code,
        "PIN_REQUIRED",
      );

      pinVerified = true;
      const verifiedUnlockResponse = await updateLock(false);
      assert.equal(verifiedUnlockResponse.status, 200);
      assert.deepEqual(await verifiedUnlockResponse.json(), { isLocked: false });

      membershipExists = false;
      const notMemberResponse = await updateLock(true);
      assert.equal(notMemberResponse.status, 404);
      assert.equal(
        (await notMemberResponse.json() as { error: { code: string } }).error.code,
        "CONVERSATION_NOT_FOUND",
      );
    });
  });

  const unavailablePool = { query: async () => { throw new Error("private connection detail"); } } as unknown as Pool;
  await withServer(unavailablePool, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/ready`);
    assert.equal(response.status, 503);
    const payload = await response.text();
    assert.match(payload, /"unavailable"/);
    assert.doesNotMatch(payload, /private connection detail/);
  });
});

test("unknown API routes use consistent sanitized errors", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/not-a-route`);
    assert.equal(response.status, 404);
    const body = await response.json() as { error: { code: string; message: string; requestId: string } };
    assert.equal(body.error.code, "NOT_FOUND");
    assert.equal(body.error.message, "No route for GET /api/not-a-route.");
    assert.ok(body.error.requestId);
  });
});

test("JSON parser rejects oversized request bodies", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/live`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ data: "x".repeat(6 * 1024 * 1024) }),
    });
    assert.equal(response.status, 413);
    const body = await response.json() as { error: { code: string } };
    assert.equal(body.error.code, "PAYLOAD_TOO_LARGE");
  });
});

test("malformed JSON receives a client error rather than an internal error", async () => {
  await withServer(undefined, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/health/live`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{invalid",
    });
    assert.equal(response.status, 400);
    const body = await response.json() as { error: { code: string } };
    assert.equal(body.error.code, "INVALID_JSON");
  });
});

test("supports configurable CORS origins and preflight requests", async () => {
  const corsOrigin = "https://connectsphere.example.com";
  await withServer(
    undefined,
    async (baseUrl) => {
      // Preflight OPTIONS
      const preflight = await fetch(`${baseUrl}/api/health/live`, {
        method: "OPTIONS",
        headers: {
          origin: corsOrigin,
          "access-control-request-method": "GET",
        },
      });
      assert.equal(preflight.status, 204);
      assert.equal(preflight.headers.get("access-control-allow-origin"), corsOrigin);
      assert.equal(preflight.headers.get("access-control-allow-credentials"), "true");

      // Actual request
      const response = await fetch(`${baseUrl}/api/health/live`, {
        headers: { origin: corsOrigin },
      });
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("access-control-allow-origin"), corsOrigin);
    },
    { corsOrigin },
  );
});

test("serves frontend static assets and Single Page Application fallback when configured", async () => {
  const tempDir = await mkdtemp(join(tmpdir(), "cs-static-"));
  try {
    await mkdir(join(tempDir, "assets"), { recursive: true });
    await writeFile(join(tempDir, "index.html"), "<html><body>ConnectSphere SPA</body></html>");
    await writeFile(join(tempDir, "assets", "bundle.js"), "console.log('bundle');");

    await withServer(
      undefined,
      async (baseUrl) => {
        // Root serves index.html
        const rootRes = await fetch(`${baseUrl}/`);
        assert.equal(rootRes.status, 200);
        assert.equal(rootRes.headers.get("cache-control"), "no-cache");
        const rootHtml = await rootRes.text();
        assert.match(rootHtml, /ConnectSphere SPA/);

        const indexRes = await fetch(`${baseUrl}/index.html`);
        assert.equal(indexRes.status, 200);
        assert.equal(indexRes.headers.get("cache-control"), "no-cache");

        // SPA route serves index.html
        const spaRes = await fetch(`${baseUrl}/chats/active-call`);
        assert.equal(spaRes.status, 200);
        const spaHtml = await spaRes.text();
        assert.match(spaHtml, /ConnectSphere SPA/);

        // Static asset in /assets has cache-control
        const assetRes = await fetch(`${baseUrl}/assets/bundle.js`);
        assert.equal(assetRes.status, 200);
        assert.match(assetRes.headers.get("cache-control") ?? "", /max-age=31536000/);

        // API route still works
        const apiRes = await fetch(`${baseUrl}/api/health/live`);
        assert.equal(apiRes.status, 200);

        // API 404 is still JSON error, not SPA
        const notFoundRes = await fetch(`${baseUrl}/api/unknown-endpoint`);
        assert.equal(notFoundRes.status, 404);
        const errJson = await notFoundRes.json() as { error: { code: string } };
        assert.equal(errJson.error.code, "NOT_FOUND");
      },
      { staticDir: tempDir },
    );
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }
});

test("streams attachments larger than 10 MB to storage and serves them to conversation members", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000001";
  const conversationId = "00000000-0000-4000-8000-000000000002";
  const attachmentId = "00000000-0000-4000-8000-000000000003";
  const objects = new Map<string, { bytes: Buffer; metadata: Record<string, string>; contentType: string }>();
  const storage: R2AttachmentStorage = {
    async uploadObject(key, body, contentType, metadata) {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      objects.set(key, { bytes: Buffer.concat(chunks), metadata, contentType });
    },
    async headObject(key) {
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      return { contentLength: object.bytes.length, contentType: object.contentType, metadata: object.metadata };
    },
    async getObject(key, range) {
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      if (range) {
        const bounds = /^bytes=(\d+)-(\d*)$/.exec(range);
        if (!bounds) throw new Error("Invalid test range");
        const start = Number(bounds[1]);
        const end = Math.min(bounds[2] ? Number(bounds[2]) : object.bytes.length - 1, object.bytes.length - 1);
        if (start >= object.bytes.length || start > end) throw new Error("Invalid test range");
        const bytes = object.bytes.subarray(start, end + 1);
        return {
          body: Readable.from([bytes]),
          contentLength: bytes.length,
          contentType: object.contentType,
          contentRange: `bytes ${start}-${end}/${object.bytes.length}`,
          metadata: object.metadata,
          statusCode: 206,
        };
      }
      return {
        body: Readable.from([object.bytes]),
        contentLength: object.bytes.length,
        contentType: object.contentType,
        metadata: object.metadata,
      };
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("SELECT user_id FROM app_sessions")) return { rows: [{ user_id: userId }], rowCount: 1 };
      if (query.includes("SELECT conversation.type, member.role")) {
        return { rows: [{ type: "direct", role: "member", group_permissions: null }], rowCount: 1 };
      }
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) return { rows: [{}], rowCount: 1 };
      throw new Error(`Unexpected attachment database query: ${query}`);
    },
  } as unknown as Pool;
  const payload = Buffer.alloc(10 * 1024 * 1024 + 1, 0x5a);
  const key = `attachments/${conversationId}/${attachmentId}`;

  await withServer(database, async (baseUrl) => {
    const upload = await fetch(`${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}`, {
      method: "POST",
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        "content-type": "application/octet-stream",
        "x-attachment-type": "file",
        "x-file-name": "large.bin",
        "x-file-content-type": "application/octet-stream",
      },
      body: payload,
    });
    assert.equal(upload.status, 201);
    const uploadBody = await upload.json() as { attachment: { sizeBytes: number; storage: string } };
    assert.equal(uploadBody.attachment.sizeBytes, payload.length);
    assert.equal(uploadBody.attachment.storage, "r2");
    assert.equal(objects.get(key)?.bytes.length, payload.length);

    const download = await fetch(`${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}`, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
    });
    assert.equal(download.status, 200);
    assert.equal(download.headers.get("content-length"), String(payload.length));
    assert.equal(download.headers.get("accept-ranges"), "bytes");
    assert.deepEqual(Buffer.from(await download.arrayBuffer()), payload);

    const rangedDownload = await fetch(`${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}`, {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
        range: "bytes=10-19",
      },
    });
    assert.equal(rangedDownload.status, 206);
    assert.equal(rangedDownload.headers.get("content-range"), `bytes 10-19/${payload.length}`);
    assert.equal(rangedDownload.headers.get("content-length"), "10");
    assert.deepEqual(Buffer.from(await rangedDownload.arrayBuffer()), payload.subarray(10, 20));
  }, { attachmentStorage: storage });
});

test("document annotations are conversation-scoped, persisted, and broadcast to members", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000011";
  const conversationId = "00000000-0000-4000-8000-000000000012";
  const attachmentId = "00000000-0000-4000-8000-000000000013";
  const annotationId = "00000000-0000-4000-8000-000000000014";
  const messageId = "00000000-0000-4000-8000-000000000015";
  let documentMessageId: string | null = messageId;
  const savedAnnotations: Array<Record<string, unknown>> = [];
  const broadcasts: DocumentAnnotationEvent[] = [];
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: userId }] };
      }
      if (sql.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        return { rows: [{ is_locked: false }] };
      }
      if (sql.includes("jsonb_array_elements") && sql.includes("app_messages")) {
        return { rows: documentMessageId ? [{ message_id: documentMessageId }] : [] };
      }
      if (sql.includes("WITH inserted AS") && sql.includes("app_document_annotations")) {
        const [id, _conversationId, _messageId, _attachmentId, pageNumber, kind, x, y, width, height, text, color, authorId] = values;
        const row = {
          id,
          page_number: pageNumber,
          kind,
          x,
          y,
          width,
          height,
          text,
          color,
          created_by: authorId,
          author_id: authorId,
          author_name: "Annotator",
          created_at: new Date("2026-11-30T00:00:00.000Z"),
        };
        savedAnnotations.push(row);
        return { rows: [row] };
      }
      if (sql.includes("SELECT created_by, kind FROM app_document_annotations")) {
        const row = savedAnnotations.find((annotation) => annotation.id === values[0]);
        return { rows: row ? [{ created_by: row.created_by, kind: row.kind }] : [] };
      }
      if (sql.includes("SELECT created_by FROM app_document_annotations")) {
        const row = savedAnnotations.find((annotation) => annotation.id === values[0]);
        return { rows: row ? [{ created_by: row.created_by }] : [] };
      }
      if (sql.includes("WITH updated AS") && sql.includes("app_document_annotations")) {
        const row = savedAnnotations.find((annotation) => annotation.id === values[0]);
        if (!row || row.created_by !== values[4]) return { rows: [] };
        row.text = values[3];
        return { rows: [{ ...row, author_id: row.created_by }] };
      }
      if (sql.includes("DELETE FROM app_document_annotations")) {
        const rowIndex = savedAnnotations.findIndex((annotation) =>
          annotation.id === values[0] && annotation.created_by === values[3]
        );
        if (rowIndex < 0) return { rows: [] };
        const [deleted] = savedAnnotations.splice(rowIndex, 1);
        return { rows: deleted ? [{ id: deleted.id }] : [] };
      }
      if (sql.includes("FROM app_document_annotations annotation")) {
        return { rows: savedAnnotations };
      }
      throw new Error(`Unexpected document annotation query: ${sql}`);
    },
  } as unknown as Pool;

  await withServer(
    database,
    async (baseUrl) => {
      const headers = {
        "content-type": "application/json",
        cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      };
      const payload = {
        id: annotationId,
        pageNumber: 1,
        kind: "comment",
        x: 0.25,
        y: 0.35,
        width: 0,
        height: 0,
        text: "Review this paragraph",
        color: "#e0527a",
      };
      const createResponse = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations`,
        { method: "POST", headers, body: JSON.stringify(payload) },
      );
      assert.equal(createResponse.status, 201);
      const created = await createResponse.json() as { annotation: DocumentAnnotation };
      assert.equal(created.annotation.id, annotationId);
      assert.equal(created.annotation.authorName, "Annotator");
      assert.equal(broadcasts.length, 1);
      assert.equal(broadcasts[0]?.action, "upsert");
      if (broadcasts[0]?.action === "upsert") {
        assert.equal(broadcasts[0].annotation.text, "Review this paragraph");
      }

      const listResponse = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations`,
        { headers },
      );
      assert.equal(listResponse.status, 200);
      const listed = await listResponse.json() as { annotations: DocumentAnnotation[] };
      assert.deepEqual(listed.annotations.map((annotation) => annotation.id), [annotationId]);

      const annotationEndpoint =
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations/${annotationId}`;
      const updateResponse = await fetch(annotationEndpoint, {
        method: "PATCH",
        headers,
        body: JSON.stringify({ text: "Updated comment" }),
      });
      assert.equal(updateResponse.status, 200);
      const updated = await updateResponse.json() as { annotation: DocumentAnnotation };
      assert.equal(updated.annotation.text, "Updated comment");
      assert.equal(broadcasts[1]?.action, "upsert");

      const otherAnnotationId = "00000000-0000-4000-8000-000000000016";
      savedAnnotations.push({ ...savedAnnotations[0], id: otherAnnotationId, created_by: "another-author" });
      const forbiddenUpdate = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations/${otherAnnotationId}`,
        { method: "PATCH", headers, body: JSON.stringify({ text: "Not mine" }) },
      );
      assert.equal(forbiddenUpdate.status, 403);
      const forbiddenDelete = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations/${otherAnnotationId}`,
        { method: "DELETE", headers },
      );
      assert.equal(forbiddenDelete.status, 403);

      const deleteResponse = await fetch(annotationEndpoint, { method: "DELETE", headers });
      assert.equal(deleteResponse.status, 200);
      assert.deepEqual(await deleteResponse.json(), { deleted: true });
      assert.deepEqual(broadcasts[2], {
        action: "delete",
        conversationId,
        attachmentId,
        annotationId,
        actorId: userId,
      });
      const emptyListResponse = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations`,
        { headers },
      );
      const remaining = await emptyListResponse.json() as { annotations: DocumentAnnotation[] };
      assert.deepEqual(remaining.annotations.map((annotation) => annotation.id), [otherAnnotationId]);

      const invalidResponse = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations`,
        {
          method: "POST",
          headers,
          body: JSON.stringify({ ...payload, id: randomBytes(16).toString("hex"), x: 0.9, width: 0.2 }),
        },
      );
      assert.equal(invalidResponse.status, 400);

      documentMessageId = null;
      const missingDocumentResponse = await fetch(
        `${baseUrl}/api/conversations/${conversationId}/attachments/${attachmentId}/annotations`,
        { headers },
      );
      assert.equal(missingDocumentResponse.status, 404);
    },
    {
      notifyDocumentAnnotation: async (payload) => {
        broadcasts.push(payload);
      },
    },
  );
});

test("deleting a message removes its R2 object and broadcasts deletion after database removal", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000001";
  const conversationId = "00000000-0000-4000-8000-000000000002";
  const messageId = "00000000-0000-4000-8000-000000000003";
  const attachmentId = "00000000-0000-4000-8000-000000000004";
  const statements: string[] = [];
  const deletedKeys: string[] = [];
  let deletionNotice: { messageId: string; conversationId: string; deletedBy: string; ghostUnsend?: boolean } | undefined;
  const storage: R2AttachmentStorage = {
    async uploadObject() {},
    async headObject() {
      throw new Error("Unexpected attachment metadata lookup");
    },
    async getObject() {
      throw new Error("Unexpected attachment download");
    },
    async deleteObject(key) {
      deletedKeys.push(key);
    },
  };
  const database = {
    query: async (query: string) => {
      statements.push(query);
      if (query.includes("SELECT user_id FROM app_sessions")) return { rows: [{ user_id: userId }], rowCount: 1 };
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) return { rows: [{}], rowCount: 1 };
      if (query.includes("SELECT sender_id, attachments FROM app_messages")) {
        return {
          rows: [{
            sender_id: userId,
            attachments: [{ id: attachmentId, storage: "r2" }],
          }],
          rowCount: 1,
        };
      }
      if (query.includes("DELETE FROM app_messages")) return { rows: [], rowCount: 1 };
      throw new Error(`Unexpected deletion database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/conversations/${conversationId}/messages/${messageId}`, {
      method: "DELETE",
      headers: { cookie: `${SESSION_COOKIE_NAME}=${sessionToken}` },
    });
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { deleted: true, ghostUnsend: true });
    assert.deepEqual(deletedKeys, [`attachments/${conversationId}/${attachmentId}`]);
    assert.ok(statements.some((query) => query.includes("DELETE FROM app_messages")));
    assert.deepEqual(deletionNotice, {
      messageId,
      conversationId,
      deletedBy: userId,
      ghostUnsend: true,
    });
  }, {
    attachmentStorage: storage,
    notifyMessageDeleted: async (payload) => {
      deletionNotice = payload;
    },
  });
});

test("rejects an R2 attachment reference owned by another conversation", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000001";
  const conversationId = "00000000-0000-4000-8000-000000000002";
  const otherConversationId = "00000000-0000-4000-8000-000000000003";
  const messageId = "00000000-0000-4000-8000-000000000004";
  const attachmentId = "00000000-0000-4000-8000-000000000005";
  let updated = false;
  let lookedUpKey = "";
  const storage: R2AttachmentStorage = {
    async uploadObject() {},
    async headObject(key) {
      lookedUpKey = key;
      return {
        metadata: { conversationid: otherConversationId, attachmentid: attachmentId },
      };
    },
    async getObject() {
      throw new Error("Unexpected attachment download");
    },
    async deleteObject() {},
  };
  const database = {
    query: async (query: string) => {
      if (query.includes("SELECT user_id FROM app_sessions")) return { rows: [{ user_id: userId }], rowCount: 1 };
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) return { rows: [{}], rowCount: 1 };
      if (query.includes("SELECT conversation.type, member.role, conversation.group_permissions")) {
        return { rows: [{ type: "direct", role: "member", group_permissions: {} }], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, text, attachments")) {
        return { rows: [{ sender_id: userId, text: "Existing", attachments: [] }], rowCount: 1 };
      }
      if (query.includes("SET text = COALESCE")) {
        updated = true;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected attachment reference database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/conversations/${conversationId}/messages/${messageId}`,
      {
        method: "PATCH",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          attachments: [{
            id: attachmentId,
            storage: "r2",
            type: "file",
            name: "foreign.txt",
            size: "1 B",
            url: "",
          }],
        }),
      },
    );
    assert.equal(response.status, 403);
    assert.equal((await response.json() as { error: { code: string } }).error.code, "ATTACHMENT_ACCESS_DENIED");
    assert.equal(lookedUpKey, `attachments/${conversationId}/${attachmentId}`);
    assert.equal(updated, false);
  }, { attachmentStorage: storage });
});

test("forwards R2 attachments into a new conversation-scoped object", async () => {
  const sessionToken = randomBytes(32).toString("base64url");
  const userId = "00000000-0000-4000-8000-000000000001";
  const sourceConversationId = "00000000-0000-4000-8000-000000000002";
  const targetConversationId = "00000000-0000-4000-8000-000000000003";
  const messageId = "00000000-0000-4000-8000-000000000004";
  const attachmentId = "00000000-0000-4000-8000-000000000005";
  const bytes = Buffer.from("forwarded file");
  const objects = new Map<string, { bytes: Buffer; metadata: Record<string, string>; contentType: string }>([
    [`attachments/${sourceConversationId}/${attachmentId}`, {
      bytes,
      metadata: {
        conversationid: sourceConversationId,
        attachmentid: attachmentId,
        attachmenttype: "file",
      },
      contentType: "text/plain",
    }],
  ]);
  let savedAttachments: Array<{ id: string; url: string }> = [];
  const storage: R2AttachmentStorage = {
    async uploadObject(key, body, contentType, metadata) {
      const chunks: Buffer[] = [];
      for await (const chunk of body) chunks.push(Buffer.from(chunk));
      objects.set(key, { bytes: Buffer.concat(chunks), metadata, contentType });
    },
    async headObject(key) {
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      return { contentLength: object.bytes.length, contentType: object.contentType, metadata: object.metadata };
    },
    async getObject(key) {
      const object = objects.get(key);
      if (!object) throw new Error("Missing test object");
      return {
        body: Readable.from([object.bytes]),
        contentLength: object.bytes.length,
        contentType: object.contentType,
      };
    },
    async deleteObject(key) {
      objects.delete(key);
    },
  };
  const database = {
    query: async (query: string, values: unknown[] = []) => {
      if (query.includes("SELECT user_id FROM app_sessions")) return { rows: [{ user_id: userId }], rowCount: 1 };
      if (query.includes("SELECT own.is_locked FROM app_conversation_members own")) {
        assert.ok([sourceConversationId, targetConversationId].includes(values[0] as string));
        return { rows: [{}], rowCount: 1 };
      }
      if (query.includes("SELECT conversation.type, member.role, conversation.group_permissions")) {
        return { rows: [{ type: "direct", role: "member", group_permissions: {} }], rowCount: 1 };
      }
      if (query.includes("SELECT sender_id, text, attachments")) {
        return { rows: [{ sender_id: userId, text: "Forwarded", attachments: [] }], rowCount: 1 };
      }
      if (query.includes("SET text = COALESCE")) {
        savedAttachments = JSON.parse(String(values[3])) as Array<{ id: string; url: string }>;
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Unexpected attachment forwarding database query: ${query}`);
    },
  } as unknown as Pool;

  await withServer(database, async (baseUrl) => {
    const response = await fetch(
      `${baseUrl}/api/conversations/${targetConversationId}/messages/${messageId}`,
      {
        method: "PATCH",
        headers: {
          cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
          "content-type": "application/json",
        },
        body: JSON.stringify({
          attachments: [{
            id: attachmentId,
            storage: "r2",
            type: "file",
            name: "forwarded.txt",
            size: "14 B",
            url: `/api/conversations/${sourceConversationId}/attachments/${attachmentId}`,
          }],
        }),
      },
    );
    assert.equal(response.status, 200);
    assert.equal(savedAttachments.length, 1);
    const savedAttachment = savedAttachments[0]!;
    assert.notEqual(savedAttachment.id, attachmentId);
    assert.equal(savedAttachment.url, `/api/conversations/${targetConversationId}/attachments/${savedAttachment.id}`);
    assert.deepEqual(
      objects.get(`attachments/${targetConversationId}/${savedAttachment.id}`)?.bytes,
      bytes,
    );
  }, { attachmentStorage: storage });
});

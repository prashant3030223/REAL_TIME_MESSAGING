import test from "node:test";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";

test("TURN ICE settings require sign-in and return short-lived credentials", async () => {
  const envKeys = ["TURN_URL", "TURN_SHARED_SECRET", "TURNIX_API_TOKEN"] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const sharedSecret = "test-shared-turn-secret";
  delete process.env.TURNIX_API_TOKEN;
  process.env.TURN_URL = "turn:relay.example.test:3478?transport=udp";
  process.env.TURN_SHARED_SECRET = sharedSecret;

  const database = {
    query: async () => ({ rows: [{ user_id: "user-123" }] }),
  } as unknown as Pool;
  const app = createApp({ logger: pino({ enabled: false }), database });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${address.port}/api/calls/ice-servers`;

  try {
    const unauthenticated = await fetch(endpoint);
    assert.equal(unauthenticated.status, 401);

    const response = await fetch(endpoint, {
      headers: { cookie: `${SESSION_COOKIE_NAME}=${"A".repeat(43)}` },
    });
    assert.equal(response.status, 200);
    const result = await response.json() as { iceServers: RTCIceServer[] };
    const turnServer = result.iceServers.find((server) =>
      (Array.isArray(server.urls) ? server.urls : [server.urls]).some((url) => url.startsWith("turn:"))
    );
    assert.ok(turnServer);
    assert.equal(turnServer.urls instanceof Array ? turnServer.urls[0] : turnServer.urls,
      "turn:relay.example.test:3478?transport=udp");
    assert.match(turnServer.username ?? "", /^\d+:user-123$/);
    assert.equal(
      turnServer.credential,
      createHmac("sha1", sharedSecret).update(turnServer.username ?? "").digest("base64"),
    );
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("Turnix credentials are requested server-side with the authenticated client IP", async () => {
  const envKeys = ["TURNIX_API_TOKEN", "TURN_URL", "TURN_SHARED_SECRET", "WEBRTC_TURN_SERVERS"] as const;
  const previousEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  const apiToken = "turnix-test-api-token";
  process.env.TURNIX_API_TOKEN = apiToken;
  delete process.env.TURN_URL;
  delete process.env.TURN_SHARED_SECRET;
  delete process.env.WEBRTC_TURN_SERVERS;

  const originalFetch = globalThis.fetch;
  let capturedUrl = "";
  let capturedAuthorization: string | null = null;
  let capturedClientIp: string | null = null;
  let capturedBody: Record<string, unknown> | null = null;
  globalThis.fetch = async (input, init) => {
    capturedUrl = String(input);
    const headers = new Headers(init?.headers);
    capturedAuthorization = headers.get("authorization");
    capturedClientIp = headers.get("x-turn-client-ip");
    capturedBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
    return new Response(JSON.stringify({
      iceServers: [
        { urls: ["stun:stun.turnix.io:3478"] },
        {
          urls: ["turn:us-west.turnix.io:3478?transport=udp"],
          username: "temporary-turn-user",
          credential: "temporary-turn-credential",
        },
      ],
      expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
      privateMetadata: "must not be forwarded",
    }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const database = {
    query: async () => ({ rows: [{ user_id: "caller-123" }] }),
  } as unknown as Pool;
  const app = createApp({ logger: pino({ enabled: false }), database, trustProxy: 1 });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${address.port}/api/calls/ice-servers?callId=call%3Aroom-1`;

  try {
    const response = await originalFetch(endpoint, {
      headers: {
        cookie: `${SESSION_COOKIE_NAME}=${"B".repeat(43)}`,
        "x-forwarded-for": "198.51.100.27",
      },
    });
    assert.equal(response.status, 200);
    const result = await response.json() as {
      iceServers: RTCIceServer[];
      expiresAt: string;
      privateMetadata?: string;
    };
    assert.equal(capturedUrl, "https://turnix.io/api/v1/credentials/ice");
    assert.equal(capturedAuthorization, `Bearer ${apiToken}`);
    assert.equal(capturedClientIp, "198.51.100.27");
    assert.deepEqual(capturedBody, {
      ttl: 3600,
      room: "callroom-1",
      initiator_client: "caller-123",
    });
    assert.equal(result.iceServers.length, 2);
    assert.ok(result.expiresAt);
    assert.equal(result.privateMetadata, undefined);
    assert.equal(JSON.stringify(result).includes(apiToken), false);
  } finally {
    globalThis.fetch = originalFetch;
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    for (const [key, value] of previousEnv) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test("call history is authenticated, persisted, and scoped to the current user", async () => {
  const userId = "aa70a37a-2db1-4ad0-9eaa-44307e77f022";
  const peerUserId = "bb70a37a-2db1-4ad0-9eaa-44307e77f022";
  const savedRow = {
    id: "cc70a37a-2db1-4ad0-9eaa-44307e77f022",
    call_session_id: "call-session-123",
    peer_name: "Call partner",
    peer_user_id: peerUserId,
    conversation_id: null,
    type: "voice",
    direction: "outgoing",
    status: "completed",
    duration_seconds: 42,
    created_at: "2026-11-28T14:30:00.000Z",
  };
  let sessionUserId = userId;
  let insertedValues: unknown[] = [];
  let historyOwnerId: string | undefined;
  const savedRows = new Map<string, typeof savedRow>();
  const database = {
    query: async (sql: string, values: unknown[] = []) => {
      if (sql.includes("SELECT user_id FROM app_sessions")) {
        return { rows: [{ user_id: sessionUserId }] };
      }
      if (sql.includes("INSERT INTO app_calls")) {
        insertedValues = values;
        const ownerId = String(values[1]);
        const row = {
          ...savedRow,
          id: ownerId === userId ? savedRow.id : "dd70a37a-2db1-4ad0-9eaa-44307e77f022",
          peer_name: String(values[2]),
          peer_user_id: values[3] ? String(values[3]) : null,
          call_session_id: String(values[5]),
          type: String(values[6]),
          direction: String(values[7]),
          status: String(values[8]),
          duration_seconds: Number(values[9]),
        } as typeof savedRow;
        savedRows.set(ownerId, row);
        return { rows: [row] };
      }
      if (sql.includes("DELETE FROM app_calls")) {
        savedRows.delete(String(values[0]));
        return { rows: [] };
      }
      if (sql.includes("FROM app_calls") && sql.includes("WHERE owner_user_id = $1")) {
        historyOwnerId = String(values[0]);
        const row = savedRows.get(historyOwnerId);
        return { rows: row ? [row] : [] };
      }
      return { rows: [] };
    },
  } as unknown as Pool;
  const app = createApp({ logger: pino({ enabled: false }), database });
  const server = createServer(app);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address() as AddressInfo;
  const endpoint = `http://127.0.0.1:${address.port}/api/calls`;
  const cookie = `${SESSION_COOKIE_NAME}=${"C".repeat(43)}`;

  try {
    const unauthenticated = await fetch(endpoint);
    assert.equal(unauthenticated.status, 401);

    const created = await fetch(endpoint, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        callId: "call-session-123",
        peerName: "Call partner",
        peerUserId,
        initiatorUserId: userId,
        type: "voice",
        direction: "outgoing",
        status: "completed",
        durationSeconds: 42,
      }),
    });
    assert.equal(created.status, 201);
    const createdBody = await created.json() as { call: { callId: string; direction: string } };
    assert.equal(createdBody.call.callId, "call-session-123");
    assert.equal(createdBody.call.direction, "outgoing");
    assert.equal(insertedValues[0], userId);
    assert.equal(insertedValues[1], userId);
    assert.equal(insertedValues[5], "call-session-123");

    const history = await fetch(endpoint, { headers: { cookie } });
    assert.equal(history.status, 200);
    const historyBody = await history.json() as { calls: Array<{ peerName: string }> };
    assert.equal(historyOwnerId, userId);
    assert.equal(historyBody.calls.length, 1);
    assert.equal(historyBody.calls[0]?.peerName, "Call partner");

    sessionUserId = peerUserId;
    const incoming = await fetch(endpoint, {
      method: "POST",
      headers: { cookie, "content-type": "application/json" },
      body: JSON.stringify({
        callId: "call-session-123",
        peerName: "Caller",
        peerUserId: userId,
        initiatorUserId: userId,
        type: "voice",
        direction: "incoming",
        status: "completed",
        durationSeconds: 42,
      }),
    });
    assert.equal(incoming.status, 201);

    const incomingHistory = await fetch(endpoint, { headers: { cookie } });
    assert.equal(incomingHistory.status, 200);
    const incomingBody = await incomingHistory.json() as { calls: Array<{ direction: string }> };
    assert.equal(historyOwnerId, peerUserId);
    assert.equal(incomingBody.calls.length, 1);
    assert.equal(incomingBody.calls[0]?.direction, "incoming");

    sessionUserId = userId;
    const callerHistory = await fetch(endpoint, { headers: { cookie } });
    const callerBody = await callerHistory.json() as { calls: Array<{ direction: string }> };
    assert.equal(callerBody.calls[0]?.direction, "outgoing");

    const cleared = await fetch(endpoint, { method: "DELETE", headers: { cookie } });
    assert.equal(cleared.status, 200);
    assert.equal(savedRows.has(userId), false);
    assert.equal(savedRows.has(peerUserId), true);
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
  }
});

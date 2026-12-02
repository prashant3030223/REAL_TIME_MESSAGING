import test from "node:test";
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";
import { SESSION_COOKIE_NAME } from "../../apps/api/src/auth.js";
import { normalizePhoneNumber } from "../../apps/api/src/sms.js";

async function withServer(
  run: (baseUrl: string) => Promise<void>,
  database?: Pool,
  options: { secureCookies?: boolean; corsOrigin?: string } = {},
) {
  process.env.NODE_ENV = "test";
  const logger = pino({ enabled: false });
  const app = createApp({ logger, database, ...options });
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

test("normalizePhoneNumber formats phone numbers for SMS Horizon", () => {
  assert.equal(normalizePhoneNumber("+919756996666"), "9756996666");
  assert.equal(normalizePhoneNumber("919756996666"), "9756996666");
  assert.equal(normalizePhoneNumber("09756996666"), "9756996666");
  assert.equal(normalizePhoneNumber("9756996666"), "9756996666");
  assert.equal(normalizePhoneNumber("+1 (555) 123-4567"), "15551234567");
});

test("app PIN is hashed server-side and verified without returning the PIN", async () => {
  await withServer(async (baseUrl) => {
    const sent = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+15551230001" }),
    });
    const sentBody = await sent.json() as { devOtp?: string };
    assert.ok(sentBody.devOtp);
    const signedIn = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+15551230001", otp: sentBody.devOtp }),
    });
    const cookie = signedIn.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);

    const savedPin = await fetch(`${baseUrl}/api/auth/app-pin`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ newPin: "7391" }),
    });
    assert.equal(savedPin.status, 200);
    assert.deepEqual(await savedPin.json(), { hasPin: true });

    const status = await fetch(`${baseUrl}/api/auth/app-pin`, { headers: { Cookie: cookie } });
    const statusBody = await status.json() as { hasPin: boolean; userId: string };
    assert.equal(statusBody.hasPin, true);
    assert.ok(statusBody.userId);

    const incorrect = await fetch(`${baseUrl}/api/auth/app-pin/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ pin: "1111" }),
    });
    assert.equal(incorrect.status, 401);
    const incorrectBody = await incorrect.json() as { error?: { message?: string } };
    assert.equal(incorrectBody.error?.message, "The PIN is incorrect.");

    const verified = await fetch(`${baseUrl}/api/auth/app-pin/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ pin: "7391" }),
    });
    assert.equal(verified.status, 200);
    const verifiedBody = await verified.json() as { verified: boolean; expiresAt: string };
    assert.equal(verifiedBody.verified, true);
    assert.ok(Date.parse(verifiedBody.expiresAt) > Date.now());

    const verifiedStatus = await fetch(`${baseUrl}/api/auth/app-pin`, { headers: { Cookie: cookie } });
    const verifiedStatusBody = await verifiedStatus.json() as {
      hasPin: boolean;
      userId: string;
      expiresAt?: string;
    };
    assert.equal(verifiedStatusBody.hasPin, true);
    assert.equal(verifiedStatusBody.userId, statusBody.userId);
    assert.ok(Date.parse(verifiedStatusBody.expiresAt ?? "") > Date.now());

    const reusedGrant = await fetch(`${baseUrl}/api/auth/app-pin/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ pin: "1111" }),
    });
    assert.equal(reusedGrant.status, 401);
    const reusedGrantBody = await reusedGrant.json() as { error?: { message?: string } };
    assert.equal(reusedGrantBody.error?.message, "The PIN is incorrect.");
  });
});

test("active database PIN grant does not bypass PIN verification", async () => {
  const sessionToken = "a".repeat(43);
  const database = {
    query: async (sql: string) => {
      if (sql.includes("SELECT account.id AS user_id")) {
        return {
          rows: [{
            user_id: "00000000-0000-4000-8000-000000000001",
            app_pin_hash: "scrypt$32768$8$1$bad$hash",
            app_pin_failed_attempts: 0,
            app_pin_locked_until: null,
            app_pin_verified_until: new Date(Date.now() + 60_000),
          }],
          rowCount: 1,
        };
      }
      if (sql.includes("UPDATE app_users")) {
        return { rows: [{ is_cooling_down: false }], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    },
  };
  const pool = database as unknown as Pool;

  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/app-pin/verify`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${SESSION_COOKIE_NAME}=${sessionToken}`,
      },
      body: JSON.stringify({ pin: "1111" }),
    });

    assert.equal(response.status, 401);
    const responseBody = await response.json() as { error?: { message?: string } };
    assert.equal(responseBody.error?.message, "The PIN is incorrect.");
  }, pool);
});

test("POST /api/auth/send-otp validates phone number payload", async () => {
  await withServer(async (baseUrl) => {
    const res = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "" }),
    });
    assert.equal(res.status, 400);
    const body = await res.json() as any;
    assert.equal(body.error?.code, "INVALID_PHONE_NUMBER");
  });
});

test("WhatsApp OTP send, verification, and profile setup full flow", async () => {
  await withServer(async (baseUrl) => {
    // 1. Send OTP
    const sendRes = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+919756996666" }),
    });

    test("native WebView sign-in gets a cross-site secure cookie while web sessions stay strict", async () => {
      await withServer(async (baseUrl) => {
        for (const [nativeOrigin, phone] of [
          ["capacitor://localhost", "+15551230002"],
          ["https://localhost", "+15551230004"],
        ]) {
          const sendOtp = await fetch(`${baseUrl}/api/auth/send-otp`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: nativeOrigin },
            body: JSON.stringify({ phone }),
          });
          const sent = await sendOtp.json() as { devOtp?: string };
          assert.ok(sent.devOtp);

          const nativeSignIn = await fetch(`${baseUrl}/api/auth/verify-otp`, {
            method: "POST",
            headers: { "Content-Type": "application/json", Origin: nativeOrigin },
            body: JSON.stringify({ phone, otp: sent.devOtp }),
          });
          assert.equal(nativeSignIn.status, 200);
          assert.equal(nativeSignIn.headers.get("access-control-allow-origin"), nativeOrigin);
          assert.equal(nativeSignIn.headers.get("access-control-allow-credentials"), "true");
          assert.match(nativeSignIn.headers.get("set-cookie") ?? "", /;\s*Secure/i);
          assert.match(nativeSignIn.headers.get("set-cookie") ?? "", /;\s*SameSite=None/i);
        }

        const webSendOtp = await fetch(`${baseUrl}/api/auth/send-otp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: "+15551230003" }),
        });
        const webSent = await webSendOtp.json() as { devOtp?: string };
        assert.ok(webSent.devOtp);
        const webSignIn = await fetch(`${baseUrl}/api/auth/verify-otp`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ phone: "+15551230003", otp: webSent.devOtp }),
        });
        assert.equal(webSignIn.status, 200);
        assert.match(webSignIn.headers.get("set-cookie") ?? "", /;\s*SameSite=Strict/i);
      }, undefined, {
        secureCookies: true,
        corsOrigin: "capacitor://localhost,https://localhost",
      });
    });
    assert.equal(sendRes.status, 200);
    const sendBody = await sendRes.json() as any;
    assert.equal(sendBody.success, true);
    assert.ok(sendBody.phone);

    // 2. Verify with wrong OTP
    const wrongVerify = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+919756996666", otp: "000000" }),
    });
    assert.equal(wrongVerify.status, 400);

    // 3. Verify with correct OTP
    // In dev mode when gateway is called, if dev fallback otp exists or in-memory otp:
    // Let's send a known request or inspect otp if returned
    const testOtp = sendBody.devOtp;
    if (testOtp) {
      const verifyRes = await fetch(`${baseUrl}/api/auth/verify-otp`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ phone: "+919756996666", otp: testOtp }),
      });
      assert.equal(verifyRes.status, 200);
      const verifyBody = await verifyRes.json() as any;
      assert.ok(verifyBody.user?.id);
      assert.equal(verifyBody.user?.isVerified, true);

      // Verify session cookie
      const cookieHeader = verifyRes.headers.get("set-cookie");
      assert.ok(cookieHeader);

      // 4. Update Profile
      const profileRes = await fetch(`${baseUrl}/api/auth/profile`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader.split(";")[0] ?? "",
        },
        body: JSON.stringify({
          displayName: "Prashant Yadav",
          bio: "Building ConnectSphere with zero-drop calling",
          avatar: "https://images.unsplash.com/photo-1535713875002-d1d0cf377fde?auto=format&fit=crop&w=240&q=80",
          avatarConfig: {
            version: 1,
            faceShape: "oval",
            skinTone: "#d99b72",
            eyeStyle: "round",
            eyeColor: "#3b241b",
            noseStyle: "small",
            eyebrowStyle: "soft",
            mouthStyle: "smile",
            hairStyle: 4,
            hairColor: "#30201d",
            facialHair: "none",
            glasses: "none",
            earrings: "none",
            cap: "none",
            clothing: "hoodie",
            clothingColor: "#6366f1",
            expression: "happy",
          },
        }),
      });
      assert.equal(profileRes.status, 200);
      const profileBody = await profileRes.json() as any;
      assert.equal(profileBody.user?.displayName, "Prashant Yadav");
      assert.equal(profileBody.user?.bio, "Building ConnectSphere with zero-drop calling");
      assert.equal(profileBody.user?.avatarConfig?.hairStyle, 4);

      // 5. Check /api/auth/me
      const meRes = await fetch(`${baseUrl}/api/auth/me`, {
        headers: {
          Cookie: cookieHeader.split(";")[0] ?? "",
        },
      });
      assert.equal(meRes.status, 200);
      const meBody = await meRes.json() as any;
      assert.equal(meBody.user?.displayName, "Prashant Yadav");
      assert.equal(meBody.user?.avatarConfig?.clothing, "hoodie");

      // 6. Sign out
      const logoutRes = await fetch(`${baseUrl}/api/auth/logout`, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Cookie: cookieHeader.split(";")[0] ?? "",
        },
      });
      assert.equal(logoutRes.status, 204);
    }
  });
});

test("POST /api/auth/register persists a custom avatar and its configuration", async () => {
  const avatarConfig = {
    version: 1,
    faceShape: "oval",
    skinTone: "#d99b72",
    freckles: "light",
    eyeStyle: "round",
    eyeColor: "#3b241b",
    noseStyle: "small",
    eyebrowStyle: "soft",
    mouthStyle: "smile",
    earStyle: "round",
    hairStyle: 30,
    hairColor: "#30201d",
    facialHair: "none",
    glasses: "none",
    earrings: "none",
    cap: "none",
    clothing: "hoodie",
    clothingColor: "#6366f1",
    bodyShape: "regular",
    expression: "happy",
  };
  const avatar = "data:image/webp;base64,custom-avatar";
  let insertedConfig: unknown;
  const database = {
    connect: async () => ({
      query: async (sql: string, values?: unknown[]) => {
        if (sql.includes("INSERT INTO app_users")) {
          insertedConfig = JSON.parse(String(values?.[6]));
          return {
            rows: [{
              id: "avatar-user",
              email: "avatar@example.com",
              username: "avatar_user",
              displayName: "Avatar User",
              avatar,
              avatarConfig: insertedConfig,
            }],
          };
        }
        return { rows: [] };
      },
      release: () => {},
    }),
  } as unknown as Pool;

  await withServer(async (baseUrl) => {
    const response = await fetch(`${baseUrl}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "avatar@example.com",
        username: "avatar_user",
        displayName: "Avatar User",
        password: "AvatarUser#4381",
        avatar,
        avatarConfig,
      }),
    });

    assert.equal(response.status, 201);
    assert.deepEqual(insertedConfig, avatarConfig);
    const body = await response.json() as { user?: { avatar?: string; avatarConfig?: typeof avatarConfig } };
    assert.equal(body.user?.avatar, avatar);
    assert.deepEqual(body.user?.avatarConfig, avatarConfig);
  }, database);
});

test("POST /api/auth/register reports a duplicate username separately from an existing email", async () => {
  for (const [constraint, expectedCode] of [
    ["app_users_username_key", "USERNAME_TAKEN"],
    ["app_users_email_key", "ACCOUNT_ALREADY_EXISTS"],
  ]) {
    const database = {
      connect: async () => ({
        query: async (sql: string) => {
          if (sql.includes("INSERT INTO app_users")) {
            throw Object.assign(new Error("duplicate key"), { code: "23505", constraint });
          }
          return { rows: [] };
        },
        release: () => {},
      }),
    } as unknown as Pool;

    await withServer(async (baseUrl) => {
      const response = await fetch(`${baseUrl}/api/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email: "duplicate@example.com",
          username: "duplicate_user",
          password: "DuplicateUser#4381",
        }),
      });

      assert.equal(response.status, 409);
      const body = await response.json() as { error?: { code?: string } };
      assert.equal(body.error?.code, expectedCode);
    }, database);
  }
});

test("DELETE /api/auth/account requires a session and removes the account", async () => {
  await withServer(async (baseUrl) => {
    const sendResponse = await fetch(`${baseUrl}/api/auth/send-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+15551234567" }),
    });
    assert.equal(sendResponse.status, 200);
    const sendResult = await sendResponse.json() as { devOtp?: string };
    assert.ok(sendResult.devOtp);

    const verifyResponse = await fetch(`${baseUrl}/api/auth/verify-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ phone: "+15551234567", otp: sendResult.devOtp }),
    });
    assert.equal(verifyResponse.status, 200);
    const cookie = verifyResponse.headers.get("set-cookie")?.split(";")[0];
    assert.ok(cookie);

    const meResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal(meResponse.status, 200);
    assert.match(meResponse.headers.get("cache-control") || "", /no-store/);
    const entityTag = meResponse.headers.get("etag");
    assert.ok(entityTag);

    const conditionalMeResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie, "If-None-Match": entityTag },
    });
    assert.equal(conditionalMeResponse.status, 200);

    const unauthenticatedDelete = await fetch(`${baseUrl}/api/auth/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ confirmation: "DELETE" }),
    });
    assert.equal(unauthenticatedDelete.status, 401);

    const unverifiedDelete = await fetch(`${baseUrl}/api/auth/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ confirmation: "DELETE" }),
    });
    assert.equal(unverifiedDelete.status, 403);

    const deletionOtpResponse = await fetch(`${baseUrl}/api/auth/account/delete-otp`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({}),
    });
    assert.equal(deletionOtpResponse.status, 200);
    const deletionOtp = await deletionOtpResponse.json() as { devOtp?: string };
    assert.ok(deletionOtp.devOtp);

    const verifyDeletionOtp = await fetch(`${baseUrl}/api/auth/account/delete-otp/verify`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ otp: deletionOtp.devOtp }),
    });
    assert.equal(verifyDeletionOtp.status, 200);

    const deleteResponse = await fetch(`${baseUrl}/api/auth/account`, {
      method: "DELETE",
      headers: { "Content-Type": "application/json", Cookie: cookie },
      body: JSON.stringify({ confirmation: "DELETE" }),
    });
    assert.equal(deleteResponse.status, 204);

    const deletedSessionResponse = await fetch(`${baseUrl}/api/auth/me`, {
      headers: { Cookie: cookie },
    });
    assert.equal(deletedSessionResponse.status, 401);
  });
});

test("GET /api/auth/check-username auto-checks availability and uniqueness", async () => {
  await withServer(async (baseUrl) => {
    // 1. Taken username (e.g. alex)
    const takenRes = await fetch(`${baseUrl}/api/auth/check-username?username=alex`);
    assert.equal(takenRes.status, 200);
    const takenBody = await takenRes.json() as any;
    assert.equal(takenBody.available, false);
    assert.match(takenBody.error, /already taken/i);

    // 2. Short username (< 3 chars)
    const shortRes = await fetch(`${baseUrl}/api/auth/check-username?username=ab`);
    assert.equal(shortRes.status, 200);
    const shortBody = await shortRes.json() as any;
    assert.equal(shortBody.available, false);
    assert.match(shortBody.error, /at least 3 characters/i);

    // 3. Invalid characters
    const invalidRes = await fetch(`${baseUrl}/api/auth/check-username?username=hello%20world!`);
    assert.equal(invalidRes.status, 200);
    const invalidBody = await invalidRes.json() as any;
    assert.equal(invalidBody.available, false);

    // 4. Available unique username
    const uniqueRes = await fetch(`${baseUrl}/api/auth/check-username?username=my_unique_tag_99`);
    assert.equal(uniqueRes.status, 200);
    const uniqueBody = await uniqueRes.json() as any;
    assert.equal(uniqueBody.available, true);
    assert.match(uniqueBody.message, /available/i);
  });
});

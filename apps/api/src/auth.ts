import { randomBytes, randomInt, scrypt as nodeScrypt, createHash, timingSafeEqual, randomUUID } from "node:crypto";
import { Router } from "express";
import type { Request, Response } from "express";
import type { Pool, PoolClient } from "pg";
import { rateLimit } from "express-rate-limit";
import { z } from "zod";
import { ApiError } from "./errors.js";
import type { AppLogger } from "./logger.js";
import { sendSmsOtp, normalizePhoneNumber } from "./sms.js";
import { sendPasswordResetEmail } from "./brevo.js";
import { isPasswordStrong } from "./passwordPolicy.js";

const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
const PASSWORD_HASH_BYTES = 64;
const SCRYPT_OPTIONS = { N: 32_768, r: 8, p: 1, maxmem: 64 * 1024 * 1024 };
export const SESSION_COOKIE_NAME = "connectsphere_session";
const NATIVE_WEBVIEW_ORIGINS = new Set(["capacitor://localhost", "https://localhost"]);

const loginSchema = z.object({
  email: z.string().trim().min(1).max(254),
  password: z.string().min(1).max(128),
}).strict();

const forgotPasswordSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
}).strict();

const verifyResetCodeSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  code: z.string().trim().regex(/^\d{6}$/),
}).strict();

const resetPasswordSchema = z.object({
  email: z.string().trim().email().toLowerCase(),
  code: z.string().trim().regex(/^\d{6}$/),
  newPassword: z.string().refine(isPasswordStrong, "Password must be 8–128 characters and include a number and a symbol."),
}).strict();

const resetCodesStore = new Map<string, { code: string; expiresAt: number }>();

function assertValidResetCode(email: string, code: string): void {
  const record = resetCodesStore.get(email.toLowerCase());
  if (!record || record.expiresAt < Date.now()) {
    throw new ApiError(400, "CODE_EXPIRED", "Verification code has expired or was not requested. Please try again.");
  }
  if (!tokenMatches(code, record.code)) {
    throw new ApiError(400, "INVALID_CODE", "Invalid 6-digit reset code. Please check and try again.");
  }
}

const sendOtpSchema = z.object({
  phone: z.string().trim().min(7).max(20),
});

const verifyOtpSchema = z.object({
  phone: z.string().trim().min(7).max(20),
  otp: z.string().trim().regex(/^\d{6}$/),
});

const appPinSchema = z.object({
  pin: z.string().regex(/^\d{4}$/),
}).strict();
const updateAppPinSchema = z.object({
  currentPin: z.string().regex(/^\d{4}$/).optional(),
  newPin: z.string().regex(/^\d{4}$/),
}).strict();
const deleteAccountOtpSchema = z.object({}).strict();
const deleteAccountOtpVerifySchema = z.object({
  otp: z.string().trim().regex(/^\d{6}$/),
}).strict();
const deleteAccountSchema = z.object({
  confirmation: z.literal("DELETE"),
}).strict();

const avatarConfigSchema = z.object({
  version: z.literal(1),
  faceShape: z.enum(["oval", "round", "square"]),
  skinTone: z.string().regex(/^#[0-9a-f]{6}$/i),
  freckles: z.enum(["none", "light", "dense"]).default("none"),
  eyeStyle: z.enum(["round", "almond", "sleepy"]),
  eyeColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  noseStyle: z.enum(["button", "small", "long"]),
  eyebrowStyle: z.enum(["soft", "arched", "bold"]),
  mouthStyle: z.enum(["smile", "full", "thin"]),
  earStyle: z.enum(["round", "pointed", "long"]).default("round"),
  hairStyle: z.number().int().min(0).max(31),
  hairColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  facialHair: z.enum(["none", "stubble", "beard", "mustache"]),
  glasses: z.enum(["none", "round", "square", "sunglasses"]),
  earrings: z.enum(["none", "studs", "hoops"]),
  cap: z.enum(["none", "baseball", "beanie"]),
  clothing: z.enum(["tshirt", "shirt", "hoodie"]),
  clothingColor: z.string().regex(/^#[0-9a-f]{6}$/i),
  bodyShape: z.enum(["slim", "regular", "broad"]).default("regular"),
  expression: z.enum(["happy", "sad", "angry", "laughing", "surprised"]),
}).strict();

const registrationSchema = z.object({
  email: z.string().trim().email().max(254).transform((value) => value.toLowerCase()),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,30}$/).optional(),
  displayName: z.string().trim().min(1).max(80).optional(),
  password: z.string().refine(isPasswordStrong, "Password must be 8–128 characters and include a number and a symbol."),
  avatar: z.string().trim().min(1).max(48 * 1024).optional(),
  avatarConfig: avatarConfigSchema.optional(),
}).strict();

const updateProfileSchema = z.object({
  displayName: z.string().trim().min(1).max(80).optional(),
  username: z.string().trim().toLowerCase().regex(/^[a-z0-9_]{3,30}$/).optional(),
  avatar: z.string().trim().min(1).max(48 * 1024).optional(),
  avatarConfig: avatarConfigSchema.optional(),
  bio: z.string().trim().max(160).optional(),
  statusText: z.string().trim().max(80).optional(),
  profilePhotoProtection: z.enum(["nobody", "contacts", "everyone"]).optional(),
});

export type PublicUser = {
  id: string;
  email?: string | null;
  phone?: string | null;
  username: string;
  displayName: string;
  avatar?: string | null;
  avatarConfig?: z.infer<typeof avatarConfigSchema> | null;
  bio?: string | null;
  statusText?: string | null;
  profilePhotoProtection?: "nobody" | "contacts" | "everyone" | null;
  readReceiptsEnabled?: boolean;
};

type StoredPassword = {
  password_hash: string;
};

// In-memory fallbacks when Postgres is unavailable (e.g. testing or local demo)
const inMemoryOtps = new Map<string, { otp: string; expiresAt: number; verified: boolean }>();
const inMemoryUsers = new Map<string, PublicUser>([
  ["alex", { id: "u_alex", username: "alex", displayName: "Alex Rivera", email: "alex@connectsphere.app", avatar: "/avatars/boy.png", bio: "Product designer & creative coder", statusText: "Online" }],
  ["aman", { id: "u_aman", username: "aman", displayName: "Aman Gupta", email: "aman@connectsphere.app", avatar: "/avatars/boy.png", bio: "Full-stack developer", statusText: "Online" }],
  ["riya", { id: "u_riya", username: "riya", displayName: "Riya Sen", email: "riya@connectsphere.app", avatar: "/avatars/girl.png", bio: "Community lead & UI enthusiast", statusText: "Offline" }],
  ["vikas", { id: "u_vikas", username: "vikas", displayName: "Vikas Patel", email: "vikas@connectsphere.app", avatar: "/avatars/boy.png", bio: "Backend & Cloud Engineer", statusText: "Available" }],
  ["sneha", { id: "u_sneha", username: "sneha", displayName: "Sneha Verma", email: "sneha@connectsphere.app", avatar: "/avatars/girl.png", bio: "Tech researcher & writer", statusText: "Online" }],
  ["kunal", { id: "u_kunal", username: "kunal", displayName: "Kunal Sharma", email: "kunal@connectsphere.app", avatar: "/avatars/boy.png", bio: "Frontend Engineer", statusText: "Offline" }],
]);
const inMemorySessions = new Map<string, { userId: string; expiresAt: number }>();
const inMemoryAppPinHashes = new Map<string, string>();
const inMemoryAppPinFailures = new Map<string, { attempts: number; lockedUntil: number }>();
const inMemoryAppPinVerifiedSessions = new Map<string, number>();
const inMemoryAccountDeletionOtps = new Map<string, {
  otpHash: string;
  expiresAt: number;
  createdAt: number;
  attempts: number;
  verifiedAt?: number;
}>();

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error && error.code === "23505";
}

function isUsernameUniqueViolation(error: unknown): boolean {
  return isUniqueViolation(error) &&
    typeof error === "object" &&
    error !== null &&
    "constraint" in error &&
    error.constraint === "app_users_username_key";
}

function hashToken(token: string): Buffer {
  return createHash("sha256").update(token).digest();
}

function tokenMatches(provided: string, expected: string): boolean {
  const providedBuffer = Buffer.from(provided);
  const expectedBuffer = Buffer.from(expected);
  return providedBuffer.length === expectedBuffer.length &&
    timingSafeEqual(providedBuffer, expectedBuffer);
}

export async function resolveSessionUserId(
  database: Pool | undefined,
  token: string | undefined,
): Promise<string | null> {
  if (!database || !token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return null;
  const result = await database.query<{ user_id: string }>(
    "SELECT user_id FROM app_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
    [hashToken(token)],
  );
  return result.rows[0]?.user_id ?? null;
}

export async function hasActiveAppPinGrant(
  database: Pool | undefined,
  token: string | undefined,
): Promise<boolean> {
  if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) return false;
  if (!database) return (inMemoryAppPinVerifiedSessions.get(token) ?? 0) > Date.now();

  const result = await database.query(
    `SELECT 1 FROM app_sessions
     WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()
       AND app_pin_verified_until > now()`,
    [hashToken(token)],
  );
  return result.rows.length > 0;
}

function deriveKey(password: string, salt: Buffer): Promise<Buffer> {
  return new Promise((resolve, reject) => {
    nodeScrypt(password, salt, PASSWORD_HASH_BYTES, SCRYPT_OPTIONS, (error, derived) => {
      if (error) {
        reject(error);
        return;
      }
      resolve(derived);
    });
  });
}

async function hashPassword(password: string): Promise<string> {
  const salt = randomBytes(16);
  const derived = await deriveKey(password, salt);
  return `scrypt$${SCRYPT_OPTIONS.N}$${SCRYPT_OPTIONS.r}$${SCRYPT_OPTIONS.p}$${salt.toString("base64url")}$${derived.toString("base64url")}`;
}

async function verifyPassword(password: string, encoded: string): Promise<boolean> {
  const [algorithm, n, r, p, saltValue, hashValue, extra] = encoded.split("$");
  if (
    algorithm !== "scrypt" ||
    n !== String(SCRYPT_OPTIONS.N) ||
    r !== String(SCRYPT_OPTIONS.r) ||
    p !== String(SCRYPT_OPTIONS.p) ||
    !saltValue ||
    !hashValue ||
    extra !== undefined
  ) {
    return false;
  }

  let salt: Buffer;
  let expected: Buffer;
  try {
    salt = Buffer.from(saltValue, "base64url");
    expected = Buffer.from(hashValue, "base64url");
  } catch {
    return false;
  }
  if (salt.length !== 16 || expected.length !== PASSWORD_HASH_BYTES) return false;

  const actual = await deriveKey(password, salt);
  return timingSafeEqual(actual, expected);
}

const dummyPasswordHash = hashPassword(randomBytes(32).toString("hex"));

function databaseRequired(database: Pool | undefined): asserts database is Pool {
  if (!database) {
    throw new ApiError(503, "SERVICE_UNAVAILABLE", "Account services are not configured.");
  }
}

async function authenticatedAccountUserId(request: Request, database: Pool | undefined): Promise<string> {
  const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
  const memorySession = token ? inMemorySessions.get(token) : undefined;
  const userId = database
    ? await resolveSessionUserId(database, token)
    : memorySession && memorySession.expiresAt > Date.now() ? memorySession.userId : null;
  if (!userId) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to manage account security.");
  return userId;
}

function publicUser(user: PublicUser) {
  return {
    id: user.id,
    ...(user.email ? { email: user.email } : {}),
    ...(user.phone ? { phone: user.phone } : {}),
    username: user.username,
    displayName: user.displayName,
    avatar: user.avatar || "/avatars/boy.png",
    ...(user.avatarConfig ? { avatarConfig: user.avatarConfig } : {}),
    bio: user.bio || "Hey there! I am using ConnectSphere.",
    ...(user.statusText ? { statusText: user.statusText } : {}),
    profilePhotoProtection: user.profilePhotoProtection || "nobody",
    ...(typeof user.readReceiptsEnabled === "boolean"
      ? { readReceiptsEnabled: user.readReceiptsEnabled }
      : {}),
  };
}

function sessionCookieSameSite(request: Request, secureCookies: boolean): "strict" | "none" {
  const origin = request.get("origin");
  return secureCookies && origin && NATIVE_WEBVIEW_ORIGINS.has(origin) ? "none" : "strict";
}

function setSessionCookie(request: Request, response: Response, token: string, secureCookies: boolean) {
  response.cookie(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    secure: secureCookies,
    sameSite: sessionCookieSameSite(request, secureCookies),
    path: "/",
    maxAge: SESSION_TTL_MS,
  });
}

function clearSessionCookie(request: Request, response: Response, secureCookies: boolean) {
  response.clearCookie(SESSION_COOKIE_NAME, {
    httpOnly: true,
    secure: secureCookies,
    sameSite: sessionCookieSameSite(request, secureCookies),
    path: "/",
  });
}

function sessionRateLimit(logger: AppLogger) {
  return rateLimit({
    windowMs: 15 * 60 * 1000,
    limit: 10,
    standardHeaders: "draft-8",
    legacyHeaders: false,
    handler: (request, response) => {
      logger.warn({ requestId: response.locals.requestId, route: request.path }, "Authentication rate limit exceeded");
      response.status(429).json({
        error: {
          code: "RATE_LIMITED",
          message: "Too many account requests. Try again later.",
          requestId: response.locals.requestId,
        },
      });
    },
  });
}

function validationError() {
  return new ApiError(400, "INVALID_REQUEST", "The account details are invalid.");
}

async function createSession(
  client: PoolClient,
  userId: string,
) {
  const token = randomBytes(32).toString("base64url");
  const expiresAt = new Date(Date.now() + SESSION_TTL_MS);
  await client.query(
    "INSERT INTO app_sessions (user_id, token_hash, expires_at) VALUES ($1, $2, $3)",
    [userId, hashToken(token), expiresAt],
  );
  return token;
}

export function createAuthRouter(
  database: Pool | undefined,
  logger: AppLogger,
  secureCookies: boolean,
) {
  const router = Router();
  const limiter = sessionRateLimit(logger);

  // 1. WhatsApp-style: Send OTP to Mobile Number via SMS Horizon API
  router.post("/send-otp", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = sendOtpSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, "INVALID_PHONE_NUMBER", "Please enter a valid phone number.");
    }

    const { phone } = parsed.data;
    const cleanPhone = normalizePhoneNumber(phone);
    if (cleanPhone.length < 10) {
      throw new ApiError(400, "INVALID_PHONE_NUMBER", "Phone number must have at least 10 digits.");
    }

    // Rate-limiting / resend cooldown protection (45s)
    if (database && process.env.NODE_ENV !== "test") {
      const recentRes = await database.query<{ created_at: Date }>(
        `SELECT created_at FROM app_otps
         WHERE phone = $1 AND verified = false AND created_at > now() - interval '45 seconds'
         ORDER BY created_at DESC LIMIT 1`,
        [cleanPhone],
      );
      if (recentRes.rows.length > 0) {
        throw new ApiError(429, "RATE_LIMITED", "Please wait before requesting another verification code.");
      }
    }

    // Invalidate previous pending OTPs for this phone number
    if (database) {
      await database.query(
        "DELETE FROM app_otps WHERE phone = $1 AND verified = false",
        [cleanPhone],
      );
    } else {
      inMemoryOtps.delete(cleanPhone);
    }

    // Generate 6-digit random code
    const otp = randomInt(100_000, 1_000_000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60 * 1000); // 5 min expiry

    // Save in DB or in-memory
    if (database) {
      await database.query(
        "INSERT INTO app_otps (phone, otp_hash, expires_at) VALUES ($1, $2, $3)",
        [cleanPhone, hashToken(otp).toString("hex"), expiresAt],
      );
    } else {
      inMemoryOtps.set(cleanPhone, { otp, expiresAt: expiresAt.getTime(), verified: false });
    }

    // Real production SMS dispatch via SMS Horizon
    const smsResult = await sendSmsOtp(cleanPhone, otp, logger);
    if (!smsResult.success) {
      if (database) {
        await database.query(
          "DELETE FROM app_otps WHERE phone = $1 AND otp_hash = $2 AND verified = false",
          [cleanPhone, hashToken(otp).toString("hex")],
        );
      } else {
        inMemoryOtps.delete(cleanPhone);
      }
      throw new ApiError(
        502,
        "SMS_DISPATCH_FAILED",
        smsResult.error || "Failed to dispatch SMS to your phone number. Please verify your mobile number.",
      );
    }

    response.status(200).json({
      success: true,
      message: "6-digit verification code sent to your mobile number.",
      phone: cleanPhone,
      smsDispatched: true,
      ...(smsResult.msgId ? { msgId: smsResult.msgId } : {}),
      ...(smsResult.carrierStatus ? { carrierStatus: smsResult.carrierStatus } : {}),
      ...(process.env.NODE_ENV === "test" ? { devOtp: otp } : {}),
    });
  });

  // 2. WhatsApp-style: Verify 6-digit OTP & Issue Session
  router.post("/verify-otp", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = verifyOtpSchema.safeParse(request.body);
    if (!parsed.success) {
      throw new ApiError(400, "INVALID_OTP", "Enter a valid 6-digit verification code.");
    }

    const { phone, otp } = parsed.data;
    const cleanPhone = normalizePhoneNumber(phone);
    let otpValid = false;

    // Check DB first
    if (database) {
      const otpHash = hashToken(otp).toString("hex");
      const res = await database.query(
        `UPDATE app_otps
         SET verified = true
         WHERE id = (
           SELECT id FROM app_otps
           WHERE phone = $1 AND otp_hash = $2 AND expires_at > now() AND verified = false
           ORDER BY created_at DESC
           LIMIT 1
           FOR UPDATE SKIP LOCKED
         )
         RETURNING id`,
        [cleanPhone, otpHash],
      );
      otpValid = res.rows.length > 0;
    }

    if (!database) {
      const memOtp = inMemoryOtps.get(cleanPhone);
      if (memOtp && memOtp.otp === otp && memOtp.expiresAt > Date.now() && !memOtp.verified) {
        otpValid = true;
        memOtp.verified = true;
      }
    }

    if (!otpValid) {
      throw new ApiError(400, "INVALID_OTP", "The verification code is invalid or has expired.");
    }

    // Find or create account
    let user: PublicUser;
    let isNewUser = false;

    if (database) {
      try {
        const userRes = await database.query<PublicUser>(
          `SELECT id, phone, email, username, display_name AS "displayName", avatar, bio,
                  status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                  read_receipts_enabled AS "readReceiptsEnabled"
           FROM app_users
           WHERE phone = $1`,
          [cleanPhone],
        );
        if (userRes.rows[0]) {
          user = userRes.rows[0];
        } else {
          isNewUser = true;
          const defaultUsername = `user_${cleanPhone.slice(-4)}_${randomUUID().slice(0, 4)}`;
          const inserted = await database.query<PublicUser>(
            `INSERT INTO app_users (phone, username, display_name, avatar, bio)
             VALUES ($1, $2, $3, $4, $5)
             RETURNING id, phone, email, username, display_name AS "displayName", avatar, bio,
                       status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                       read_receipts_enabled AS "readReceiptsEnabled"`,
            [
              cleanPhone,
              defaultUsername,
              `+91 ${cleanPhone.slice(-10)}`,
              "/avatars/boy.png",
              "Hey there! I am using ConnectSphere.",
            ],
          );
          user = inserted.rows[0]!;
        }

        const client = await database.connect();
        try {
          const token = await createSession(client, user.id);
          setSessionCookie(request, response, token, secureCookies);
        } finally {
          client.release();
        }
      } catch (err) {
        logger.error({ errorName: err instanceof Error ? err.name : "UnknownError" }, "Failed to verify OTP account");
        throw new ApiError(503, "ACCOUNT_SERVICE_UNAVAILABLE", "Could not complete sign-in. Please try again.");
      }
    } else {
      isNewUser = !inMemoryUsers.has(cleanPhone);
      if (isNewUser) {
        user = {
          id: `usr_${Date.now()}`,
          phone: cleanPhone,
          username: `user_${cleanPhone.slice(-4)}`,
          displayName: `+91 ${cleanPhone.slice(-10)}`,
          avatar: "/avatars/boy.png",
          bio: "Hey there! I am using ConnectSphere.",
        };
        inMemoryUsers.set(cleanPhone, user);
      } else {
        user = inMemoryUsers.get(cleanPhone)!;
      }
      const token = randomBytes(32).toString("base64url");
      inMemorySessions.set(token, { userId: user.id, expiresAt: Date.now() + SESSION_TTL_MS });
      setSessionCookie(request, response, token, secureCookies);
    }

    response.status(200).json({
      success: true,
      user: { ...publicUser(user), isVerified: true },
      isNewUser,
    });
  });

  // 3. WhatsApp-style: Profile Info Setup (Name, Avatar, About)
  router.post("/profile", async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = updateProfileSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const { displayName, username, avatar, avatarConfig, bio, statusText, profilePhotoProtection } = parsed.data;

    if (database && token) {
      try {
        const sessionRes = await database.query<{ user_id: string }>(
          "SELECT user_id FROM app_sessions WHERE token_hash = $1 AND revoked_at IS NULL AND expires_at > now()",
          [hashToken(token)],
        );
        const userId = sessionRes.rows[0]?.user_id;
        if (!userId) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to update profile.");

        const updateRes = await database.query<PublicUser>(
          `UPDATE app_users
           SET display_name = COALESCE($1, display_name),
               username = COALESCE($2, username),
               avatar = COALESCE($3, avatar),
               bio = COALESCE($4, bio),
               status_text = COALESCE($5, status_text),
               profile_photo_protection = COALESCE($6, profile_photo_protection),
               avatar_config = COALESCE($7::jsonb, avatar_config),
               updated_at = now()
           WHERE id = $8
           RETURNING id, phone, email, username, display_name AS "displayName", avatar, avatar_config AS "avatarConfig", bio,
                     status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                     read_receipts_enabled AS "readReceiptsEnabled"`,
          [displayName || null, username || null, avatar || null, bio || null, statusText || null, profilePhotoProtection || null, avatarConfig ? JSON.stringify(avatarConfig) : null, userId],
        );

        if (updateRes.rows[0]) {
          response.status(200).json({ success: true, user: publicUser(updateRes.rows[0]) });
          return;
        }
      } catch (err) {
        if (isUniqueViolation(err)) {
          throw new ApiError(409, "USERNAME_TAKEN", "This username is already taken.");
        }
        if (err instanceof ApiError) throw err;
        logger.error({ errorName: err instanceof Error ? err.name : "UnknownError" }, "Failed to update user profile");
        throw new ApiError(503, "PROFILE_SERVICE_UNAVAILABLE", "Could not update your profile. Please try again.");
      }
    }

    // In-memory fallback
    if (token && inMemorySessions.has(token)) {
      const sess = inMemorySessions.get(token)!;
      if (username) {
        const cleanUser = username.trim().toLowerCase().replace(/^@/, "");
        for (const candidate of inMemoryUsers.values()) {
          if (candidate.id !== sess.userId && candidate.username.toLowerCase() === cleanUser) {
            throw new ApiError(409, "USERNAME_TAKEN", "This username is already taken.");
          }
        }
      }
      for (const [phone, u] of inMemoryUsers.entries()) {
        if (u.id === sess.userId) {
          if (displayName) u.displayName = displayName;
          if (username) u.username = username.trim().replace(/^@/, "");
          if (avatar) u.avatar = avatar;
          if (avatarConfig) u.avatarConfig = avatarConfig;
          if (bio) u.bio = bio;
          if (statusText) u.statusText = statusText;
          if (profilePhotoProtection) u.profilePhotoProtection = profilePhotoProtection;
          inMemoryUsers.set(phone, u);
          response.status(200).json({ success: true, user: publicUser(u) });
          return;
        }
      }
    }

    throw new ApiError(401, "UNAUTHENTICATED", "Sign in to update profile.");
  });

  router.patch("/privacy-settings", async (request, response) => {
    const parsed = z.object({ readReceiptsEnabled: z.boolean() }).strict().safeParse(request.body);
    if (!parsed.success) throw validationError();
    databaseRequired(database);

    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    const userId = await resolveSessionUserId(database, token);
    if (!userId) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to update privacy settings.");

    const result = await database.query<PublicUser>(
      `UPDATE app_users
       SET read_receipts_enabled = $1, updated_at = now()
       WHERE id = $2
       RETURNING id, email, phone, username, display_name AS "displayName", avatar, bio,
                 status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                 read_receipts_enabled AS "readReceiptsEnabled"`,
      [parsed.data.readReceiptsEnabled, userId],
    );
    const user = result.rows[0];
    if (!user) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to update privacy settings.");
    response.status(200).json({ user: publicUser(user) });
  });

  // 4. Standard Registration (Email & Password)
  router.post("/register", limiter, async (request, response) => {
    databaseRequired(database);
    const parsed = registrationSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    const { email, username, displayName, password, avatar, avatarConfig } = parsed.data;
    const baseUsername = email.split("@")[0]!.toLowerCase().replace(/[^a-z0-9_]/g, "_").slice(0, 20);
    const finalUsername = (username && username.trim()) || `${baseUsername || "user"}_${randomInt(1000, 9999)}`;
    const finalDisplayName = (displayName && displayName.trim()) || finalUsername;
    const finalAvatar = avatar || "/avatars/boy.png";
    const passwordHash = await hashPassword(password);

    const client = await database.connect();
    try {
      await client.query("BEGIN");
      const inserted = await client.query<PublicUser>(
        `INSERT INTO app_users (email, username, display_name, password_hash, avatar, bio, avatar_config)
         VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb)
         RETURNING id, email, username, display_name AS "displayName", avatar, avatar_config AS "avatarConfig", bio, status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                   read_receipts_enabled AS "readReceiptsEnabled"`,
        [email, finalUsername, finalDisplayName, passwordHash, finalAvatar, "Hey there! I am using ConnectSphere.", avatarConfig ? JSON.stringify(avatarConfig) : null],
      );
      const user = inserted.rows[0];
      if (!user) throw new Error("User insert returned no row.");
      const token = await createSession(client, user.id);
      await client.query("COMMIT");
      setSessionCookie(request, response, token, secureCookies);
      response.status(201).json({ user: publicUser(user) });
    } catch (error) {
      await client.query("ROLLBACK");
      if (isUsernameUniqueViolation(error)) {
        throw new ApiError(409, "USERNAME_TAKEN", "This username is already taken. Try another.");
      }
      if (isUniqueViolation(error)) {
        throw new ApiError(409, "ACCOUNT_ALREADY_EXISTS", "An account with those details already exists.");
      }
      throw error;
    } finally {
      client.release();
    }
  });

  // 5. Standard Login (Email & Password)
  router.post("/login", limiter, async (request, response) => {
    databaseRequired(database);
    const parsed = loginSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    const { email, password } = parsed.data;

    const result = await database.query<PublicUser & StoredPassword>(
      `SELECT id, email, username, display_name AS "displayName", avatar, avatar_config AS "avatarConfig", bio, status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
              read_receipts_enabled AS "readReceiptsEnabled", password_hash
       FROM app_users
       WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($1)`,
      [email],
    );
    const stored = result.rows[0];
    const expectedHash = stored?.password_hash ?? await dummyPasswordHash;
    const passwordMatches = await verifyPassword(password, expectedHash);
    if (!stored || !passwordMatches) {
      throw new ApiError(401, "INVALID_CREDENTIALS", "Email or password is incorrect.");
    }

    const client = await database.connect();
    let token: string;
    try {
      await client.query("BEGIN");
      token = await createSession(client, stored.id);
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    setSessionCookie(request, response, token, secureCookies);
    response.status(200).json({ user: publicUser(stored) });
  });

  // 5.1 Forgot Password (Generate Verification Code & Dispatch via Brevo)
  router.post("/forgot-password", limiter, async (request, response) => {
    databaseRequired(database);
    const parsed = forgotPasswordSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    const { email } = parsed.data;

    const userRes = await database.query<{
      id: string;
      email: string;
      display_name: string | null;
      username: string | null;
    }>(
      `SELECT id, email, display_name, username
       FROM app_users
       WHERE LOWER(email) = LOWER($1)`,
      [email],
    );
    if (!userRes.rows[0]) {
      throw new ApiError(404, "USER_NOT_FOUND", "No account registered with this email address.");
    }

    const matchedUser = userRes.rows[0];
    const code = randomInt(100_000, 1_000_000).toString();
    resetCodesStore.set(email.toLowerCase(), {
      code,
      expiresAt: Date.now() + 15 * 60 * 1000,
    });

    const emailResult = await sendPasswordResetEmail({
      toEmail: matchedUser.email,
      recipientName: matchedUser.display_name || matchedUser.username || "ConnectSphere User",
      resetCode: code,
      logger,
    });

    if (!emailResult.success && process.env.NODE_ENV !== "test") {
      logger.error({ error: emailResult.error, toEmail: matchedUser.email }, "Brevo password reset dispatch failed");
      throw new ApiError(502, "EMAIL_DISPATCH_FAILED", `Could not send verification email to ${matchedUser.email}. ${emailResult.error || "Please try again later."}`);
    }

    response.status(200).json({
      success: true,
      message: `A 6-digit verification code has been dispatched to ${matchedUser.email}.`,
      brevoMessageId: emailResult.messageId,
    });
  });

  router.post("/verify-reset-code", limiter, async (request, response) => {
    databaseRequired(database);
    const parsed = verifyResetCodeSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    assertValidResetCode(parsed.data.email, parsed.data.code);
    response.status(200).json({ success: true });
  });

  // 5.2 Reset Password (Verify Code & Update Password)
  router.post("/reset-password", limiter, async (request, response) => {
    databaseRequired(database);
    const parsed = resetPasswordSchema.safeParse(request.body);
    if (!parsed.success) throw validationError();

    const { email, code, newPassword } = parsed.data;

    assertValidResetCode(email, code);

    const passwordHash = await hashPassword(newPassword);

    const client = await database.connect();
    let updatedUser: PublicUser;
    let token: string;
    try {
      await client.query("BEGIN");
      const updated = await client.query<PublicUser>(
        `UPDATE app_users
         SET password_hash = $1, updated_at = now()
         WHERE LOWER(email) = LOWER($2)
         RETURNING id, email, username, display_name AS "displayName", avatar, bio, status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection",
                   read_receipts_enabled AS "readReceiptsEnabled"`,
        [passwordHash, email],
      );
      if (!updated.rows[0]) {
        throw new ApiError(404, "USER_NOT_FOUND", "Account not found.");
      }
      updatedUser = updated.rows[0];
      token = await createSession(client, updatedUser.id);
      await client.query("COMMIT");
      resetCodesStore.delete(email.toLowerCase());
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }

    setSessionCookie(request, response, token, secureCookies);
    response.status(200).json({
      success: true,
      user: publicUser(updatedUser),
      message: "Password reset successfully. You are now logged in.",
    });
  });

  // 6. Current User Me
  router.get("/me", async (request, response) => {
    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue.");
    }

    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    let user: PublicUser | undefined;
    if (database) {
      const result = await database.query<PublicUser>(
        `SELECT u.id, u.email, u.phone, u.username, u.display_name AS "displayName", u.avatar, u.avatar_config AS "avatarConfig", u.bio,
                u.status_text AS "statusText", u.profile_photo_protection AS "profilePhotoProtection",
                u.read_receipts_enabled AS "readReceiptsEnabled"
         FROM app_sessions s
         JOIN app_users u ON u.id = s.user_id
         WHERE s.token_hash = $1
           AND s.revoked_at IS NULL
           AND s.expires_at > now()`,
        [hashToken(token)],
      );
      user = result.rows[0];
    } else {
      const session = inMemorySessions.get(token);
      if (session && session.expiresAt > Date.now()) {
        user = Array.from(inMemoryUsers.values()).find((candidate) => candidate.id === session.userId);
      }
    }
    if (!user) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to continue.");
    response.status(200).json({ user: publicUser(user) });
  });

  // 7. Logout
  router.post("/logout", async (request, response) => {
    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (database && token && /^[A-Za-z0-9_-]{43}$/.test(token)) {
      await database.query(
        "UPDATE app_sessions SET revoked_at = now() WHERE token_hash = $1 AND revoked_at IS NULL",
        [hashToken(token)],
      );
    } else if (process.env.NODE_ENV !== "test" && !database) {
      clearSessionCookie(request, response, secureCookies);
      throw new ApiError(503, "SERVICE_UNAVAILABLE", "Account services are not configured.");
    }
    if (token) {
      inMemorySessions.delete(token);
      inMemoryAppPinVerifiedSessions.delete(token);
    }
    clearSessionCookie(request, response, secureCookies);
    response.status(204).end();
  });

  router.get("/app-pin", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const sessionToken = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (database) {
      if (!sessionToken || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) {
        throw new ApiError(401, "UNAUTHENTICATED", "Sign in to manage account security.");
      }
      const result = await database.query<{
        user_id: string;
        has_pin: boolean;
        app_pin_verified_until: Date | string | null;
      }>(
        `SELECT account.id AS user_id,
                account.app_pin_hash IS NOT NULL AS has_pin,
                session.app_pin_verified_until
         FROM app_sessions session
         JOIN app_users account ON account.id = session.user_id
         WHERE session.token_hash = $1
           AND session.revoked_at IS NULL
           AND session.expires_at > now()`,
        [hashToken(sessionToken)],
      );
      const row = result.rows[0];
      if (!row) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to manage account security.");
      const verifiedUntil = row.app_pin_verified_until
        ? new Date(row.app_pin_verified_until)
        : null;
      response.status(200).json({
        userId: row.user_id,
        hasPin: row.has_pin,
        ...(verifiedUntil && verifiedUntil.getTime() > Date.now()
          ? { expiresAt: verifiedUntil.toISOString() }
          : {}),
      });
      return;
    }

    const userId = await authenticatedAccountUserId(request, database);
    const verifiedUntil = sessionToken ? inMemoryAppPinVerifiedSessions.get(sessionToken) : undefined;
    response.status(200).json({
      userId,
      hasPin: inMemoryAppPinHashes.has(userId),
      ...(verifiedUntil && verifiedUntil > Date.now()
        ? { expiresAt: new Date(verifiedUntil).toISOString() }
        : {}),
    });
  });

  router.post("/app-pin/verify", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = appPinSchema.safeParse(request.body);
    if (!parsed.success) throw new ApiError(400, "INVALID_PIN", "Enter a valid 4-digit PIN.");

    if (!database) {
      const userId = await authenticatedAccountUserId(request, database);
      const sessionToken = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
      const record = inMemoryAppPinFailures.get(userId) ?? { attempts: 0, lockedUntil: 0 };
      if (record.lockedUntil > Date.now()) {
        throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
      }
      const encoded = inMemoryAppPinHashes.get(userId);
      if (!encoded) throw new ApiError(400, "APP_PIN_NOT_SET", "Set an app PIN before unlocking.");
      if (!(await verifyPassword(parsed.data.pin, encoded))) {
        record.attempts += 1;
        if (record.attempts >= 5) {
          record.attempts = 0;
          record.lockedUntil = Date.now() + 30_000;
        }
        inMemoryAppPinFailures.set(userId, record);
        throw new ApiError(record.lockedUntil ? 429 : 401, "INVALID_PIN", "The PIN is incorrect.");
      }
      inMemoryAppPinFailures.delete(userId);
      const verifiedUntil = Date.now() + 5 * 60_000;
      if (sessionToken) inMemoryAppPinVerifiedSessions.set(sessionToken, verifiedUntil);
      response.status(200).json({ verified: true, expiresAt: new Date(verifiedUntil).toISOString() });
      return;
    }

    const sessionToken = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!sessionToken || !/^[A-Za-z0-9_-]{43}$/.test(sessionToken)) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in to unlock protected chats.");
    }

    let outcome: "verified" | "invalid" | "cooldown" | "unset" | "unauthenticated" = "invalid";
    let verifiedUntil: string | null = null;
    const result = await database.query<{
      user_id: string;
      app_pin_hash: string | null;
      app_pin_failed_attempts: number;
      app_pin_locked_until: Date | string | null;
    }>(
      `SELECT account.id AS user_id, account.app_pin_hash,
              account.app_pin_failed_attempts, account.app_pin_locked_until
       FROM app_sessions session
       JOIN app_users account ON account.id = session.user_id
       WHERE session.token_hash = $1
         AND session.revoked_at IS NULL
         AND session.expires_at > now()`,
      [hashToken(sessionToken)],
    );
    const record = result.rows[0];
    if (!record) {
      outcome = "unauthenticated";
    } else if (!record.app_pin_hash) {
      outcome = "unset";
    } else if (record.app_pin_locked_until && new Date(record.app_pin_locked_until).getTime() > Date.now()) {
      outcome = "cooldown";
    } else if (await verifyPassword(parsed.data.pin, record.app_pin_hash)) {
      const grant = await database.query<{ app_pin_verified_until: Date | string }>(
        `WITH verified_user AS (
           UPDATE app_users
           SET app_pin_failed_attempts = 0, app_pin_locked_until = NULL
           WHERE id = $1
             AND app_pin_hash = $2
             AND (app_pin_locked_until IS NULL OR app_pin_locked_until <= now())
           RETURNING id
         )
         UPDATE app_sessions
         SET app_pin_verified_until = now() + interval '5 minutes'
         FROM verified_user
         WHERE token_hash = $3 AND revoked_at IS NULL AND expires_at > now()
         RETURNING app_sessions.app_pin_verified_until`,
        [record.user_id, record.app_pin_hash, hashToken(sessionToken)],
      );
      outcome = grant.rowCount === 1 ? "verified" : "invalid";
      const expiresAt = grant.rows[0]?.app_pin_verified_until;
      if (expiresAt) verifiedUntil = new Date(expiresAt).toISOString();
    } else {
      const failedAttempt = await database.query<{ is_cooling_down: boolean }>(
        `UPDATE app_users
         SET app_pin_failed_attempts = CASE
               WHEN app_pin_locked_until > now() THEN app_pin_failed_attempts
               ELSE app_pin_failed_attempts + 1
             END,
             app_pin_locked_until = CASE
               WHEN app_pin_locked_until > now() THEN app_pin_locked_until
               WHEN app_pin_failed_attempts + 1 >= 5 THEN now() + interval '30 seconds'
               ELSE NULL
             END
         WHERE id = $1 AND app_pin_hash = $2
         RETURNING app_pin_locked_until > now() AS is_cooling_down`,
        [record.user_id, record.app_pin_hash],
      );
      outcome = failedAttempt.rows[0]?.is_cooling_down ? "cooldown" : "invalid";
    }
    if (outcome === "unauthenticated") {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in to unlock protected chats.");
    }
    if (outcome === "cooldown") {
      throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
    }
    if (outcome === "unset") throw new ApiError(400, "APP_PIN_NOT_SET", "Set an app PIN before unlocking.");
    if (outcome === "invalid") throw new ApiError(401, "INVALID_PIN", "The PIN is incorrect.");
    if (!verifiedUntil) throw new ApiError(500, "PIN_GRANT_FAILED", "Could not confirm the app PIN grant.");
    response.status(200).json({ verified: true, expiresAt: verifiedUntil });
  });

  router.put("/app-pin", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = updateAppPinSchema.safeParse(request.body);
    if (!parsed.success) throw new ApiError(400, "INVALID_PIN", "Enter a valid 4-digit PIN.");
    const userId = await authenticatedAccountUserId(request, database);

    if (!database) {
      const previousHash = inMemoryAppPinHashes.get(userId);
      const attempts = inMemoryAppPinFailures.get(userId) ?? { attempts: 0, lockedUntil: 0 };
      if (attempts.lockedUntil > Date.now()) {
        throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
      }
      if (previousHash && (!parsed.data.currentPin || !(await verifyPassword(parsed.data.currentPin, previousHash)))) {
        attempts.attempts += 1;
        if (attempts.attempts >= 5) {
          attempts.attempts = 0;
          attempts.lockedUntil = Date.now() + 30_000;
        }
        inMemoryAppPinFailures.set(userId, attempts);
        throw new ApiError(attempts.lockedUntil ? 429 : 401, "INVALID_PIN", "Enter your current PIN to change it.");
      }
      inMemoryAppPinHashes.set(userId, await hashPassword(parsed.data.newPin));
      inMemoryAppPinFailures.delete(userId);
      response.status(200).json({ hasPin: true });
      return;
    }

    const client = await database.connect();
    let invalidCurrentPin = false;
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        app_pin_hash: string | null;
        app_pin_failed_attempts: number;
        app_pin_locked_until: Date | string | null;
      }>(
        `SELECT app_pin_hash, app_pin_failed_attempts, app_pin_locked_until
         FROM app_users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const record = result.rows[0];
      if (!record) throw new ApiError(401, "UNAUTHENTICATED", "Sign in to manage account security.");
      if (record.app_pin_locked_until && new Date(record.app_pin_locked_until).getTime() > Date.now()) {
        throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
      }
      if (record.app_pin_hash && (
        !parsed.data.currentPin ||
        !(await verifyPassword(parsed.data.currentPin, record.app_pin_hash))
      )) {
        const attempts = record.app_pin_failed_attempts + 1;
        await client.query(
          `UPDATE app_users
           SET app_pin_failed_attempts = $1,
               app_pin_locked_until = CASE WHEN $1 >= 5 THEN now() + interval '30 seconds' ELSE NULL END
           WHERE id = $2`,
          [attempts, userId],
        );
        invalidCurrentPin = true;
      } else {
        const pinHash = await hashPassword(parsed.data.newPin);
        await client.query(
          `UPDATE app_users
           SET app_pin_hash = $1, app_pin_failed_attempts = 0, app_pin_locked_until = NULL
           WHERE id = $2`,
          [pinHash, userId],
        );
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (invalidCurrentPin) throw new ApiError(401, "INVALID_PIN", "Enter your current PIN to change it.");
    response.status(200).json({ hasPin: true });
  });

  router.delete("/app-pin", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = appPinSchema.safeParse(request.body);
    if (!parsed.success) throw new ApiError(400, "INVALID_PIN", "Enter your current 4-digit PIN.");
    const userId = await authenticatedAccountUserId(request, database);
    if (!database) {
      const existingHash = inMemoryAppPinHashes.get(userId);
      const attempts = inMemoryAppPinFailures.get(userId) ?? { attempts: 0, lockedUntil: 0 };
      if (attempts.lockedUntil > Date.now()) {
        throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
      }
      if (!existingHash) {
        throw new ApiError(401, "INVALID_PIN", "Enter your current PIN to remove it.");
      }
      if (!(await verifyPassword(parsed.data.pin, existingHash))) {
        attempts.attempts += 1;
        if (attempts.attempts >= 5) {
          attempts.attempts = 0;
          attempts.lockedUntil = Date.now() + 30_000;
        }
        inMemoryAppPinFailures.set(userId, attempts);
        throw new ApiError(attempts.lockedUntil ? 429 : 401, "INVALID_PIN", "Enter your current PIN to remove it.");
      }
      inMemoryAppPinHashes.delete(userId);
      inMemoryAppPinFailures.delete(userId);
      response.status(200).json({ hasPin: false });
      return;
    }

    const client = await database.connect();
    let outcome: "removed" | "invalid" | "cooldown" | "unset" = "invalid";
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        app_pin_hash: string | null;
        app_pin_failed_attempts: number;
        app_pin_locked_until: Date | string | null;
      }>(
        `SELECT app_pin_hash, app_pin_failed_attempts, app_pin_locked_until
         FROM app_users WHERE id = $1 FOR UPDATE`,
        [userId],
      );
      const record = result.rows[0];
      if (!record?.app_pin_hash) {
        outcome = "unset";
      } else if (record.app_pin_locked_until && new Date(record.app_pin_locked_until).getTime() > Date.now()) {
        outcome = "cooldown";
      } else if (await verifyPassword(parsed.data.pin, record.app_pin_hash)) {
        await client.query(
          `UPDATE app_users
           SET app_pin_hash = NULL, app_pin_failed_attempts = 0, app_pin_locked_until = NULL
           WHERE id = $1`,
          [userId],
        );
        outcome = "removed";
      } else {
        const attempts = record.app_pin_failed_attempts + 1;
        await client.query(
          `UPDATE app_users
           SET app_pin_failed_attempts = $1,
               app_pin_locked_until = CASE WHEN $1 >= 5 THEN now() + interval '30 seconds' ELSE NULL END
           WHERE id = $2`,
          [attempts, userId],
        );
        outcome = attempts >= 5 ? "cooldown" : "invalid";
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (outcome === "cooldown") {
      throw new ApiError(429, "PIN_COOLDOWN", "Too many incorrect PIN attempts. Try again in 30 seconds.");
    }
    if (outcome !== "removed") throw new ApiError(401, "INVALID_PIN", "Enter your current PIN to remove it.");
    response.status(200).json({ hasPin: false });
  });

  router.post("/account/delete-otp", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    if (!deleteAccountOtpSchema.safeParse(request.body).success) {
      throw new ApiError(400, "INVALID_REQUEST", "Request a valid account deletion code.");
    }
    const userId = await authenticatedAccountUserId(request, database);
    let phone: string | undefined;
    if (database) {
      const result = await database.query<{ phone: string | null }>(
        "SELECT phone FROM app_users WHERE id = $1",
        [userId],
      );
      phone = result.rows[0]?.phone ?? undefined;
      if (phone) {
        const recent = await database.query(
          `SELECT 1 FROM app_account_deletion_otps
           WHERE user_id = $1 AND created_at > now() - interval '45 seconds'
           LIMIT 1`,
          [userId],
        );
        if (recent.rows.length > 0) {
          throw new ApiError(429, "RATE_LIMITED", "Wait before requesting another deletion code.");
        }
      }
    } else {
      phone = Array.from(inMemoryUsers.values()).find((user) => user.id === userId)?.phone ?? undefined;
      const previous = inMemoryAccountDeletionOtps.get(userId);
      if (previous && previous.createdAt + 45_000 > Date.now()) {
        throw new ApiError(429, "RATE_LIMITED", "Wait before requesting another deletion code.");
      }
    }
    if (!phone) throw new ApiError(400, "PHONE_REQUIRED", "Add and verify a phone number before deleting your account.");

    const otp = randomInt(100_000, 1_000_000).toString();
    const expiresAt = new Date(Date.now() + 5 * 60_000);
    if (database) {
      await database.query(
        `INSERT INTO app_account_deletion_otps (user_id, otp_hash, expires_at)
         VALUES ($1, $2, $3)`,
        [userId, hashToken(otp).toString("hex"), expiresAt],
      );
    } else {
      inMemoryAccountDeletionOtps.set(userId, {
        otpHash: hashToken(otp).toString("hex"),
        expiresAt: expiresAt.getTime(),
        createdAt: Date.now(),
        attempts: 0,
      });
    }
    const sent = await sendSmsOtp(phone, otp, logger);
    if (!sent.success) {
      if (database) {
        await database.query(
          "DELETE FROM app_account_deletion_otps WHERE user_id = $1 AND otp_hash = $2",
          [userId, hashToken(otp).toString("hex")],
        );
      } else {
        inMemoryAccountDeletionOtps.delete(userId);
      }
      throw new ApiError(502, "SMS_DISPATCH_FAILED", sent.error || "Could not send the deletion code.");
    }
    response.status(200).json({
      sent: true,
      ...(process.env.NODE_ENV === "test" ? { devOtp: otp } : {}),
    });
  });

  router.post("/account/delete-otp/verify", limiter, async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const parsed = deleteAccountOtpVerifySchema.safeParse(request.body);
    if (!parsed.success) throw new ApiError(400, "INVALID_OTP", "Enter the 6-digit deletion code.");
    const userId = await authenticatedAccountUserId(request, database);

    if (!database) {
      const record = inMemoryAccountDeletionOtps.get(userId);
      if (!record || record.expiresAt <= Date.now()) {
        throw new ApiError(400, "OTP_EXPIRED", "The deletion code expired. Request a new one.");
      }
      if (record.attempts >= 5) throw new ApiError(429, "RATE_LIMITED", "Too many incorrect codes. Request a new one.");
      if (!tokenMatches(hashToken(parsed.data.otp).toString("hex"), record.otpHash)) {
        record.attempts += 1;
        throw new ApiError(400, "INVALID_OTP", "The deletion code is incorrect.");
      }
      record.verifiedAt = Date.now();
      response.status(200).json({ verified: true });
      return;
    }

    const client = await database.connect();
    let outcome: "verified" | "invalid" | "expired" | "limited" = "invalid";
    try {
      await client.query("BEGIN");
      const result = await client.query<{
        id: string;
        otp_hash: string;
        expires_at: Date | string;
        attempts: number;
      }>(
        `SELECT id, otp_hash, expires_at, attempts
         FROM app_account_deletion_otps
         WHERE user_id = $1 AND verified_at IS NULL
         ORDER BY created_at DESC LIMIT 1 FOR UPDATE`,
        [userId],
      );
      const record = result.rows[0];
      if (!record || new Date(record.expires_at).getTime() <= Date.now()) {
        outcome = "expired";
      } else if (record.attempts >= 5) {
        outcome = "limited";
      } else if (!tokenMatches(hashToken(parsed.data.otp).toString("hex"), record.otp_hash)) {
        await client.query(
          "UPDATE app_account_deletion_otps SET attempts = attempts + 1 WHERE id = $1",
          [record.id],
        );
        outcome = "invalid";
      } else {
        await client.query(
          "UPDATE app_account_deletion_otps SET verified_at = now() WHERE id = $1",
          [record.id],
        );
        outcome = "verified";
      }
      await client.query("COMMIT");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
    if (outcome === "expired") throw new ApiError(400, "OTP_EXPIRED", "The deletion code expired. Request a new one.");
    if (outcome === "limited") throw new ApiError(429, "RATE_LIMITED", "Too many incorrect codes. Request a new one.");
    if (outcome === "invalid") throw new ApiError(400, "INVALID_OTP", "The deletion code is incorrect.");
    response.status(200).json({ verified: true });
  });

  router.delete("/account", async (request, response) => {
    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    if (!token || !/^[A-Za-z0-9_-]{43}$/.test(token)) {
      throw new ApiError(401, "UNAUTHENTICATED", "Sign in to delete your account.");
    }
    if (!deleteAccountSchema.safeParse(request.body).success) {
      throw new ApiError(400, "REAUTHENTICATION_REQUIRED", "Verify the deletion code and type DELETE to confirm.");
    }

    if (database) {
      const client = await database.connect();
      try {
        await client.query("BEGIN");
        const sessionResult = await client.query<{ id: string }>(
          `SELECT u.id
           FROM app_sessions s
           JOIN app_users u ON u.id = s.user_id
           WHERE s.token_hash = $1
             AND s.revoked_at IS NULL
             AND s.expires_at > now()
           FOR UPDATE OF u`,
          [hashToken(token)],
        );
        const userId = sessionResult.rows[0]?.id;
        if (!userId) {
          throw new ApiError(401, "UNAUTHENTICATED", "Sign in to delete your account.");
        }
        const verifiedOtp = await client.query(
          `SELECT 1 FROM app_account_deletion_otps
           WHERE user_id = $1 AND verified_at > now() - interval '5 minutes'
             AND expires_at > now()
           ORDER BY verified_at DESC LIMIT 1
           FOR UPDATE`,
          [userId],
        );
        if (verifiedOtp.rows.length === 0) {
          throw new ApiError(403, "REAUTHENTICATION_REQUIRED", "Verify the deletion code before deleting your account.");
        }

        const conversations = await client.query<{ id: string }>(
          "SELECT conversation_id AS id FROM app_conversation_members WHERE user_id = $1",
          [userId],
        );
        await client.query("DELETE FROM app_users WHERE id = $1", [userId]);

        const conversationIds = conversations.rows.map((row) => row.id);
        if (conversationIds.length > 0) {
          await client.query(
            `DELETE FROM app_conversations c
             WHERE c.id = ANY($1::uuid[])
               AND NOT EXISTS (
                 SELECT 1 FROM app_conversation_members m WHERE m.conversation_id = c.id
               )`,
            [conversationIds],
          );
        }
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    } else {
      if (process.env.NODE_ENV !== "test") {
        clearSessionCookie(request, response, secureCookies);
        databaseRequired(database);
      }
      const session = inMemorySessions.get(token);
      if (!session || session.expiresAt <= Date.now()) {
        throw new ApiError(401, "UNAUTHENTICATED", "Sign in to delete your account.");
      }
      const verifiedOtp = inMemoryAccountDeletionOtps.get(session.userId);
      if (!verifiedOtp?.verifiedAt || verifiedOtp.verifiedAt + 5 * 60_000 <= Date.now()) {
        throw new ApiError(403, "REAUTHENTICATION_REQUIRED", "Verify the deletion code before deleting your account.");
      }
      for (const [key, user] of inMemoryUsers) {
        if (user.id === session.userId) {
          inMemoryUsers.delete(key);
          if (user.phone) inMemoryOtps.delete(user.phone);
          if (user.email) resetCodesStore.delete(user.email.toLowerCase());
        }
      }
      inMemoryAppPinHashes.delete(session.userId);
      inMemoryAppPinFailures.delete(session.userId);
      inMemoryAccountDeletionOtps.delete(session.userId);
      for (const [sessionToken, storedSession] of inMemorySessions) {
        if (storedSession.userId === session.userId) inMemorySessions.delete(sessionToken);
      }
    }

    clearSessionCookie(request, response, secureCookies);
    response.status(204).end();
  });

  // 7b. Realtime Username Availability & Uniqueness Check
  router.get("/check-username", async (request, response) => {
    const raw = String(request.query["username"] || "").trim();
    const clean = raw.toLowerCase().replace(/^@/, "");

    if (!clean) {
      response.status(400).json({ available: false, error: "Username is required." });
      return;
    }
    if (clean.length < 3) {
      response.status(200).json({ available: false, error: "Username must be at least 3 characters." });
      return;
    }
    if (clean.length > 30) {
      response.status(200).json({ available: false, error: "Username must be at most 30 characters." });
      return;
    }
    if (!/^[a-z0-9_.]+$/.test(clean)) {
      response.status(200).json({
        available: false,
        error: "Username can only contain lowercase letters, numbers, underscores and dots.",
      });
      return;
    }

    // Resolve optional calling user session so their own current username reports available
    const token = request.cookies?.[SESSION_COOKIE_NAME] as string | undefined;
    let callingUserId: string | null = null;
    if (database && token) {
      callingUserId = await resolveSessionUserId(database, token);
    } else if (token && inMemorySessions.has(token)) {
      callingUserId = inMemorySessions.get(token)?.userId ?? null;
    }

    if (database) {
      const res = await database.query<{ id: string; username: string }>(
        "SELECT id, username FROM app_users WHERE LOWER(username) = $1 LIMIT 1",
        [clean],
      );
      if (res.rows.length > 0) {
        if (callingUserId && res.rows[0]?.id === callingUserId) {
          response.status(200).json({ available: true, message: "This is your current username." });
          return;
        }
        response.status(200).json({ available: false, error: "Username is already taken. Try another." });
        return;
      }
      response.status(200).json({ available: true, message: "Username is available!" });
      return;
    }

    // In-memory fallback
    for (const u of inMemoryUsers.values()) {
      if (u.username.toLowerCase() === clean) {
        if (callingUserId && u.id === callingUserId) {
          response.status(200).json({ available: true, message: "This is your current username." });
          return;
        }
        response.status(200).json({ available: false, error: "Username is already taken. Try another." });
        return;
      }
    }

    response.status(200).json({ available: true, message: "Username is available!" });
  });

  // 8. Registered Users Directory for real contacts
  router.get("/users", async (request, response) => {
    const query = String(request.query["query"] || "").trim().toLowerCase();
    if (database) {
      if (query) {
        const result = await database.query<PublicUser>(
          `SELECT id, phone, email, username, display_name AS "displayName", avatar, bio,
                  status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection"
           FROM app_users
           WHERE LOWER(display_name) LIKE $1 OR LOWER(username) LIKE $1 OR LOWER(email) LIKE $1
           ORDER BY created_at DESC
           LIMIT 20`,
          [`%${query}%`],
        );
        response.status(200).json({ users: result.rows.map(publicUser) });
        return;
      }
      const result = await database.query<PublicUser>(
        `SELECT id, phone, email, username, display_name AS "displayName", avatar, bio,
                status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection"
         FROM app_users
         ORDER BY created_at DESC
         LIMIT 100`,
      );
      response.status(200).json({ users: result.rows.map(publicUser) });
      return;
    }
    if (process.env.NODE_ENV !== "test") databaseRequired(database);
    let users = Array.from(inMemoryUsers.values()).map(publicUser);
    if (query) {
      users = users.filter(
        (u) =>
          u.displayName.toLowerCase().includes(query) ||
          u.username.toLowerCase().includes(query) ||
          (u.email && u.email.toLowerCase().includes(query)),
      );
    }
    response.status(200).json({ users });
  });

  // 9. Lookup user by phone or username (Verifies if user actually exists on platform)
  router.get("/lookup", async (request, response) => {
    const query = String(request.query["query"] || "").trim();
    if (!query) {
      response.status(400).json({ error: "Query parameter is required" });
      return;
    }
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const cleanDigits = query.replace(/\D/g, "");
    const phonePattern = cleanDigits.length >= 7 ? `%${cleanDigits.slice(-10)}%` : null;

    // Check database
    if (database) {
      const result = await database.query<PublicUser>(
        `SELECT id, phone, email, username, display_name AS "displayName", avatar, bio,
                status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection"
         FROM app_users
         WHERE (LOWER(email) = LOWER($1))
            OR (LOWER(username) = LOWER($1))
            OR (LOWER(display_name) = LOWER($1))
            OR ($2::text IS NOT NULL AND phone LIKE $2)
         LIMIT 1`,
        [query.toLowerCase(), phonePattern],
      );
      if (result.rows[0]) {
        response.status(200).json({ exists: true, user: publicUser(result.rows[0]) });
        return;
      }
    }

    if (!database) {
      for (const u of inMemoryUsers.values()) {
        const uDigits = (u.phone || "").replace(/\D/g, "");
        const matchPhone = Boolean(phonePattern && cleanDigits && (uDigits.endsWith(cleanDigits) || cleanDigits.endsWith(uDigits)));
        const matchEmail = Boolean(u.email && u.email.toLowerCase() === query.toLowerCase());
        const matchUsername = u.username.toLowerCase() === query.toLowerCase();
        const matchName = u.displayName.toLowerCase() === query.toLowerCase();
        if (matchEmail || matchUsername || matchName || matchPhone) {
          response.status(200).json({ exists: true, user: publicUser(u) });
          return;
        }
      }
    }

    // Not found
    response.status(404).json({
      exists: false,
      message: `The user "${query}" is not registered on ConnectSphere yet.`,
    });
  });

  // 10. Quick Contact Provisioning (Instant chat with any contact or email)
  router.post("/quick-contact", async (request, response) => {
    if (!database && process.env.NODE_ENV !== "test") databaseRequired(database);
    const name = String(request.body.name || "").trim();
    if (!name) throw new ApiError(400, "NAME_REQUIRED", "Name is required.");

    const cleanUsername = name.toLowerCase().replace(/[^a-z0-9_]/g, "").slice(0, 20) || `user_${Date.now().toString().slice(-4)}`;
    const email = name.includes("@") ? name.toLowerCase() : `${cleanUsername}@example.com`;

    const sampleAvatars = [
      "/avatars/boy.png",
      "/avatars/robot.png",
      "/avatars/cat.png",
      "/avatars/dog.png",
      "/avatars/fox.png",
      "/avatars/panda.png",
      "/avatars/lion.png",
    ];
    const avatar = sampleAvatars[Math.floor(Math.random() * sampleAvatars.length)]!;

    if (database) {
      const existing = await database.query<PublicUser>(
        `SELECT id, phone, email, username, display_name AS "displayName", avatar, bio,
                status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection"
         FROM app_users
         WHERE LOWER(email) = LOWER($1) OR LOWER(username) = LOWER($2) OR LOWER(display_name) = LOWER($3)
         LIMIT 1`,
        [email, cleanUsername, name],
      );
      if (existing.rows[0]) {
        response.status(200).json({ user: publicUser(existing.rows[0]) });
        return;
      }

      const inserted = await database.query<PublicUser>(
        `INSERT INTO app_users (email, username, display_name, avatar, bio, status_text)
         VALUES ($1, $2, $3, $4, 'ConnectSphere contact', 'Available')
         RETURNING id, phone, email, username, display_name AS "displayName", avatar, bio,
                   status_text AS "statusText", profile_photo_protection AS "profilePhotoProtection"`,
        [email, cleanUsername, name, avatar],
      );
      response.status(201).json({ user: publicUser(inserted.rows[0]!) });
      return;
    }

    // In-memory
    const id = randomUUID();
    const newUser = {
      id,
      email,
      username: cleanUsername,
      displayName: name,
      avatar,
      bio: "ConnectSphere contact",
      statusText: "Available",
    };
    inMemoryUsers.set(cleanUsername, newUser);
    response.status(201).json({ user: newUser });
  });

  return router;
}

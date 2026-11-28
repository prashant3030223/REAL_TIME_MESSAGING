import { createHmac, randomUUID } from "node:crypto";
import { Router } from "express";
import { z } from "zod";
import { ApiError } from "./errors.js";
import { resolveSessionUserId, SESSION_COOKIE_NAME } from "./auth.js";
const LogCallSchema = z.object({
    callId: z.string().min(1).max(128),
    peerName: z.string().min(1).max(100),
    peerUserId: z.string().uuid().optional(),
    conversationId: z.string().uuid().optional(),
    initiatorUserId: z.string().uuid().optional(),
    type: z.enum(["voice", "video"]),
    direction: z.enum(["incoming", "outgoing"]),
    status: z.enum(["completed", "missed", "declined"]),
    durationSeconds: z.number().int().nonnegative(),
});
function toCallRecord(row) {
    return {
        id: row.id,
        callId: row.call_session_id,
        peerName: row.peer_name,
        peerUserId: row.peer_user_id,
        conversationId: row.conversation_id,
        type: row.type,
        direction: row.direction,
        status: row.status,
        durationSeconds: row.duration_seconds,
        createdAt: row.created_at,
    };
}
const SignalingSchema = z.object({
    type: z.enum(["offer", "answer", "ice-candidate", "quality-update", "hangup"]),
    peerId: z.string().min(1),
    payload: z.record(z.string(), z.unknown()).optional(),
});
const TurnixIceConfigSchema = z.object({
    iceServers: z.array(z.object({
        urls: z.union([z.string().min(1), z.array(z.string().min(1)).min(1)]),
        username: z.string().optional(),
        credential: z.string().optional(),
    })).min(1),
    expiresAt: z.string().datetime(),
});
function sanitizeTurnixLabel(value) {
    if (typeof value !== "string")
        return undefined;
    const label = value.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 128);
    return label || undefined;
}
export function createCallsRouter(database, logger) {
    const router = Router();
    const inMemoryCalls = [];
    // ICE servers are required for WebRTC connections across networks.
    // Defaults provide public STUN; TURN credentials can be supplied in production.
    router.get("/ice-servers", async (request, response) => {
        const stunUrls = (process.env.STUN_URLS || process.env.WEBRTC_STUN_SERVERS || "stun:stun.l.google.com:19302,stun:stun1.l.google.com:19302")
            .split(",")
            .map((url) => url.trim())
            .filter(Boolean);
        const iceServers = [
            { urls: stunUrls },
        ];
        const turnixToken = process.env.TURNIX_API_TOKEN?.trim();
        if (turnixToken) {
            const userId = await resolveSessionUserId(database, request.cookies?.[SESSION_COOKIE_NAME]);
            if (!userId) {
                throw new ApiError(401, "UNAUTHENTICATED", "Sign in to get call relay credentials.");
            }
            const room = sanitizeTurnixLabel(request.query["callId"]);
            const initiatorClient = sanitizeTurnixLabel(userId);
            const controller = new AbortController();
            const timeout = setTimeout(() => controller.abort(), 10_000);
            let turnixResponse;
            let providerBody;
            try {
                turnixResponse = await fetch("https://turnix.io/api/v1/credentials/ice", {
                    method: "POST",
                    headers: {
                        Authorization: `Bearer ${turnixToken}`,
                        "Content-Type": "application/json",
                        ...(request.ip ? { "X-TURN-CLIENT-IP": request.ip } : {}),
                    },
                    body: JSON.stringify({
                        ttl: 3600,
                        ...(room ? { room } : {}),
                        ...(initiatorClient ? { initiator_client: initiatorClient } : {}),
                    }),
                    signal: controller.signal,
                });
                if (turnixResponse.ok)
                    providerBody = await turnixResponse.json();
            }
            catch (error) {
                const timedOut = error instanceof Error && error.name === "AbortError";
                const invalidJson = error instanceof SyntaxError;
                logger.error({
                    errorName: error instanceof Error ? error.name : "UnknownError",
                }, timedOut
                    ? "TURN credential provider timed out"
                    : invalidJson
                        ? "TURN credential provider returned invalid JSON"
                        : "Could not reach TURN credential provider");
                throw new ApiError(timedOut ? 504 : 502, timedOut ? "TURN_PROVIDER_TIMEOUT" : invalidJson ? "TURN_PROVIDER_RESPONSE" : "TURN_PROVIDER_UNAVAILABLE", timedOut
                    ? "Call relay credentials timed out. Try again."
                    : invalidJson
                        ? "Call relay provider returned an invalid response."
                        : "Could not load call relay credentials.");
            }
            finally {
                clearTimeout(timeout);
            }
            if (turnixResponse.status === 401) {
                logger.error({ statusCode: turnixResponse.status }, "TURN credential provider rejected its configured API token");
                throw new ApiError(502, "TURN_PROVIDER_AUTH", "The call relay provider rejected its API token.");
            }
            if (turnixResponse.status === 429) {
                logger.warn({ statusCode: turnixResponse.status }, "TURN credential provider usage limit reached");
                throw new ApiError(503, "TURN_USAGE_LIMIT", "Call relay usage limit reached. Try again later.");
            }
            if (!turnixResponse.ok) {
                logger.error({ statusCode: turnixResponse.status }, "TURN credential provider returned an error");
                throw new ApiError(502, "TURN_PROVIDER_ERROR", "Could not load call relay credentials.");
            }
            const parsedTurnixResponse = TurnixIceConfigSchema.safeParse(providerBody);
            if (!parsedTurnixResponse.success) {
                logger.error({ statusCode: turnixResponse.status }, "TURN credential provider returned invalid ICE settings");
                throw new ApiError(502, "TURN_PROVIDER_RESPONSE", "Call relay provider returned invalid ICE settings.");
            }
            response.status(200).json({
                iceServers: parsedTurnixResponse.data.iceServers,
                expiresAt: parsedTurnixResponse.data.expiresAt,
            });
            return;
        }
        const turnUrl = (process.env.TURN_URL || process.env.WEBRTC_TURN_SERVERS)?.trim();
        if (!turnUrl) {
            logger.error({}, "TURNIX_API_TOKEN is missing and no self-hosted TURN relay is configured");
            throw new ApiError(500, "TURN_CONFIGURATION", "Configure TURNIX_API_TOKEN or a self-hosted TURN relay.");
        }
        if (turnUrl) {
            const turnUrls = turnUrl.split(",").map((url) => url.trim()).filter(Boolean);
            if (turnUrls.length === 0) {
                throw new ApiError(503, "TURN_CONFIGURATION", "TURN server URLs are not configured.");
            }
            const userId = await resolveSessionUserId(database, request.cookies?.[SESSION_COOKIE_NAME]);
            if (!userId) {
                throw new ApiError(401, "UNAUTHENTICATED", "Sign in to get call relay credentials.");
            }
            const sharedSecret = process.env.TURN_SHARED_SECRET?.trim();
            let username;
            let credential;
            if (sharedSecret) {
                username = `${Math.floor(Date.now() / 1000) + 10 * 60}:${userId}`;
                credential = createHmac("sha1", sharedSecret).update(username).digest("base64");
            }
            else {
                username = (process.env.TURN_USERNAME || process.env.WEBRTC_TURN_USERNAME)?.trim();
                credential = (process.env.TURN_CREDENTIAL || process.env.WEBRTC_TURN_CREDENTIAL)?.trim();
                if (!username || !credential) {
                    throw new ApiError(503, "TURN_CONFIGURATION", "TURN credentials are not configured.");
                }
            }
            iceServers.push({ urls: turnUrls, username, credential });
        }
        response.status(200).json({ iceServers });
    });
    // GET /api/calls - list call history
    router.get("/", async (request, response, next) => {
        if (database) {
            try {
                const userId = await resolveSessionUserId(database, request.cookies?.[SESSION_COOKIE_NAME]);
                if (!userId) {
                    throw new ApiError(401, "UNAUTHENTICATED", "Sign in to load call history.");
                }
                const result = await database.query(`SELECT id, call_session_id, peer_name, peer_user_id, conversation_id,
                  type, direction, status, duration_seconds, created_at
           FROM app_calls
           WHERE owner_user_id = $1
           ORDER BY created_at DESC
           LIMIT 100`, [userId]);
                response.status(200).json({ calls: result.rows.map(toCallRecord) });
                return;
            }
            catch (error) {
                if (error instanceof ApiError) {
                    next(error);
                    return;
                }
                logger.error({ errorName: error instanceof Error ? error.name : "Unknown" }, "Failed to fetch calls");
                next(new ApiError(500, "DATABASE_ERROR", "Could not load call history."));
                return;
            }
        }
        response.status(200).json({ calls: inMemoryCalls });
    });
    router.delete("/", async (request, response, next) => {
        if (!database) {
            inMemoryCalls.length = 0;
            response.status(200).json({ cleared: true });
            return;
        }
        try {
            const userId = await resolveSessionUserId(database, request.cookies?.[SESSION_COOKIE_NAME]);
            if (!userId) {
                throw new ApiError(401, "UNAUTHENTICATED", "Sign in to clear call history.");
            }
            await database.query("DELETE FROM app_calls WHERE owner_user_id = $1", [userId]);
            response.status(200).json({ cleared: true });
        }
        catch (error) {
            if (error instanceof ApiError) {
                next(error);
                return;
            }
            logger.error({ errorName: error instanceof Error ? error.name : "Unknown" }, "Failed to clear calls");
            next(new ApiError(500, "DATABASE_ERROR", "Could not clear call history."));
        }
    });
    // POST /api/calls - persist one participant's call record.
    router.post("/", async (request, response, next) => {
        const parseResult = LogCallSchema.safeParse(request.body);
        if (!parseResult.success) {
            next(new ApiError(400, "INVALID_CALL_RECORD", "Valid call fields are required."));
            return;
        }
        const { callId, peerName, peerUserId, conversationId, initiatorUserId, type, direction, status, durationSeconds, } = parseResult.data;
        if (!database) {
            const callRecord = {
                id: randomUUID(),
                callId,
                peerName,
                ...(peerUserId ? { peerUserId } : {}),
                ...(conversationId ? { conversationId } : {}),
                type,
                direction,
                status,
                durationSeconds,
                createdAt: new Date().toISOString(),
            };
            inMemoryCalls.unshift(callRecord);
            logger.info({ callId, peerName, type, direction, status }, "Call record logged");
            response.status(201).json({ call: callRecord });
            return;
        }
        try {
            const userId = await resolveSessionUserId(database, request.cookies?.[SESSION_COOKIE_NAME]);
            if (!userId) {
                throw new ApiError(401, "UNAUTHENTICATED", "Sign in to save call history.");
            }
            if (peerUserId === userId) {
                throw new ApiError(400, "INVALID_CALL_RECORD", "A call cannot be logged with yourself.");
            }
            const actualInitiatorId = initiatorUserId ?? (direction === "outgoing" ? userId : peerUserId ?? userId);
            if (actualInitiatorId !== userId && actualInitiatorId !== peerUserId) {
                throw new ApiError(400, "INVALID_CALL_RECORD", "The call initiator must be a call participant.");
            }
            if (conversationId) {
                const membership = await database.query(`SELECT user_id
           FROM app_conversation_members
           WHERE conversation_id = $1 AND user_id = ANY($2::uuid[])`, [conversationId, [userId, ...(peerUserId ? [peerUserId] : [])]]);
                const memberIds = new Set(membership.rows.map((row) => row.user_id));
                if (!memberIds.has(userId) || (peerUserId && !memberIds.has(peerUserId))) {
                    throw new ApiError(404, "CONVERSATION_NOT_FOUND", "Call conversation was not found.");
                }
                if (!memberIds.has(actualInitiatorId)) {
                    throw new ApiError(400, "INVALID_CALL_RECORD", "The call initiator is not in this conversation.");
                }
            }
            const result = await database.query(`INSERT INTO app_calls (
           initiator_id, owner_user_id, peer_name, peer_user_id, conversation_id,
           call_session_id, type, direction, status, duration_seconds
         )
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
         ON CONFLICT (owner_user_id, call_session_id)
           WHERE call_session_id IS NOT NULL
         DO UPDATE SET
           peer_name = EXCLUDED.peer_name,
           peer_user_id = COALESCE(EXCLUDED.peer_user_id, app_calls.peer_user_id),
           conversation_id = COALESCE(EXCLUDED.conversation_id, app_calls.conversation_id),
           direction = EXCLUDED.direction,
           status = EXCLUDED.status,
           duration_seconds = GREATEST(app_calls.duration_seconds, EXCLUDED.duration_seconds)
         RETURNING id, call_session_id, peer_name, peer_user_id, conversation_id,
                   type, direction, status, duration_seconds, created_at`, [
                actualInitiatorId,
                userId,
                peerName,
                peerUserId ?? null,
                conversationId ?? null,
                callId,
                type,
                direction,
                status,
                durationSeconds,
            ]);
            const row = result.rows[0];
            if (!row)
                throw new Error("Call record was not returned after insert.");
            response.status(201).json({ call: toCallRecord(row) });
            logger.info({ callId, userId, peerName, type, direction, status }, "Call record logged");
        }
        catch (error) {
            if (error instanceof ApiError) {
                next(error);
                return;
            }
            logger.error({ errorName: error instanceof Error ? error.name : "Unknown" }, "Failed to save call record");
            next(new ApiError(500, "DATABASE_ERROR", "Could not save call history."));
        }
    });
    // POST /api/calls/signaling - WebRTC peer signaling exchange
    router.post("/signaling", (request, response, next) => {
        const parseResult = SignalingSchema.safeParse(request.body);
        if (!parseResult.success) {
            next(new ApiError(400, "INVALID_SIGNALING_PAYLOAD", "Signaling message type and peerId are required."));
            return;
        }
        const { type, peerId, payload } = parseResult.data;
        logger.info({ signalingType: type, peerId }, "WebRTC signaling event processed");
        response.status(200).json({
            status: "acknowledged",
            type,
            peerId,
            receivedAt: new Date().toISOString(),
            relayed: true,
            echo: payload ?? {},
        });
    });
    return router;
}

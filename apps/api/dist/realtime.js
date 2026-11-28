import { randomUUID } from "node:crypto";
import { WebSocketServer, WebSocket } from "ws";
import { z } from "zod";
import { PredictiveCallRecoveryEstimator } from "../../../src/call-recovery/risk-estimator.mjs";
import { resolveSessionUserId, SESSION_COOKIE_NAME } from "./auth.js";
import { areUsersConnected } from "./connections.js";
import { persistMessageReaction } from "./messageReactions.js";
import { createR2AttachmentStorage, deleteR2Attachments, } from "./objectStorage.js";
export function createRealtimeGateway(server, logger, database, providedAttachmentStorage, notifyPushToUser) {
    const attachmentStorage = providedAttachmentStorage ?? createR2AttachmentStorage();
    const sessionByRequest = new WeakMap();
    const wss = new WebSocketServer({
        server,
        path: "/ws",
        ...(database ? {
            verifyClient: (info, done) => {
                const cookieHeader = info.req.headers.cookie ?? "";
                const token = cookieHeader
                    .split(";")
                    .map((cookie) => cookie.trim())
                    .find((cookie) => cookie.startsWith(`${SESSION_COOKIE_NAME}=`))
                    ?.slice(SESSION_COOKIE_NAME.length + 1);
                const session = resolveSessionUserId(database, token);
                sessionByRequest.set(info.req, session);
                void session.then((userId) => done(Boolean(userId), userId ? 200 : 401, userId ? "OK" : "Unauthorized"), (error) => {
                    logger.error({
                        errorName: error instanceof Error ? error.name : "UnknownError",
                    }, "WebSocket session verification failed");
                    done(false, 503, "Session verification unavailable");
                });
            },
        } : {}),
    });
    const clients = new Map();
    const callParticipants = new Map();
    const pendingCallParticipants = new Map();
    const callReconnectTimers = new Map();
    const activeCallIds = new Set();
    const callVideoModes = new Map();
    const workspaceMemberCache = new Map();
    const workspaceMemberQueries = new Map();
    const workspaceMemberCacheTtlMs = 10_000;
    const pendingCallInvites = new Map();
    const pendingGameInvites = new Map();
    const ticTacToeGames = new Map();
    const finishedGameTimers = new Map();
    const maxCallParticipants = 10;
    const pcrEstimator = new PredictiveCallRecoveryEstimator({ windowMs: 12_000, maxSamples: 20 });
    function broadcast(message, excludeClientId) {
        const raw = JSON.stringify(message);
        for (const [clientId, client] of clients.entries()) {
            if (clientId !== excludeClientId && client.ws.readyState === WebSocket.OPEN) {
                try {
                    client.ws.send(raw);
                }
                catch (err) {
                    logger.warn({ clientId, error: err instanceof Error ? err.message : "Send failed" }, "WebSocket broadcast failed");
                }
            }
        }
    }
    function sendToUsers(userIds, message) {
        const raw = JSON.stringify(message);
        for (const client of clients.values()) {
            if (client.userId && userIds.has(client.userId) && client.ws.readyState === WebSocket.OPEN) {
                client.ws.send(raw);
            }
        }
    }
    function isRealtimeUserOnline(userId) {
        return Array.from(clients.values()).some((client) => client.userId === userId && client.ws.readyState === WebSocket.OPEN);
    }
    function gamePlayer(userId) {
        const client = Array.from(clients.values()).find((connected) => connected.userId === userId);
        return {
            id: userId,
            ...(client?.username ? { username: client.username } : {}),
            displayName: client?.displayName || client?.username || "ConnectSphere user",
            ...(client?.avatar ? { avatar: client.avatar } : {}),
        };
    }
    function serializeGame(gameId, game) {
        return {
            gameId,
            board: [...game.board],
            players: {
                X: gamePlayer(game.players.X),
                O: gamePlayer(game.players.O),
            },
            currentTurnUserId: game.currentTurnUserId,
            winnerUserId: game.winnerUserId,
            isDraw: game.isDraw,
        };
    }
    function isUserPlaying(userId) {
        return Array.from(ticTacToeGames.values()).some((game) => !game.winnerUserId &&
            !game.isDraw &&
            (game.players.X === userId || game.players.O === userId));
    }
    function getTicTacToeWinner(board) {
        const lines = [
            [0, 1, 2], [3, 4, 5], [6, 7, 8],
            [0, 3, 6], [1, 4, 7], [2, 5, 8],
            [0, 4, 8], [2, 4, 6],
        ];
        for (const line of lines) {
            const mark = board[line[0]];
            if (mark && line.every((index) => board[index] === mark))
                return mark;
        }
        return null;
    }
    async function getWorkspaceMemberIds(workspaceId) {
        if (!database)
            return new Set();
        const cached = workspaceMemberCache.get(workspaceId);
        if (cached && Date.now() - cached.fetchedAt < workspaceMemberCacheTtlMs) {
            return cached.userIds;
        }
        const inFlight = workspaceMemberQueries.get(workspaceId);
        if (inFlight)
            return inFlight;
        const query = database.query("SELECT user_id FROM app_workspace_members WHERE workspace_id = $1", [workspaceId]).then((result) => {
            const userIds = new Set(result.rows.map((row) => row.user_id));
            workspaceMemberCache.set(workspaceId, { userIds, fetchedAt: Date.now() });
            return userIds;
        }).finally(() => workspaceMemberQueries.delete(workspaceId));
        workspaceMemberQueries.set(workspaceId, query);
        return query;
    }
    function invalidateWorkspaceMemberships(workspaceId) {
        workspaceMemberCache.delete(workspaceId);
    }
    function broadcastToWorkspace(message, memberIds, excludeClientId) {
        const raw = JSON.stringify(message);
        for (const [clientId, client] of clients) {
            if (clientId !== excludeClientId &&
                client.userId &&
                memberIds.has(client.userId) &&
                client.ws.readyState === WebSocket.OPEN) {
                client.ws.send(raw);
            }
        }
    }
    async function persistWorkspaceEvent(type, workspaceId, payload) {
        if (!database)
            return true;
        switch (type) {
            case "collab:notes": {
                if (typeof payload.content !== "string" || payload.content.length > 100_000)
                    return false;
                const result = await database.query("UPDATE app_workspaces SET notes = $2, updated_at = now() WHERE id = $1", [workspaceId, payload.content]);
                return Boolean(result.rowCount);
            }
            case "collab:task": {
                if (!Array.isArray(payload.tasks) || payload.tasks.length > 500)
                    return false;
                const isValid = payload.tasks.every((task) => Array.isArray(task) &&
                    typeof task[0] === "string" &&
                    task[0].length <= 500 &&
                    typeof task[1] === "boolean");
                if (!isValid)
                    return false;
                const result = await database.query("UPDATE app_workspaces SET tasks = $2::jsonb, updated_at = now() WHERE id = $1", [workspaceId, JSON.stringify(payload.tasks)]);
                return Boolean(result.rowCount);
            }
            case "collab:sticky": {
                if (!Array.isArray(payload.cards))
                    return payload.action === "move";
                if (payload.cards.length > 200)
                    return false;
                const isValid = payload.cards.every((card) => Boolean(card &&
                    typeof card === "object" &&
                    typeof card.id === "number" &&
                    Number.isFinite(card.x) &&
                    Number.isFinite(card.y) &&
                    typeof card.text === "string" &&
                    card.text.length <= 10_000 &&
                    typeof card.bg === "string" &&
                    card.bg.length <= 64));
                if (!isValid)
                    return false;
                const result = await database.query("UPDATE app_workspaces SET sticky_cards = $2::jsonb, updated_at = now() WHERE id = $1", [workspaceId, JSON.stringify(payload.cards)]);
                return Boolean(result.rowCount);
            }
            case "whiteboard:clear": {
                const result = await database.query("UPDATE app_workspaces SET whiteboard_snapshot = NULL, updated_at = now() WHERE id = $1", [workspaceId]);
                return Boolean(result.rowCount);
            }
            case "whiteboard:snapshot": {
                if (typeof payload.snapshot !== "string" ||
                    payload.snapshot.length > 5_000_000 ||
                    !payload.snapshot.startsWith("data:image/png;base64,"))
                    return false;
                const result = await database.query("UPDATE app_workspaces SET whiteboard_snapshot = $2, updated_at = now() WHERE id = $1", [workspaceId, payload.snapshot]);
                return Boolean(result.rowCount);
            }
            case "whiteboard:stroke":
                return Boolean(Array.isArray(payload.points) &&
                    payload.points.length === 2 &&
                    payload.points.every((point) => point &&
                        Number.isFinite(point.x) &&
                        Number.isFinite(point.y) &&
                        point.x >= 0 && point.x <= 1 &&
                        point.y >= 0 && point.y <= 1) &&
                    typeof payload.strokeId === "string" &&
                    ["pen", "hl", "er"].includes(payload.tool) &&
                    typeof payload.color === "string" &&
                    payload.color.length <= 64 &&
                    Number.isFinite(payload.width) &&
                    payload.width > 0 && payload.width <= 128);
            default:
                return false;
        }
    }
    async function relayWorkspaceEvent(message, client, clientId) {
        if (!database) {
            broadcast(message, clientId);
            return;
        }
        const workspaceId = message.payload?.workspaceId;
        if (!client.userId ||
            typeof workspaceId !== "string" ||
            !/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(workspaceId)) {
            return;
        }
        const memberIds = await getWorkspaceMemberIds(workspaceId);
        if (!memberIds.has(client.userId)) {
            return;
        }
        if (!await persistWorkspaceEvent(message.type, workspaceId, message.payload ?? {})) {
            return;
        }
        broadcastToWorkspace(message, memberIds, clientId);
    }
    function sendToCallParticipants(callId, type, payload, excludeClientId) {
        const participants = callParticipants.get(callId);
        if (!participants)
            return;
        const raw = JSON.stringify({ type, callId, payload: { ...payload, callId } });
        for (const [participantClientId, participantClient] of clients) {
            if (participantClientId !== excludeClientId &&
                participantClient.userId &&
                participants.has(participantClient.userId) &&
                participantClient.ws.readyState === WebSocket.OPEN) {
                participantClient.ws.send(raw);
            }
        }
    }
    function sendParticipantSnapshot(callId) {
        const participantIds = callParticipants.get(callId);
        if (!participantIds)
            return;
        const participants = [...participantIds].map((id) => {
            const participant = [...clients.values()].find((connected) => connected.userId === id);
            return participant
                ? {
                    id,
                    displayName: participant.displayName || participant.username || "Participant",
                    avatar: participant.avatar || "/avatars/boy.png",
                }
                : null;
        }).filter((participant) => participant !== null);
        sendToCallParticipants(callId, "call:participants", { participants });
    }
    function clearCall(callId) {
        const pendingInvite = pendingCallInvites.get(callId);
        if (pendingInvite)
            clearTimeout(pendingInvite.timeout);
        pendingCallInvites.delete(callId);
        const reconnectTimers = callReconnectTimers.get(callId);
        if (reconnectTimers) {
            for (const timeout of reconnectTimers.values())
                clearTimeout(timeout);
            callReconnectTimers.delete(callId);
        }
        callParticipants.delete(callId);
        pendingCallParticipants.delete(callId);
        activeCallIds.delete(callId);
        callVideoModes.delete(callId);
    }
    function dismissCallPush(userId, callId) {
        if (!notifyPushToUser)
            return;
        void notifyPushToUser(userId, {
            type: "call-ended",
            title: "ConnectSphere",
            body: "",
            callId,
            tag: `call-${callId}`,
        }).catch((error) => {
            logger.warn({
                callId,
                errorName: error instanceof Error ? error.name : "UnknownError",
            }, "Could not dismiss an incoming call notification");
        });
    }
    function scheduleCallParticipantDisconnect(callId, userId) {
        let reconnectTimers = callReconnectTimers.get(callId);
        if (!reconnectTimers) {
            reconnectTimers = new Map();
            callReconnectTimers.set(callId, reconnectTimers);
        }
        const previousTimer = reconnectTimers.get(userId);
        if (previousTimer)
            clearTimeout(previousTimer);
        const timeout = setTimeout(() => {
            const currentTimers = callReconnectTimers.get(callId);
            if (currentTimers?.get(userId) !== timeout)
                return;
            currentTimers.delete(userId);
            if (currentTimers.size === 0)
                callReconnectTimers.delete(callId);
            const participants = callParticipants.get(callId);
            if (!participants?.delete(userId))
                return;
            if (participants.size <= 1) {
                sendToCallParticipants(callId, "call:hangup", { participantId: userId });
                const pendingInvite = pendingCallInvites.get(callId);
                if (pendingInvite?.callerUserId === userId) {
                    dismissCallPush(pendingInvite.recipientUserId, callId);
                }
                clearCall(callId);
            }
            else {
                sendToCallParticipants(callId, "call:participant-left", { participantId: userId });
                sendParticipantSnapshot(callId);
            }
        }, 30_000);
        timeout.unref();
        reconnectTimers.set(userId, timeout);
    }
    function trackPendingCallInvite(callId, callerUserId, recipientUserId, serializedMessage) {
        let pendingInvite;
        const timeout = setTimeout(() => {
            if (!pendingInvite || pendingCallInvites.get(callId) !== pendingInvite)
                return;
            const ended = JSON.stringify({
                type: "call:hangup",
                callId,
                payload: { callId },
            });
            for (const connectedClient of clients.values()) {
                if (connectedClient.userId === recipientUserId &&
                    connectedClient.ws.readyState === WebSocket.OPEN) {
                    connectedClient.ws.send(ended);
                }
            }
            dismissCallPush(recipientUserId, callId);
            clearCall(callId);
            const unavailable = JSON.stringify({
                type: "call:unavailable",
                callId,
                payload: {
                    callId,
                    reason: "No answer. The call has ended.",
                },
            });
            for (const connectedClient of clients.values()) {
                if (connectedClient.userId === callerUserId &&
                    connectedClient.ws.readyState === WebSocket.OPEN) {
                    connectedClient.ws.send(unavailable);
                }
            }
        }, 45_000);
        timeout.unref();
        pendingInvite = {
            recipientUserId,
            callerUserId,
            serializedMessage,
            timeout,
        };
        pendingCallInvites.set(callId, pendingInvite);
    }
    function broadcastPresence() {
        const onlineUsersById = new Map();
        for (const client of clients.values()) {
            if (!client.userId || client.ws.readyState !== WebSocket.OPEN)
                continue;
            onlineUsersById.set(client.userId, {
                userId: client.userId,
                phone: client.phone,
                username: client.username,
                displayName: client.displayName,
                ...(client.avatar && client.avatar.length <= 2048 ? { avatar: client.avatar } : {}),
            });
        }
        const onlineUsers = Array.from(onlineUsersById.values());
        broadcast({
            type: "presence:update",
            payload: { onlineUsers, count: onlineUsers.length },
            timestamp: Date.now(),
        });
    }
    function markUserOfflineIfDisconnected(userId) {
        if (!database || !userId ||
            [...clients.values()].some((client) => client.userId === userId && client.ws.readyState === WebSocket.OPEN)) {
            return;
        }
        void database.query("UPDATE app_users SET last_seen_at = now() WHERE id = $1", [userId]).catch((error) => {
            logger.error({
                userId,
                errorName: error instanceof Error ? error.name : "UnknownError",
            }, "Could not update user last-seen time");
        });
    }
    async function broadcastToConversation(message, conversationId, senderId, senderClientId, requireConnectedDirect = true, selfEchoUserId) {
        if (!database) {
            broadcast(message, senderClientId);
            return {
                isMember: true,
                recipientDeliveredCount: clients.size > 1 ? 1 : 0,
                deliveredUserIds: [],
                hasBotMember: false,
            };
        }
        const membership = await database.query(`SELECT member.user_id, conversation.type
       FROM app_conversation_members member
       JOIN app_conversations conversation ON conversation.id = member.conversation_id
       WHERE member.conversation_id = $1`, [conversationId]);
        if (!membership.rows.some((member) => member.user_id === senderId)) {
            return { isMember: false, recipientDeliveredCount: 0, deliveredUserIds: [], hasBotMember: false };
        }
        if (membership.rows[0]?.type === "direct" && requireConnectedDirect) {
            const peerId = membership.rows.find((member) => member.user_id !== senderId)?.user_id;
            if (!peerId || !(await areUsersConnected(database, senderId, peerId))) {
                return { isMember: false, recipientDeliveredCount: 0, deliveredUserIds: [], hasBotMember: false };
            }
        }
        const memberIds = new Set(membership.rows.map((member) => member.user_id));
        const raw = JSON.stringify(message);
        let recipientDeliveredCount = 0;
        const deliveredUserIds = new Set();
        for (const [clientId, client] of clients.entries()) {
            if (clientId !== senderClientId &&
                client.userId &&
                memberIds.has(client.userId) &&
                client.ws.readyState === WebSocket.OPEN) {
                recipientDeliveredCount++;
                deliveredUserIds.add(client.userId);
                const outgoingMessage = client.userId === selfEchoUserId
                    ? {
                        ...message,
                        payload: { ...message.payload, isSelfEcho: true },
                    }
                    : message;
                client.ws.send(outgoingMessage === message ? raw : JSON.stringify(outgoingMessage));
            }
        }
        return { isMember: true, recipientDeliveredCount, deliveredUserIds: [...deliveredUserIds], hasBotMember: false };
    }
    async function isPersistedGroupMessage(conversationId, messageId, senderId, text) {
        if (!database)
            return true;
        const result = await database.query(`SELECT conversation.type, member.role,
              message.sender_id AS message_sender_id,
              message.text AS message_text
       FROM app_conversations conversation
       LEFT JOIN app_conversation_members member
         ON member.conversation_id = conversation.id AND member.user_id = $2
       LEFT JOIN app_messages message
         ON message.id = $3 AND message.conversation_id = conversation.id
       WHERE conversation.id = $1`, [conversationId, senderId, messageId]);
        const row = result.rows[0];
        if (row?.type !== "group")
            return true;
        return row.role !== null &&
            row.message_sender_id === senderId &&
            row.message_text === text;
    }
    async function broadcastReadReceipt(conversationId, readerId, messageIds) {
        await broadcastToConversation({
            type: "chat:read",
            conversationId,
            payload: { conversationId, messageIds, status: "read" },
        }, conversationId, readerId, "");
    }
    async function broadcastScheduledMessage(message) {
        const realtimeMessage = {
            type: "chat:message",
            conversationId: message.conversationId,
            payload: message,
        };
        if (database) {
            await broadcastToConversation(realtimeMessage, message.conversationId, message.senderId, "");
            if (notifyPushToUser) {
                const recipients = await database.query(`SELECT member.user_id, conversation.name AS conversation_name
           FROM app_conversation_members member
           JOIN app_conversations conversation ON conversation.id = member.conversation_id
           WHERE member.conversation_id = $1 AND member.user_id <> $2`, [message.conversationId, message.senderId]);
                for (const recipient of recipients.rows) {
                    void notifyPushToUser(recipient.user_id, {
                        type: "message",
                        title: recipient.conversation_name || message.senderName || "New message",
                        body: message.text.slice(0, 240),
                        url: `/?conversation=${encodeURIComponent(message.conversationId)}`,
                        conversationId: message.conversationId,
                        tag: `msg-${message.conversationId}`,
                    }).catch((error) => {
                        logger.warn({
                            userId: recipient.user_id,
                            errorName: error instanceof Error ? error.name : "UnknownError",
                        }, "Could not enqueue a scheduled-message push notification");
                    });
                }
            }
        }
        else {
            broadcast(realtimeMessage);
        }
    }
    async function broadcastMessageDeleted(payload) {
        await broadcastToConversation({
            type: "chat:delete",
            conversationId: payload.conversationId,
            payload: { ...payload, deletedForEveryone: true },
        }, payload.conversationId, payload.deletedBy, "");
    }
    async function broadcastMessageReaction(payload) {
        try {
            await broadcastToConversation({
                type: "chat:reaction",
                conversationId: payload.conversationId,
                payload: {
                    messageId: payload.messageId,
                    userId: payload.userId,
                    emoji: payload.emoji,
                    isReacting: payload.isReacting,
                },
            }, payload.conversationId, payload.userId, "", false, payload.userId);
        }
        catch (error) {
            logger.error({
                messageId: payload.messageId,
                conversationId: payload.conversationId,
                errorName: error instanceof Error ? error.name : "UnknownError",
            }, "Reaction was saved but realtime notification failed");
        }
    }
    wss.on("connection", (ws, req) => {
        const clientId = `client_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const client = {
            id: clientId,
            ws,
            isAlive: true,
        };
        clients.set(clientId, client);
        logger.info({ clientId, ip: req.socket.remoteAddress }, "WebSocket client connected");
        const session = sessionByRequest.get(req);
        if (session) {
            void session.then(async (userId) => {
                if (!userId)
                    return;
                client.userId = userId;
                const profile = await database.query("SELECT username, display_name, avatar, phone FROM app_users WHERE id = $1", [userId]);
                const user = profile.rows[0];
                if (user) {
                    if (user.username !== null)
                        client.username = user.username;
                    client.displayName = user.display_name;
                    if (user.avatar !== null)
                        client.avatar = user.avatar;
                    if (user.phone !== null)
                        client.phone = user.phone;
                }
                for (const invite of pendingCallInvites.values()) {
                    if (invite.recipientUserId === userId && client.ws.readyState === WebSocket.OPEN) {
                        client.ws.send(invite.serializedMessage);
                    }
                }
                for (const [inviteId, invite] of pendingGameInvites) {
                    if (invite.toUserId === userId && client.ws.readyState === WebSocket.OPEN) {
                        client.ws.send(JSON.stringify({
                            type: "game:invitation",
                            payload: {
                                inviteId,
                                gameType: "tic-tac-toe",
                                fromUser: invite.fromUser,
                            },
                        }));
                    }
                }
                broadcastPresence();
            }).catch((error) => {
                logger.error({
                    clientId,
                    errorName: error instanceof Error ? error.name : "UnknownError",
                }, "WebSocket user profile lookup failed");
                ws.close(1011, "Session lookup failed");
            });
        }
        ws.on("pong", () => {
            client.isAlive = true;
        });
        // Send welcome acknowledgment
        ws.send(JSON.stringify({
            type: "connection:ack",
            payload: { clientId, serverTime: Date.now() },
        }));
        ws.on("message", async (data) => {
            try {
                if (session)
                    await session;
                if (database && !client.userId) {
                    ws.close(1008, "Authentication required");
                    return;
                }
                const msg = JSON.parse(data.toString());
                msg.senderId = client.userId ?? clientId;
                msg.timestamp = Date.now();
                switch (msg.type) {
                    case "identify": {
                        if (!database) {
                            client.userId = msg.payload?.userId ?? msg.payload?.username;
                            client.username = msg.payload?.username?.replace(/^@/, "");
                            client.displayName = msg.payload?.displayName;
                            client.avatar = msg.payload?.avatar;
                            client.phone = msg.payload?.phone;
                        }
                        logger.info({ clientId, userId: client.userId, phone: client.phone }, "Client identified");
                        broadcastPresence();
                        break;
                    }
                    case "profile:update": {
                        if (!client.userId)
                            break;
                        if (database) {
                            const profile = await database.query(`SELECT username, display_name AS "displayName", avatar
                 FROM app_users
                 WHERE id = $1`, [client.userId]);
                            const currentProfile = profile.rows[0];
                            if (!currentProfile)
                                break;
                            client.username = currentProfile.username;
                            client.displayName = currentProfile.displayName;
                            if (currentProfile.avatar === null)
                                delete client.avatar;
                            else
                                client.avatar = currentProfile.avatar;
                        }
                        else {
                            const { username, name, avatar } = msg.payload ?? {};
                            if (typeof username === "string" && username.length <= 30)
                                client.username = username;
                            if (typeof name === "string" && name.length <= 80)
                                client.displayName = name;
                            if (typeof avatar === "string" && avatar.length <= 48 * 1024)
                                client.avatar = avatar;
                        }
                        broadcastPresence();
                        break;
                    }
                    case "chat:typing": {
                        if (database && msg.conversationId && client.userId) {
                            msg.payload = {
                                ...msg.payload,
                                user: {
                                    id: client.userId,
                                    username: client.username,
                                    displayName: client.displayName,
                                    avatar: client.avatar,
                                },
                            };
                            await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                        }
                        else if (!database) {
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "chat:disappearing": {
                        if (!msg.conversationId || !client.userId)
                            break;
                        const hours = msg.payload?.hours;
                        if (!Number.isInteger(hours) || hours < 0 || hours > 720)
                            break;
                        if (database) {
                            const setting = await database.query(`SELECT conversation.disappearing_timer_hours
                 FROM app_conversations conversation
                 JOIN app_conversation_members member
                   ON member.conversation_id = conversation.id
                 WHERE conversation.id = $1 AND member.user_id = $2`, [msg.conversationId, client.userId]);
                            const timerHours = setting.rows[0]?.disappearing_timer_hours;
                            if (timerHours === undefined)
                                break;
                            msg.payload = { conversationId: msg.conversationId, hours: timerHours };
                            await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                        }
                        else {
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "chat:message": {
                        if (client.userId) {
                            msg.payload = {
                                ...msg.payload,
                                senderId: client.userId,
                                senderName: client.displayName || msg.payload?.senderName,
                                senderUsername: client.username || msg.payload?.senderUsername,
                                senderAvatar: client.avatar || msg.payload?.senderAvatar,
                            };
                        }
                        if (database) {
                            const conversationId = msg.conversationId;
                            const messageId = msg.payload?.id;
                            const isValidUuid = typeof messageId === "string" && /^[0-9a-f-]{36}$/i.test(messageId);
                            const isValidConvUuid = typeof conversationId === "string" && /^[0-9a-f-]{36}$/i.test(conversationId);
                            if (isValidConvUuid && isValidUuid && client.userId) {
                                if (!await isPersistedGroupMessage(conversationId, messageId, client.userId, msg.payload?.text)) {
                                    ws.send(JSON.stringify({
                                        type: "chat:send_rejected",
                                        payload: {
                                            messageId,
                                            conversationId,
                                            reason: "Group messages must be saved before realtime delivery.",
                                        },
                                    }));
                                    break;
                                }
                                msg.payload = { ...msg.payload, senderId: client.userId };
                                const { isMember, recipientDeliveredCount, deliveredUserIds, hasBotMember } = await broadcastToConversation(msg, conversationId, client.userId, clientId);
                                if (isMember) {
                                    if (deliveredUserIds.length > 0) {
                                        await database.query(`UPDATE app_message_receipts
                       SET delivered_at = COALESCE(delivered_at, now()),
                           receipt_state = CASE WHEN receipt_state = 'read' THEN 'read' ELSE 'delivered' END
                       WHERE message_id = $1 AND user_id = ANY($2::uuid[])`, [messageId, deliveredUserIds]);
                                        await database.query(`UPDATE app_messages
                       SET status = CASE WHEN status = 'read' THEN 'read' ELSE 'delivered' END
                       WHERE id = $1 AND conversation_id = $2`, [messageId, conversationId]);
                                    }
                                    const recipientOnline = recipientDeliveredCount > 0 || hasBotMember;
                                    ws.send(JSON.stringify({
                                        type: recipientOnline ? "chat:delivered" : "chat:sent",
                                        payload: {
                                            messageId: msg.payload?.id,
                                            conversationId,
                                            status: recipientOnline ? "delivered" : "sent",
                                        },
                                    }));
                                    if (hasBotMember && msg.payload?.id) {
                                        setTimeout(async () => {
                                            try {
                                                if (database) {
                                                    await database.query("UPDATE app_messages SET status = 'read' WHERE id = $1 AND conversation_id = $2", [msg.payload.id, conversationId]);
                                                }
                                                ws.send(JSON.stringify({
                                                    type: "chat:read",
                                                    payload: {
                                                        conversationId,
                                                        messageIds: [msg.payload.id],
                                                        status: "read",
                                                    },
                                                }));
                                            }
                                            catch { }
                                        }, 250);
                                    }
                                    break;
                                }
                            }
                        }
                        if (database && client.userId) {
                            const targetUserId = msg.payload?.targetUserId;
                            const targetUsername = typeof msg.payload?.targetUsername === "string"
                                ? msg.payload.targetUsername.replace(/^@/, "").trim()
                                : "";
                            if (typeof targetUserId === "string" || targetUsername) {
                                const directConversation = await database.query(`SELECT conversation.id
                   FROM app_conversations conversation
                   JOIN app_conversation_members own
                     ON own.conversation_id = conversation.id
                    AND own.user_id = $1
                   JOIN app_conversation_members peer
                     ON peer.conversation_id = conversation.id
                    AND peer.user_id <> $1
                   JOIN app_users peer_user ON peer_user.id = peer.user_id
                   WHERE conversation.type = 'direct'
                     AND (
                       ($2::uuid IS NOT NULL AND peer.user_id = $2::uuid)
                       OR ($2::uuid IS NULL AND $3::text IS NOT NULL
                           AND lower(peer_user.username) = lower($3::text))
                     )
                   ORDER BY conversation.updated_at DESC
                   LIMIT 1`, [
                                    client.userId,
                                    typeof targetUserId === "string" && /^[0-9a-f-]{36}$/i.test(targetUserId) ? targetUserId : null,
                                    targetUsername || null,
                                ]);
                                const resolvedConversationId = directConversation.rows[0]?.id;
                                if (resolvedConversationId) {
                                    msg.conversationId = resolvedConversationId;
                                    msg.payload = { ...msg.payload, conversationId: resolvedConversationId };
                                    const result = await broadcastToConversation(msg, resolvedConversationId, client.userId, clientId);
                                    if (result.isMember) {
                                        ws.send(JSON.stringify({
                                            type: result.recipientDeliveredCount > 0 ? "chat:delivered" : "chat:sent",
                                            payload: {
                                                messageId: msg.payload?.id,
                                                conversationId: resolvedConversationId,
                                                status: result.recipientDeliveredCount > 0 ? "delivered" : "sent",
                                            },
                                        }));
                                        break;
                                    }
                                }
                                ws.send(JSON.stringify({
                                    type: "chat:sent",
                                    payload: {
                                        messageId: msg.payload?.id,
                                        conversationId: msg.conversationId,
                                        status: "sent",
                                    },
                                }));
                                break;
                            }
                        }
                        const targetUserId = msg.payload?.targetUserId;
                        const targetUsername = typeof msg.payload?.targetUsername === "string"
                            ? msg.payload.targetUsername.replace(/^@/, "").trim().toLowerCase()
                            : "";
                        const targetPhone = msg.payload?.targetPhone ? String(msg.payload.targetPhone).replace(/\D/g, "").slice(-10) : "";
                        let recipientOnline = false;
                        for (const [otherId, otherClient] of clients.entries()) {
                            if (otherId === clientId)
                                continue;
                            const otherPhoneDigits = (otherClient.phone || "").replace(/\D/g, "").slice(-10);
                            const matchUser = targetUserId && otherClient.userId === targetUserId;
                            const matchUsername = targetUsername && otherClient.username?.toLowerCase() === targetUsername;
                            const matchPhone = targetPhone && otherPhoneDigits && otherPhoneDigits === targetPhone;
                            if (matchUser || matchUsername || matchPhone) {
                                recipientOnline = true;
                                if (otherClient.ws.readyState === WebSocket.OPEN) {
                                    try {
                                        otherClient.ws.send(JSON.stringify(msg));
                                    }
                                    catch { }
                                }
                            }
                        }
                        // If it's a broadcast or group room
                        if (!database && !targetUserId && !targetUsername && !targetPhone) {
                            broadcast(msg, clientId);
                            recipientOnline = clients.size > 1;
                        }
                        // Report real delivery status back to sender
                        if (recipientOnline) {
                            ws.send(JSON.stringify({
                                type: "chat:delivered",
                                payload: {
                                    messageId: msg.payload?.id,
                                    conversationId: msg.conversationId,
                                    status: "delivered",
                                },
                            }));
                        }
                        else {
                            ws.send(JSON.stringify({
                                type: "chat:sent",
                                payload: {
                                    messageId: msg.payload?.id,
                                    conversationId: msg.conversationId,
                                    status: "sent",
                                },
                            }));
                        }
                        break;
                    }
                    case "chat:read": {
                        if (!database) {
                            broadcast(msg, clientId);
                            break;
                        }
                        if (!msg.conversationId || !client.userId || !Array.isArray(msg.payload?.messageIds))
                            break;
                        const messageIds = Array.from(new Set(msg.payload.messageIds.filter((id) => typeof id === "string" && /^[0-9a-f-]{36}$/i.test(id)))).slice(0, 100);
                        if (messageIds.length === 0)
                            break;
                        const updated = await database.query(`UPDATE app_message_receipts receipt
               SET delivered_at = CASE
                     WHEN reader.read_receipts_enabled THEN COALESCE(receipt.delivered_at, now())
                     ELSE receipt.delivered_at
                   END,
                   read_at = CASE
                     WHEN reader.read_receipts_enabled THEN COALESCE(receipt.read_at, now())
                     ELSE receipt.read_at
                   END,
                   receipt_state = 'read'
               FROM app_messages message
               JOIN app_users reader
                 ON reader.id = $3
               WHERE receipt.message_id = message.id
                 AND receipt.user_id = reader.id
                 AND message.id = ANY($1::uuid[])
                 AND message.conversation_id = $2
                 AND message.sender_id <> $3
                 AND EXISTS (
                   SELECT 1 FROM app_conversation_members member
                   WHERE member.conversation_id = message.conversation_id AND member.user_id = $3
                 )
               RETURNING receipt.message_id AS id, reader.read_receipts_enabled AS "readReceiptsEnabled"`, [messageIds, msg.conversationId, client.userId]);
                        if (updated.rows.length > 0) {
                            const updatedIds = updated.rows.map((row) => row.id);
                            await database.query(`UPDATE app_messages
                 SET status = CASE WHEN status = 'read' THEN 'read' ELSE 'delivered' END
                 WHERE id = ANY($1::uuid[]) AND conversation_id = $2`, [updatedIds, msg.conversationId]);
                            if (!updated.rows.every((row) => row.readReceiptsEnabled))
                                break;
                            const fullyRead = await database.query(`UPDATE app_messages message
                 SET status = 'read'
                 WHERE message.id = ANY($1::uuid[]) AND message.conversation_id = $2
                   AND EXISTS (
                     SELECT 1
                     FROM app_message_receipts receipt
                     JOIN app_users recipient ON recipient.id = receipt.user_id
                     JOIN app_conversation_members member
                       ON member.conversation_id = message.conversation_id
                      AND member.user_id = receipt.user_id
                     WHERE receipt.message_id = message.id AND recipient.read_receipts_enabled = true
                   )
                   AND NOT EXISTS (
                     SELECT 1
                     FROM app_message_receipts receipt
                     JOIN app_users recipient ON recipient.id = receipt.user_id
                     JOIN app_conversation_members member
                       ON member.conversation_id = message.conversation_id
                      AND member.user_id = receipt.user_id
                     WHERE receipt.message_id = message.id
                       AND recipient.read_receipts_enabled = true
                       AND receipt.receipt_state <> 'read'
                   )
                 RETURNING message.id`, [updatedIds, msg.conversationId]);
                            const fullyReadIds = new Set(fullyRead.rows.map((row) => row.id));
                            const notFullyReadIds = updatedIds.filter((id) => !fullyReadIds.has(id));
                            if (notFullyReadIds.length > 0) {
                                await broadcastToConversation({
                                    type: "chat:read",
                                    conversationId: msg.conversationId,
                                    payload: {
                                        messageIds: notFullyReadIds,
                                        conversationId: msg.conversationId,
                                        readerId: client.userId,
                                        status: "delivered",
                                    },
                                }, msg.conversationId, client.userId, clientId);
                            }
                            if (fullyReadIds.size > 0) {
                                await broadcastToConversation({
                                    type: "chat:read",
                                    conversationId: msg.conversationId,
                                    payload: {
                                        messageIds: [...fullyReadIds],
                                        conversationId: msg.conversationId,
                                        readerId: client.userId,
                                        status: "read",
                                    },
                                }, msg.conversationId, client.userId, clientId);
                            }
                        }
                        break;
                    }
                    case "chat:reaction": {
                        if (!msg.conversationId || !client.userId)
                            break;
                        const messageId = msg.payload?.messageId;
                        const emoji = msg.payload?.emoji;
                        if (typeof messageId !== "string" ||
                            !/^[0-9a-f-]{36}$/i.test(messageId) ||
                            typeof emoji !== "string" ||
                            emoji.length === 0 ||
                            Array.from(emoji).length > 16)
                            break;
                        const isReacting = msg.payload?.isReacting !== false;
                        if (database) {
                            const updated = await persistMessageReaction(database, {
                                messageId,
                                conversationId: msg.conversationId,
                                userId: client.userId,
                                emoji,
                                isReacting,
                            });
                            if (!updated)
                                break;
                        }
                        msg.payload = {
                            ...msg.payload,
                            userId: client.userId,
                            isReacting,
                        };
                        if (database) {
                            await broadcastToConversation(msg, msg.conversationId, client.userId, clientId, false);
                        }
                        else {
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "chat:pin": {
                        if (!msg.conversationId || !client.userId)
                            break;
                        const messageId = msg.payload?.messageId;
                        const isPinned = msg.payload?.isPinned;
                        if (typeof messageId !== "string" ||
                            !/^[0-9a-f-]{36}$/i.test(messageId) ||
                            typeof isPinned !== "boolean")
                            break;
                        if (database) {
                            const savedPin = await database.query(`SELECT metadata->>'isPinned' AS is_pinned
                 FROM app_messages
                 WHERE id = $1 AND conversation_id = $2`, [messageId, msg.conversationId]);
                            if (savedPin.rows[0]?.is_pinned !== String(isPinned))
                                break;
                        }
                        msg.payload = { messageId, conversationId: msg.conversationId, isPinned };
                        const { isMember } = await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                        if (!isMember) {
                            ws.send(JSON.stringify({
                                type: "chat:error",
                                payload: { conversationId: msg.conversationId, messageId, code: "CONVERSATION_NOT_FOUND" },
                            }));
                        }
                        break;
                    }
                    case "chat:status":
                    case "chat:delete":
                    case "chat:clear": {
                        if (database && msg.conversationId && client.userId) {
                            if (msg.type === "chat:status") {
                                const status = msg.payload?.status;
                                if (status !== "delivered")
                                    break;
                                const updated = await database.query(`UPDATE app_message_receipts receipt
                   SET delivered_at = COALESCE(receipt.delivered_at, now()),
                       receipt_state = CASE WHEN receipt.receipt_state = 'read' THEN 'read' ELSE 'delivered' END
                   FROM app_messages message
                   WHERE receipt.message_id = message.id
                     AND receipt.user_id = $3
                     AND message.id = $1
                     AND message.conversation_id = $2
                     AND message.sender_id <> $3
                     AND EXISTS (
                       SELECT 1 FROM app_conversation_members member
                       WHERE member.conversation_id = message.conversation_id AND member.user_id = $3
                     )
                   RETURNING receipt.message_id AS id`, [msg.payload?.messageId, msg.conversationId, client.userId]);
                                if (updated.rows.length === 0)
                                    break;
                                await database.query(`UPDATE app_messages
                   SET status = CASE WHEN status = 'read' THEN 'read' ELSE 'delivered' END
                   WHERE id = $1 AND conversation_id = $2`, [msg.payload?.messageId, msg.conversationId]);
                            }
                            else if (msg.type === "chat:delete") {
                                const messageId = msg.payload?.messageId;
                                if (typeof messageId !== "string" || !/^[0-9a-f-]{36}$/i.test(messageId))
                                    break;
                                const existing = await database.query(`SELECT message.sender_id, message.attachments
                   FROM app_messages message
                   WHERE message.id = $1 AND message.conversation_id = $2 AND message.sender_id = $3
                     AND EXISTS (
                       SELECT 1 FROM app_conversation_members member
                       WHERE member.conversation_id = message.conversation_id AND member.user_id = $3
                     )`, [messageId, msg.conversationId, client.userId]);
                                const message = existing.rows[0];
                                if (!message)
                                    break;
                                try {
                                    await deleteR2Attachments(attachmentStorage, msg.conversationId, message.attachments);
                                }
                                catch (error) {
                                    logger.error({
                                        messageId,
                                        conversationId: msg.conversationId,
                                        errorName: error instanceof Error ? error.name : "UnknownError",
                                    }, "Failed to delete message attachments from Cloudflare R2");
                                    ws.send(JSON.stringify({
                                        type: "chat:error",
                                        payload: {
                                            conversationId: msg.conversationId,
                                            messageId,
                                            code: "ATTACHMENT_DELETE_FAILED",
                                        },
                                    }));
                                    break;
                                }
                                if (msg.payload?.ghostUnsend) {
                                    await database.query("DELETE FROM app_messages WHERE id = $1 AND conversation_id = $2 AND sender_id = $3", [messageId, msg.conversationId, client.userId]);
                                }
                                else {
                                    await database.query(`UPDATE app_messages
                     SET text = '🚫 This message was deleted',
                         metadata = jsonb_set(COALESCE(metadata, '{}'::jsonb), '{isDeleted}', 'true'),
                         attachments = NULL,
                         voice_note = NULL
                     WHERE id = $1 AND conversation_id = $2 AND sender_id = $3`, [messageId, msg.conversationId, client.userId]);
                                }
                            }
                            await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                        }
                        else if (!database) {
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "chat:edit": {
                        if (!msg.conversationId || !client.userId)
                            break;
                        const messageId = msg.payload?.messageId;
                        if (typeof messageId !== "string" || !/^[0-9a-f-]{36}$/i.test(messageId))
                            break;
                        if (database) {
                            const editedMessage = await database.query(`SELECT message.text
                 FROM app_messages message
                 WHERE message.id = $1 AND message.conversation_id = $2
                   AND message.sender_id = $3
                   AND message.metadata->>'isEdited' = 'true'
                   AND COALESCE(message.metadata->>'isDeleted', 'false') <> 'true'`, [messageId, msg.conversationId, client.userId]);
                            if (!editedMessage.rows[0])
                                break;
                            msg.payload = {
                                messageId,
                                conversationId: msg.conversationId,
                                text: editedMessage.rows[0].text,
                                isEdited: true,
                            };
                            const { isMember } = await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                            if (!isMember) {
                                ws.send(JSON.stringify({
                                    type: "chat:error",
                                    payload: { conversationId: msg.conversationId, messageId, code: "CONVERSATION_NOT_FOUND" },
                                }));
                            }
                        }
                        else {
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "chat:poll_vote": {
                        if (!msg.conversationId || !client.userId)
                            break;
                        const messageId = msg.payload?.messageId;
                        const optionId = msg.payload?.optionId;
                        if (typeof messageId !== "string" ||
                            !/^[0-9a-f-]{36}$/i.test(messageId) ||
                            typeof optionId !== "string" ||
                            optionId.length === 0)
                            break;
                        if (database) {
                            const savedMessage = await database.query(`SELECT message.metadata
                 FROM app_messages message
                 WHERE message.id = $1 AND message.conversation_id = $2
                   AND EXISTS (
                     SELECT 1 FROM app_conversation_members member
                     WHERE member.conversation_id = message.conversation_id AND member.user_id = $3
                   )`, [messageId, msg.conversationId, client.userId]);
                            const poll = savedMessage.rows[0]?.metadata?.["poll"];
                            if (!poll || typeof poll !== "object")
                                break;
                            msg.payload = { messageId, conversationId: msg.conversationId, poll };
                            await broadcastToConversation(msg, msg.conversationId, client.userId, clientId);
                        }
                        else {
                            const poll = msg.payload?.poll;
                            if (!poll || typeof poll !== "object")
                                break;
                            msg.payload = { messageId, conversationId: msg.conversationId, poll };
                            broadcast(msg, clientId);
                        }
                        break;
                    }
                    case "game:invite": {
                        const targetUserId = msg.payload?.targetUserId;
                        const rejectInvite = (reason) => {
                            ws.send(JSON.stringify({
                                type: "game:invite:error",
                                payload: { targetUserId, message: reason },
                            }));
                        };
                        if (!client.userId ||
                            typeof targetUserId !== "string" ||
                            !/^[0-9a-f-]{36}$/i.test(targetUserId) ||
                            targetUserId === client.userId ||
                            msg.payload?.gameType !== "tic-tac-toe") {
                            rejectInvite("Choose a valid user to invite.");
                            break;
                        }
                        if (isUserPlaying(client.userId) || isUserPlaying(targetUserId)) {
                            rejectInvite("One of you is already playing another match.");
                            break;
                        }
                        if (Array.from(pendingGameInvites.values()).some((invite) => invite.fromUserId === client.userId ||
                            invite.toUserId === client.userId ||
                            invite.fromUserId === targetUserId ||
                            invite.toUserId === targetUserId)) {
                            rejectInvite("One of you already has a pending game invitation.");
                            break;
                        }
                        if (database) {
                            const target = await database.query("SELECT id FROM app_users WHERE id = $1", [targetUserId]);
                            if (!target.rows[0]) {
                                rejectInvite("That ConnectSphere user could not be found.");
                                break;
                            }
                            const blocked = await database.query(`SELECT 1 FROM app_user_blocks
                 WHERE (blocker_id = $1 AND blocked_id = $2)
                    OR (blocker_id = $2 AND blocked_id = $1)
                 LIMIT 1`, [client.userId, targetUserId]);
                            if (blocked.rows.length > 0) {
                                rejectInvite("You cannot invite this user.");
                                break;
                            }
                        }
                        const targetIsOnline = isRealtimeUserOnline(targetUserId);
                        const inviteId = randomUUID();
                        const timeout = setTimeout(() => {
                            const pending = pendingGameInvites.get(inviteId);
                            if (!pending)
                                return;
                            pendingGameInvites.delete(inviteId);
                            const expiredMessage = {
                                type: "game:invite:expired",
                                payload: { inviteId, targetUserId: pending.toUserId },
                            };
                            sendToUsers(new Set([pending.fromUserId, pending.toUserId]), expiredMessage);
                        }, 15 * 60_000);
                        timeout.unref();
                        pendingGameInvites.set(inviteId, {
                            fromUserId: client.userId,
                            toUserId: targetUserId,
                            fromUser: gamePlayer(client.userId),
                            timeout,
                        });
                        if (targetIsOnline) {
                            sendToUsers(new Set([targetUserId]), {
                                type: "game:invitation",
                                payload: {
                                    inviteId,
                                    gameType: "tic-tac-toe",
                                    fromUser: gamePlayer(client.userId),
                                },
                            });
                        }
                        ws.send(JSON.stringify({
                            type: "game:invite:sent",
                            payload: { inviteId, targetUserId, isOnline: targetIsOnline },
                        }));
                        break;
                    }
                    case "game:invite:respond": {
                        const inviteId = msg.payload?.inviteId;
                        const accepted = msg.payload?.accepted;
                        const invite = typeof inviteId === "string" ? pendingGameInvites.get(inviteId) : undefined;
                        if (!invite || invite.toUserId !== client.userId || typeof accepted !== "boolean") {
                            ws.send(JSON.stringify({
                                type: "game:invite:error",
                                payload: { message: "This game invitation has expired or is no longer available." },
                            }));
                            break;
                        }
                        clearTimeout(invite.timeout);
                        pendingGameInvites.delete(inviteId);
                        if (!accepted) {
                            sendToUsers(new Set([invite.fromUserId]), {
                                type: "game:invite:declined",
                                payload: {
                                    inviteId,
                                    targetUserId: invite.toUserId,
                                    user: gamePlayer(invite.toUserId),
                                },
                            });
                            break;
                        }
                        if (isUserPlaying(invite.fromUserId) || isUserPlaying(invite.toUserId)) {
                            sendToUsers(new Set([invite.fromUserId, invite.toUserId]), {
                                type: "game:invite:error",
                                payload: { message: "One of you is already playing another match." },
                            });
                            break;
                        }
                        if (!isRealtimeUserOnline(invite.fromUserId) || !isRealtimeUserOnline(invite.toUserId)) {
                            sendToUsers(new Set([invite.fromUserId, invite.toUserId]), {
                                type: "game:invite:error",
                                payload: { message: "One of you went offline before the game started." },
                            });
                            break;
                        }
                        const gameId = randomUUID();
                        const game = {
                            players: { X: invite.fromUserId, O: invite.toUserId },
                            board: Array(9).fill(null),
                            currentTurnUserId: invite.fromUserId,
                            winnerUserId: null,
                            isDraw: false,
                        };
                        ticTacToeGames.set(gameId, game);
                        sendToUsers(new Set([invite.fromUserId, invite.toUserId]), {
                            type: "game:started",
                            payload: { ...serializeGame(gameId, game), inviteId },
                        });
                        break;
                    }
                    case "game:move": {
                        const gameId = msg.payload?.gameId;
                        const cellIndex = msg.payload?.cellIndex;
                        const game = typeof gameId === "string" ? ticTacToeGames.get(gameId) : undefined;
                        const playerMark = game?.players.X === client.userId
                            ? "X"
                            : game?.players.O === client.userId
                                ? "O"
                                : null;
                        if (!game ||
                            !playerMark ||
                            !Number.isInteger(cellIndex) ||
                            cellIndex < 0 ||
                            cellIndex > 8 ||
                            game.currentTurnUserId !== client.userId ||
                            game.board[cellIndex] !== null ||
                            game.winnerUserId ||
                            game.isDraw) {
                            ws.send(JSON.stringify({
                                type: "game:move:error",
                                payload: { message: "That move is not available. Wait for your turn and try again." },
                            }));
                            break;
                        }
                        game.board[cellIndex] = playerMark;
                        const winningMark = getTicTacToeWinner(game.board);
                        if (winningMark) {
                            game.winnerUserId = game.players[winningMark];
                            game.currentTurnUserId = null;
                        }
                        else if (game.board.every(Boolean)) {
                            game.isDraw = true;
                            game.currentTurnUserId = null;
                        }
                        else {
                            game.currentTurnUserId = playerMark === "X" ? game.players.O : game.players.X;
                        }
                        sendToUsers(new Set([game.players.X, game.players.O]), {
                            type: "game:state",
                            payload: serializeGame(gameId, game),
                        });
                        if (game.winnerUserId || game.isDraw) {
                            const timeout = setTimeout(() => {
                                ticTacToeGames.delete(gameId);
                                finishedGameTimers.delete(gameId);
                            }, 5 * 60_000);
                            timeout.unref();
                            finishedGameTimers.set(gameId, timeout);
                        }
                        break;
                    }
                    case "call:invite": {
                        if (database && (!msg.callId || !client.userId))
                            break;
                        let targetUserId = typeof msg.payload?.targetUserId === "string" &&
                            /^[0-9a-f-]{36}$/i.test(msg.payload.targetUserId)
                            ? msg.payload.targetUserId
                            : undefined;
                        const targetPhone = msg.payload?.targetPhone ? String(msg.payload.targetPhone).replace(/\D/g, "").slice(-10) : "";
                        if (database && client.userId && !targetUserId && targetPhone.length === 10) {
                            const recipient = await database.query(`SELECT id FROM app_users
                 WHERE right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = $1
                 LIMIT 1`, [targetPhone]);
                            targetUserId = recipient.rows[0]?.id;
                        }
                        if (database && client.userId && (targetUserId || targetPhone) &&
                            (!targetUserId || !(await areUsersConnected(database, client.userId, targetUserId)))) {
                            ws.send(JSON.stringify({
                                type: "call:unavailable",
                                callId: msg.callId,
                                payload: {
                                    callId: msg.callId,
                                    reason: "You can call this person after they accept your connection request.",
                                },
                            }));
                            break;
                        }
                        let targetClient;
                        for (const otherClient of clients.values()) {
                            if (otherClient.userId === client.userId)
                                continue;
                            const otherPhoneDigits = (otherClient.phone || "").replace(/\D/g, "").slice(-10);
                            const matchUser = targetUserId && otherClient.userId === targetUserId;
                            const matchPhone = targetPhone && otherPhoneDigits && otherPhoneDigits === targetPhone;
                            if (matchUser || matchPhone) {
                                targetClient = otherClient;
                                break;
                            }
                        }
                        if (targetClient && targetClient.ws.readyState === WebSocket.OPEN) {
                            if (database && client.userId) {
                                msg.payload = {
                                    ...msg.payload,
                                    fromUser: {
                                        id: client.userId,
                                        username: client.username,
                                        displayName: client.displayName,
                                        avatar: client.avatar,
                                        phone: client.phone,
                                    },
                                };
                            }
                            if (client.userId && targetClient.userId && msg.callId) {
                                callParticipants.set(msg.callId, new Set([client.userId, targetClient.userId]));
                                pendingCallParticipants.delete(msg.callId);
                                activeCallIds.delete(msg.callId);
                                callVideoModes.set(msg.callId, msg.payload?.isVideo !== false);
                                trackPendingCallInvite(msg.callId, client.userId, targetClient.userId, JSON.stringify(msg));
                            }
                            // Recipient is online: forward invite and inform caller that recipient is ringing
                            targetClient.ws.send(JSON.stringify(msg));
                            if (notifyPushToUser && targetClient.userId) {
                                const callerName = client.displayName || client.username || "ConnectSphere user";
                                void notifyPushToUser(targetClient.userId, {
                                    type: "call",
                                    title: msg.payload?.isVideo === false ? "Incoming voice call" : "Incoming video call",
                                    body: `${callerName} is calling you`,
                                    url: "/",
                                    ...(msg.callId ? { callId: msg.callId } : {}),
                                    isVideo: msg.payload?.isVideo !== false,
                                    tag: `call-${msg.callId}`,
                                }).catch((error) => {
                                    logger.warn({
                                        callId: msg.callId,
                                        errorName: error instanceof Error ? error.name : "UnknownError",
                                    }, "Could not send an incoming call push notification");
                                });
                            }
                            ws.send(JSON.stringify({
                                type: "call:ringing",
                                callId: msg.callId,
                            }));
                        }
                        else if (database && msg.callId && client.userId && (targetUserId || targetPhone)) {
                            let recipientUserId = targetUserId;
                            if (!recipientUserId && targetPhone.length === 10) {
                                const recipient = await database.query(`SELECT id FROM app_users
                   WHERE right(regexp_replace(COALESCE(phone, ''), '[^0-9]', '', 'g'), 10) = $1
                   LIMIT 1`, [targetPhone]);
                                recipientUserId = recipient.rows[0]?.id;
                            }
                            const recipient = recipientUserId && /^[0-9a-f-]{36}$/i.test(recipientUserId)
                                ? await database.query("SELECT id FROM app_users WHERE id = $1", [recipientUserId])
                                : { rows: [] };
                            if (recipientUserId && recipient.rows[0] && recipientUserId !== client.userId) {
                                const callerName = client.displayName || client.username || "ConnectSphere user";
                                const callPayload = {
                                    ...msg.payload,
                                    callId: msg.callId,
                                    fromUser: {
                                        id: client.userId,
                                        username: client.username,
                                        displayName: callerName,
                                        avatar: client.avatar,
                                        phone: client.phone,
                                    },
                                };
                                msg.payload = callPayload;
                                const callId = msg.callId;
                                const serializedMessage = JSON.stringify(msg);
                                callParticipants.set(callId, new Set([client.userId, recipientUserId]));
                                pendingCallParticipants.delete(callId);
                                activeCallIds.delete(callId);
                                callVideoModes.set(callId, msg.payload?.isVideo !== false);
                                trackPendingCallInvite(callId, client.userId, recipientUserId, serializedMessage);
                                ws.send(JSON.stringify({
                                    type: "call:ringing",
                                    callId,
                                }));
                                if (notifyPushToUser) {
                                    const notification = {
                                        type: "call",
                                        title: msg.payload?.isVideo === false ? "Incoming voice call" : "Incoming video call",
                                        body: `${callerName} is calling you`,
                                        url: "/",
                                        callId,
                                        isVideo: msg.payload?.isVideo !== false,
                                        tag: `call-${callId}`,
                                    };
                                    void notifyPushToUser(recipientUserId, notification).catch((error) => {
                                        logger.warn({
                                            callId,
                                            errorName: error instanceof Error ? error.name : "UnknownError",
                                        }, "Could not send an incoming call push notification");
                                    });
                                }
                            }
                            else {
                                ws.send(JSON.stringify({
                                    type: "call:unavailable",
                                    callId: msg.callId,
                                    reason: "This user is currently unavailable.",
                                }));
                            }
                        }
                        else if (!targetUserId && !targetPhone && clients.size > 1) {
                            // Group / broadcast call
                            if (client.userId && msg.callId) {
                                const pending = new Set();
                                for (const callClient of clients.values()) {
                                    if (!callClient.userId || callClient.userId === client.userId)
                                        continue;
                                    if (!database || (await areUsersConnected(database, client.userId, callClient.userId))) {
                                        pending.add(callClient.userId);
                                    }
                                }
                                if (pending.size === 0) {
                                    ws.send(JSON.stringify({
                                        type: "call:unavailable",
                                        callId: msg.callId,
                                        payload: {
                                            callId: msg.callId,
                                            reason: "Connect with someone before starting a group call.",
                                        },
                                    }));
                                    break;
                                }
                                if (pending.size + 1 > maxCallParticipants) {
                                    ws.send(JSON.stringify({
                                        type: "call:unavailable",
                                        callId: msg.callId,
                                        reason: `Group calls are limited to ${maxCallParticipants} participants.`,
                                    }));
                                    break;
                                }
                                callParticipants.set(msg.callId, new Set([client.userId]));
                                pendingCallParticipants.set(msg.callId, pending);
                                activeCallIds.delete(msg.callId);
                                callVideoModes.set(msg.callId, msg.payload?.isVideo !== false);
                                if (database) {
                                    msg.payload = {
                                        ...msg.payload,
                                        fromUser: {
                                            id: client.userId,
                                            username: client.username,
                                            displayName: client.displayName,
                                            avatar: client.avatar,
                                            phone: client.phone,
                                        },
                                    };
                                }
                                const raw = JSON.stringify(msg);
                                for (const callClient of clients.values()) {
                                    if (callClient.userId && pending.has(callClient.userId) &&
                                        callClient.ws.readyState === WebSocket.OPEN) {
                                        callClient.ws.send(raw);
                                    }
                                }
                            }
                            else {
                                broadcast(msg, clientId);
                            }
                        }
                        else {
                            // Recipient is OFFLINE
                            ws.send(JSON.stringify({
                                type: "call:unavailable",
                                callId: msg.callId,
                                reason: "User is currently offline.",
                            }));
                        }
                        break;
                    }
                    case "call:add-participant": {
                        const callId = msg.callId;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        const targetUserId = msg.payload?.targetUserId;
                        const targetPhone = msg.payload?.targetPhone
                            ? String(msg.payload.targetPhone).replace(/\D/g, "").slice(-10)
                            : "";
                        const fail = (reason) => {
                            ws.send(JSON.stringify({
                                type: "call:add-participant:error",
                                callId,
                                payload: {
                                    callId,
                                    reason,
                                    ...(typeof targetUserId === "string" ? { targetUserId } : {}),
                                },
                            }));
                        };
                        if (!callId ||
                            !client.userId ||
                            !activeCallIds.has(callId) ||
                            !participants?.has(client.userId)) {
                            fail("You can only invite people to a call you have joined.");
                            break;
                        }
                        if (!targetUserId && !targetPhone) {
                            fail("Choose a contact to invite.");
                            break;
                        }
                        let targetClient;
                        for (const otherClient of clients.values()) {
                            if (otherClient.userId === client.userId)
                                continue;
                            const phoneDigits = (otherClient.phone || "").replace(/\D/g, "").slice(-10);
                            if ((targetUserId && otherClient.userId === targetUserId) ||
                                (targetPhone && phoneDigits && phoneDigits === targetPhone)) {
                                targetClient = otherClient;
                                break;
                            }
                        }
                        if (!targetClient?.userId) {
                            fail("This contact is offline and cannot join right now.");
                            break;
                        }
                        if (database && !(await areUsersConnected(database, client.userId, targetClient.userId))) {
                            fail("You can invite this person after they accept your connection request.");
                            break;
                        }
                        if (participants.has(targetClient.userId)) {
                            fail("This person is already in the call.");
                            break;
                        }
                        const pending = pendingCallParticipants.get(callId) ?? new Set();
                        if (pending.has(targetClient.userId)) {
                            fail("This person has already been invited.");
                            break;
                        }
                        if (participants.size + pending.size >= maxCallParticipants) {
                            fail("This call has reached its 10-person limit.");
                            break;
                        }
                        pending.add(targetClient.userId);
                        pendingCallParticipants.set(callId, pending);
                        targetClient.ws.send(JSON.stringify({
                            type: "call:invite",
                            callId,
                            payload: {
                                callId,
                                peerName: client.displayName || client.username || "Call participant",
                                peerAvatar: client.avatar || "/avatars/boy.png",
                                isVideo: callVideoModes.get(callId) ?? true,
                                groupInvite: true,
                                fromUser: {
                                    id: client.userId,
                                    username: client.username,
                                    displayName: client.displayName,
                                    avatar: client.avatar,
                                    phone: client.phone,
                                },
                            },
                        }));
                        sendToCallParticipants(callId, "call:participant-invited", {
                            participant: {
                                id: targetClient.userId,
                                displayName: targetClient.displayName || targetClient.username || "Participant",
                                avatar: targetClient.avatar || "/avatars/boy.png",
                            },
                        });
                        break;
                    }
                    case "call:chat": {
                        const callId = msg.callId;
                        const messageId = msg.payload?.id;
                        const text = msg.payload?.text;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        if (!callId ||
                            !client.userId ||
                            !participants?.has(client.userId) ||
                            !activeCallIds.has(callId) ||
                            typeof messageId !== "string" ||
                            !/^[0-9a-f-]{36}$/i.test(messageId) ||
                            typeof text !== "string" ||
                            text.trim().length === 0 ||
                            text.length > 1000) {
                            break;
                        }
                        msg.payload = {
                            callId,
                            id: messageId,
                            text,
                            senderId: client.userId,
                            senderName: client.displayName || client.username || "Participant",
                            sentAt: Date.now(),
                        };
                        const raw = JSON.stringify(msg);
                        for (const otherClient of clients.values()) {
                            if (otherClient.id !== clientId &&
                                otherClient.userId &&
                                participants.has(otherClient.userId) &&
                                otherClient.ws.readyState === WebSocket.OPEN) {
                                otherClient.ws.send(raw);
                            }
                        }
                        break;
                    }
                    case "call:resume": {
                        const callId = msg.callId;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        if (!callId ||
                            !client.userId ||
                            !participants?.has(client.userId) ||
                            (!activeCallIds.has(callId) && !pendingCallInvites.has(callId))) {
                            ws.send(JSON.stringify({
                                type: "call:resume:unavailable",
                                callId,
                                payload: { callId, reason: "This call is no longer available." },
                            }));
                            break;
                        }
                        const reconnectTimers = callReconnectTimers.get(callId);
                        const reconnectTimer = reconnectTimers?.get(client.userId);
                        if (reconnectTimer)
                            clearTimeout(reconnectTimer);
                        reconnectTimers?.delete(client.userId);
                        if (reconnectTimers?.size === 0)
                            callReconnectTimers.delete(callId);
                        const accepted = activeCallIds.has(callId);
                        ws.send(JSON.stringify({
                            type: "call:resume:ready",
                            callId,
                            payload: { callId, accepted },
                        }));
                        if (accepted) {
                            sendToCallParticipants(callId, "call:participant-rejoined", { participantId: client.userId }, clientId);
                            sendParticipantSnapshot(callId);
                        }
                        break;
                    }
                    case "call:ready":
                    case "call:accept": {
                        logger.info({ type: msg.type, callId: msg.callId }, "WebRTC signaling event relayed");
                        const callId = msg.callId;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        const pending = callId ? pendingCallParticipants.get(callId) : undefined;
                        const isPendingParticipant = Boolean(msg.type === "call:accept" && client.userId && pending?.has(client.userId));
                        if (!callId)
                            break;
                        if (!client.userId || !participants) {
                            if (database)
                                break;
                            broadcast(msg, clientId);
                            if (msg.type === "call:accept")
                                activeCallIds.add(callId);
                            break;
                        }
                        if (!participants.has(client.userId) && !isPendingParticipant)
                            break;
                        if (msg.type === "call:ready" && !activeCallIds.has(callId))
                            break;
                        if (isPendingParticipant) {
                            if (participants.size >= maxCallParticipants) {
                                pending?.delete(client.userId);
                                ws.send(JSON.stringify({
                                    type: "call:add-participant:error",
                                    callId,
                                    payload: { callId, reason: "This call has reached its 10-person limit." },
                                }));
                                break;
                            }
                            participants.add(client.userId);
                            pending?.delete(client.userId);
                            if (pending?.size === 0)
                                pendingCallParticipants.delete(callId);
                        }
                        if (msg.type === "call:accept") {
                            const pendingInvite = pendingCallInvites.get(callId);
                            if (pendingInvite?.recipientUserId === client.userId) {
                                clearTimeout(pendingInvite.timeout);
                                pendingCallInvites.delete(callId);
                                dismissCallPush(client.userId, callId);
                            }
                            activeCallIds.add(callId);
                        }
                        msg.payload = { ...msg.payload, fromUserId: client.userId };
                        const raw = JSON.stringify(msg);
                        for (const [otherClientId, otherClient] of clients) {
                            if (otherClientId !== clientId &&
                                otherClient.userId &&
                                participants.has(otherClient.userId) &&
                                otherClient.ws.readyState === WebSocket.OPEN) {
                                otherClient.ws.send(raw);
                            }
                        }
                        if (msg.type === "call:accept")
                            sendParticipantSnapshot(callId);
                        break;
                    }
                    case "call:decline":
                    case "call:hangup": {
                        const callId = msg.callId;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        const pending = callId ? pendingCallParticipants.get(callId) : undefined;
                        if (!callId || !client.userId || !participants) {
                            if (!database && callId)
                                broadcast(msg, clientId);
                            break;
                        }
                        const pendingInvite = pendingCallInvites.get(callId);
                        if (pendingInvite &&
                            ((msg.type === "call:hangup" && pendingInvite.callerUserId === client.userId) ||
                                (msg.type === "call:decline" && pendingInvite.recipientUserId === client.userId))) {
                            dismissCallPush(pendingInvite.recipientUserId, callId);
                        }
                        if (msg.type === "call:decline" && pending?.delete(client.userId)) {
                            sendToCallParticipants(callId, "call:participant-declined", {
                                participantId: client.userId,
                            });
                            if (pending.size === 0)
                                pendingCallParticipants.delete(callId);
                            break;
                        }
                        if (!participants.has(client.userId))
                            break;
                        if (msg.type === "call:decline" && !activeCallIds.has(callId)) {
                            sendToCallParticipants(callId, "call:decline", {
                                ...msg.payload,
                                fromUserId: client.userId,
                            }, clientId);
                            clearCall(callId);
                            break;
                        }
                        if (msg.type === "call:hangup" || msg.type === "call:decline") {
                            participants.delete(client.userId);
                            if (participants.size <= 1) {
                                sendToCallParticipants(callId, "call:hangup", {
                                    fromUserId: client.userId,
                                });
                                for (const pendingUserId of pending ?? []) {
                                    for (const pendingClient of clients.values()) {
                                        if (pendingClient.userId === pendingUserId && pendingClient.ws.readyState === WebSocket.OPEN) {
                                            pendingClient.ws.send(JSON.stringify({
                                                type: "call:hangup",
                                                callId,
                                                payload: { callId },
                                            }));
                                        }
                                    }
                                }
                                clearCall(callId);
                            }
                            else {
                                sendToCallParticipants(callId, "call:participant-left", {
                                    participantId: client.userId,
                                });
                                sendParticipantSnapshot(callId);
                            }
                        }
                        break;
                    }
                    case "webrtc:signal": {
                        const callId = msg.callId;
                        const participants = callId ? callParticipants.get(callId) : undefined;
                        const targetUserId = msg.payload?.toUserId;
                        if (!callId)
                            break;
                        if (!client.userId) {
                            if (!database)
                                broadcast(msg, clientId);
                            break;
                        }
                        if (!participants) {
                            if (!database)
                                broadcast(msg, clientId);
                            break;
                        }
                        if (!participants.has(client.userId) ||
                            !activeCallIds.has(callId) ||
                            (participants.size > 2 && typeof targetUserId !== "string") ||
                            (typeof targetUserId === "string" &&
                                (targetUserId === client.userId || !participants.has(targetUserId)))) {
                            break;
                        }
                        msg.payload = {
                            ...msg.payload,
                            fromUserId: client.userId,
                            toUserId: targetUserId,
                        };
                        const raw = JSON.stringify(msg);
                        for (const [otherClientId, otherClient] of clients) {
                            if (otherClientId !== clientId &&
                                otherClient.userId &&
                                (targetUserId ? otherClient.userId === targetUserId : participants.has(otherClient.userId)) &&
                                otherClient.ws.readyState === WebSocket.OPEN) {
                                otherClient.ws.send(raw);
                            }
                        }
                        break;
                    }
                    case "whiteboard:stroke":
                    case "whiteboard:clear":
                    case "whiteboard:snapshot": {
                        if (msg.callId) {
                            const participants = callParticipants.get(msg.callId);
                            if (!client.userId || !activeCallIds.has(msg.callId) || !participants?.has(client.userId))
                                break;
                            sendToCallParticipants(msg.callId, msg.type, msg.payload ?? {}, clientId);
                        }
                        else {
                            await relayWorkspaceEvent(msg, client, clientId);
                        }
                        break;
                    }
                    case "collab:notes":
                    case "collab:task":
                    case "collab:sticky":
                        {
                            if (msg.callId) {
                                const participants = callParticipants.get(msg.callId);
                                if (!client.userId || !activeCallIds.has(msg.callId) || !participants?.has(client.userId))
                                    break;
                                sendToCallParticipants(msg.callId, msg.type, msg.payload ?? {}, clientId);
                            }
                            else {
                                await relayWorkspaceEvent(msg, client, clientId);
                            }
                            break;
                        }
                    case "telemetry:sample": {
                        if (msg.payload?.sample) {
                            const est = pcrEstimator.addSample(msg.payload.sample);
                            ws.send(JSON.stringify({
                                type: "telemetry:estimate",
                                payload: { estimate: est },
                            }));
                        }
                        break;
                    }
                    case "story:post": {
                        if (!database || !client.userId)
                            break;
                        const storyId = z.string().uuid().safeParse(msg.payload?.story?.id);
                        if (!storyId.success)
                            break;
                        const storyResult = await database.query(`SELECT story.content, user_profile.display_name AS "displayName",
                      user_profile.username
               FROM app_stories story
               JOIN app_users user_profile ON user_profile.id = story.owner_user_id
               WHERE story.id = $1 AND story.owner_user_id = $2
                 AND story.expires_at > now()`, [storyId.data, client.userId]);
                        const story = storyResult.rows[0];
                        if (!story)
                            break;
                        const audience = story.content["audience"] === "close_friends"
                            ? "close_friends"
                            : "connections";
                        const recipients = await database.query(`SELECT CASE
                        WHEN connection.user_low = $1 THEN connection.user_high
                        ELSE connection.user_low
                      END AS id
               FROM app_user_connections connection
               WHERE (connection.user_low = $1 OR connection.user_high = $1)
                 AND NOT EXISTS (
                   SELECT 1 FROM app_user_blocks block
                   WHERE (block.blocker_id = $1 AND block.blocked_id =
                     CASE WHEN connection.user_low = $1 THEN connection.user_high ELSE connection.user_low END)
                      OR (block.blocker_id =
                        CASE WHEN connection.user_low = $1 THEN connection.user_high ELSE connection.user_low END
                        AND block.blocked_id = $1)
                 )
                 AND (
                   $2 = 'connections'
                   OR EXISTS (
                     SELECT 1 FROM app_user_close_friends close_friend
                     WHERE close_friend.owner_user_id = $1
                       AND close_friend.friend_user_id =
                         CASE WHEN connection.user_low = $1 THEN connection.user_high ELSE connection.user_low END
                   )
                 )`, [client.userId, audience]);
                        sendToUsers(new Set(recipients.rows.map((recipient) => recipient.id)), {
                            ...msg,
                            payload: {
                                author: story.displayName,
                                authorId: client.userId,
                                authorUsername: story.username,
                                story: { ...story.content, id: storyId.data },
                            },
                        });
                        break;
                    }
                    case "story:reaction":
                    case "story:view": {
                        broadcast(msg, clientId);
                        break;
                    }
                    default: {
                        if (!database)
                            broadcast(msg, clientId);
                        break;
                    }
                }
            }
            catch (err) {
                logger.warn({ clientId, error: err instanceof Error ? err.message : "Parse error" }, "Invalid WebSocket message");
            }
        });
        ws.on("close", () => {
            const wasTracked = clients.delete(clientId);
            if (wasTracked)
                markUserOfflineIfDisconnected(client.userId);
            if (client.userId) {
                const stillOnline = Array.from(clients.values()).some((connected) => connected.userId === client.userId && connected.ws.readyState === WebSocket.OPEN);
                if (!stillOnline) {
                    for (const [inviteId, invite] of pendingGameInvites) {
                        if (invite.fromUserId !== client.userId && invite.toUserId !== client.userId)
                            continue;
                        clearTimeout(invite.timeout);
                        pendingGameInvites.delete(inviteId);
                        const otherUserId = invite.fromUserId === client.userId ? invite.toUserId : invite.fromUserId;
                        sendToUsers(new Set([otherUserId]), {
                            type: "game:invite:expired",
                            payload: { inviteId, targetUserId: invite.toUserId },
                        });
                    }
                    for (const [gameId, game] of ticTacToeGames) {
                        if (game.winnerUserId ||
                            game.isDraw ||
                            (game.players.X !== client.userId && game.players.O !== client.userId))
                            continue;
                        ticTacToeGames.delete(gameId);
                        sendToUsers(new Set([
                            game.players.X === client.userId ? game.players.O : game.players.X,
                        ]), {
                            type: "game:opponent-left",
                            payload: { gameId },
                        });
                    }
                }
                for (const [callId, participants] of callParticipants) {
                    const stillConnected = Array.from(clients.values()).some((connected) => connected.userId === client.userId);
                    if (stillConnected)
                        continue;
                    if (!activeCallIds.has(callId) && pendingCallInvites.has(callId))
                        continue;
                    const pending = pendingCallParticipants.get(callId);
                    if (pending?.delete(client.userId)) {
                        sendToCallParticipants(callId, "call:participant-declined", {
                            participantId: client.userId,
                        });
                        if (pending.size === 0)
                            pendingCallParticipants.delete(callId);
                    }
                    if (!participants.has(client.userId))
                        continue;
                    if (activeCallIds.has(callId)) {
                        scheduleCallParticipantDisconnect(callId, client.userId);
                        continue;
                    }
                    if (!participants.delete(client.userId))
                        continue;
                    if (participants.size <= 1) {
                        sendToCallParticipants(callId, "call:hangup", {
                            participantId: client.userId,
                        });
                        const pendingInvite = pendingCallInvites.get(callId);
                        if (pendingInvite?.callerUserId === client.userId) {
                            dismissCallPush(pendingInvite.recipientUserId, callId);
                        }
                        clearCall(callId);
                    }
                    else {
                        sendToCallParticipants(callId, "call:participant-left", {
                            participantId: client.userId,
                        });
                        sendParticipantSnapshot(callId);
                    }
                }
            }
            logger.info({ clientId, userId: client.userId }, "WebSocket client disconnected");
            if (wasTracked)
                broadcastPresence();
        });
        ws.on("error", (err) => {
            logger.error({ clientId, error: err.message }, "WebSocket client error");
        });
    });
    // Keep-alive heartbeat interval (25 seconds)
    const heartbeatInterval = setInterval(() => {
        let presenceChanged = false;
        for (const [clientId, client] of clients.entries()) {
            if (!client.isAlive) {
                logger.info({ clientId }, "Terminating inactive WebSocket client");
                client.ws.terminate();
                clients.delete(clientId);
                markUserOfflineIfDisconnected(client.userId);
                presenceChanged ||= Boolean(client.userId);
                continue;
            }
            client.isAlive = false;
            try {
                client.ws.ping();
            }
            catch {
                client.ws.terminate();
                clients.delete(clientId);
                markUserOfflineIfDisconnected(client.userId);
                presenceChanged ||= Boolean(client.userId);
            }
        }
        if (presenceChanged)
            broadcastPresence();
    }, 25_000);
    function shutdown() {
        clearInterval(heartbeatInterval);
        for (const callId of callParticipants.keys())
            clearCall(callId);
        for (const invite of pendingGameInvites.values())
            clearTimeout(invite.timeout);
        pendingGameInvites.clear();
        for (const timeout of finishedGameTimers.values())
            clearTimeout(timeout);
        finishedGameTimers.clear();
        for (const client of clients.values()) {
            try {
                client.ws.close(1001, "Server shutting down");
            }
            catch { }
        }
        wss.close();
    }
    return {
        wss,
        clients,
        shutdown,
        invalidateWorkspaceMemberships,
        broadcastReadReceipt,
        broadcastScheduledMessage,
        broadcastMessageDeleted,
        broadcastMessageReaction,
    };
}

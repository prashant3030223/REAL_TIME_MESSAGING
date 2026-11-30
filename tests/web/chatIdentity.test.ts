import test from "node:test";
import assert from "node:assert/strict";
import { findLocalConversation } from "../../apps/web/src/services/chatIdentity.js";

test("conversation hydration finds the saved local nickname by conversation or peer ID", () => {
  const savedChats = [
    { conversationId: "conversation-1", peerUserId: "peer-1", nick: "Don" },
    { conversationId: "legacy-conversation", peerUserId: "peer-2", nick: "King" },
  ];
  const byConversationId = new Map(
    savedChats
      .filter((chat) => chat.conversationId)
      .map((chat) => [chat.conversationId, chat]),
  );
  const byPeerUserId = new Map(
    savedChats
      .filter((chat) => chat.peerUserId)
      .map((chat) => [chat.peerUserId, chat]),
  );

  assert.equal(
    findLocalConversation(byConversationId, byPeerUserId, "conversation-1", "changed-peer")?.nick,
    "Don",
  );
  assert.equal(
    findLocalConversation(byConversationId, byPeerUserId, "new-server-id", "peer-2")?.nick,
    "King",
  );
  assert.equal(
    findLocalConversation(byConversationId, byPeerUserId, "unknown", "unknown"),
    undefined,
  );
});

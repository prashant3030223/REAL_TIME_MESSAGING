import test from "node:test";
import assert from "node:assert/strict";
import {
  updateConversationForIncomingMessage,
  type IncomingConversationMessage,
} from "../../apps/web/src/services/conversationMessages.js";

test("incoming group messages update only their exact conversation and deduplicate by message ID", () => {
  const conversations = [
    {
      conversationId: "direct-1",
      type: "dm",
      msgs: [{ id: "existing-dm-message" }],
      last: "Old direct preview",
      t: "10:00 AM",
      u: 1,
    },
    {
      conversationId: "group-1",
      type: "group",
      msgs: [],
      last: "Old group preview",
      t: "9:00 AM",
      u: 0,
    },
  ];
  const event: IncomingConversationMessage = {
    id: "group-message-1",
    conversationId: "group-1",
    conversationType: "group",
    text: "Team update",
  };
  const message = { id: event.id, text: event.text, type: "in" as const };
  const options = {
    isVisible: false,
    unreadIncrement: 1,
    timestamp: "2026-01-02T03:04:05.000Z",
    timestampLabel: "3:04 AM",
  };

  const updated = updateConversationForIncomingMessage(conversations, event, message, options);
  assert.equal(updated[0]?.conversationId, "group-1");
  assert.equal(updated[0]?.last, "Team update");
  assert.equal(updated[0]?.u, 1);
  assert.deepEqual(updated[0]?.msgs.map((item) => item.id), ["group-message-1"]);
  assert.equal(updated[1]?.conversationId, "direct-1");
  assert.equal(updated[1]?.last, "Old direct preview");
  assert.equal(updated[1]?.u, 1);

  const duplicate = updateConversationForIncomingMessage(updated, event, message, options);
  assert.equal(duplicate, updated);
  assert.equal(duplicate[0]?.u, 1);
  assert.equal(duplicate[0]?.msgs.length, 1);
});

test("incoming messages for unknown or mismatched conversations do not create or alter chats", () => {
  const conversations = [{
    conversationId: "direct-1",
    type: "dm",
    msgs: [],
    last: "Existing preview",
    t: "10:00 AM",
    u: 0,
  }];
  const event: IncomingConversationMessage = {
    id: "message-1",
    conversationId: "group-1",
    conversationType: "group",
    text: "Must not become a direct message",
  };
  const message = { id: event.id };
  const options = {
    isVisible: false,
    unreadIncrement: 1,
    timestamp: "2026-01-02T03:04:05.000Z",
    timestampLabel: "3:04 AM",
  };

  assert.equal(
    updateConversationForIncomingMessage(conversations, event, message, options),
    conversations,
  );
  assert.equal(
    updateConversationForIncomingMessage(
      conversations,
      { ...event, conversationId: "direct-1" },
      message,
      options,
    ),
    conversations,
  );
});

test("a message in the visible exact conversation clears its unread count", () => {
  const conversations = [{
    conversationId: "direct-1",
    type: "dm",
    msgs: [],
    last: "Old preview",
    t: "10:00 AM",
    u: 3,
  }];
  const event: IncomingConversationMessage = {
    id: "visible-message",
    conversationId: "direct-1",
    conversationType: "direct",
    text: "Visible update",
  };
  const updated = updateConversationForIncomingMessage(
    conversations,
    event,
    { id: event.id },
    {
      currentConversationId: "direct-1",
      isVisible: true,
      unreadIncrement: 1,
      timestamp: "2026-01-02T03:04:05.000Z",
      timestampLabel: "3:04 AM",
    },
  );
  assert.equal(updated[0]?.u, 0);
  assert.equal(updated[0]?.last, "Visible update");
});

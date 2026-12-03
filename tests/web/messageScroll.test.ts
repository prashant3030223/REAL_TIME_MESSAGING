import test from "node:test";
import assert from "node:assert/strict";
import { shouldFollowMessageListChange } from "../../apps/web/src/services/messageScroll.js";

test("does not jump to the bottom when older messages are prepended", () => {
  assert.equal(shouldFollowMessageListChange({
    previousMessageCount: 20,
    messageCount: 40,
    previousLastMessageId: "latest",
    lastMessageId: "latest",
    isNearBottom: true,
  }), false);
});

test("follows newly appended messages only when the reader is near the bottom", () => {
  const change = {
    previousMessageCount: 20,
    messageCount: 21,
    previousLastMessageId: "latest",
    lastMessageId: "newest",
  };

  assert.equal(shouldFollowMessageListChange({ ...change, isNearBottom: true }), true);
  assert.equal(shouldFollowMessageListChange({ ...change, isNearBottom: false }), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import { selectChatMessageLayout } from "../../apps/web/src/services/chatMessageLayout.js";

const now = new Date(2026, 11, 2, 12);

test("message layout clusters consecutive senders within five minutes and separates directions", () => {
  const layout = selectChatMessageLayout([
    { type: "in", senderId: "peer", createdAt: "2026-12-02T10:00:00.000Z" },
    { type: "in", senderId: "peer", createdAt: "2026-12-02T10:04:59.000Z" },
    { type: "in", senderId: "peer", createdAt: "2026-12-02T10:10:00.000Z" },
    { type: "me", senderId: "me", createdAt: "2026-12-02T10:11:00.000Z" },
  ], "me", false, now);

  assert.deepEqual(layout.map((item) => item.clusterPosition), ["first", "last", "single", "single"]);
  assert.deepEqual(layout.map((item) => item.isOutgoing), [false, false, false, true]);
});

test("group layout shows a name on the first incoming bubble and avatar on the last", () => {
  const layout = selectChatMessageLayout([
    { type: "in", senderId: "member-1", senderName: "Asha", createdAt: "2026-12-02T10:00:00.000Z" },
    { type: "in", senderId: "member-1", senderName: "Asha", createdAt: "2026-12-02T10:01:00.000Z" },
    { type: "in", senderId: "member-2", senderName: "Ravi", createdAt: "2026-12-02T10:02:00.000Z" },
  ], "me", true, now);

  assert.deepEqual(layout.map((item) => item.showSenderName), [true, false, true]);
  assert.deepEqual(layout.map((item) => item.showSenderAvatar), [false, true, true]);
  assert.equal(layout[0]?.senderColorIndex, layout[1]?.senderColorIndex);
});

test("message layout inserts local date dividers and avoids clustering across local dates", () => {
  const layout = selectChatMessageLayout([
    { type: "in", senderId: "peer", createdAt: new Date(2026, 11, 1, 23, 59).toISOString() },
    { type: "in", senderId: "peer", createdAt: new Date(2026, 11, 2, 0, 1).toISOString() },
  ], "me", false, now);

  assert.deepEqual(layout.map((item) => item.clusterPosition), ["single", "single"]);
  assert.equal(layout[0]?.dateDivider, "Yesterday");
  assert.equal(layout[1]?.dateDivider, "Today");
});

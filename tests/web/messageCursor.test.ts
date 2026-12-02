import test from "node:test";
import assert from "node:assert/strict";
import {
  decodeMessageSyncCursor,
  encodeMessageSyncCursor,
  getMessageSyncCursor,
} from "../../apps/web/src/services/messageCursor.js";

test("message delta cursors encode and decode in the API's base64url format", () => {
  const cursor = {
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-01-02T03:04:05.000Z",
  };
  assert.deepEqual(decodeMessageSyncCursor(encodeMessageSyncCursor(cursor)), cursor);
  assert.equal(decodeMessageSyncCursor("invalid"), null);
});

test("message delta cursor selects the latest message or the list preview timestamp", () => {
  const older = {
    id: "00000000-0000-4000-8000-000000000001",
    createdAt: "2026-01-02T03:04:05.000Z",
  };
  const newer = {
    id: "00000000-0000-4000-8000-000000000002",
    createdAt: "2026-01-02T03:05:05.000Z",
  };
  assert.deepEqual(getMessageSyncCursor([newer, older]), newer);
  assert.deepEqual(
    getMessageSyncCursor([], "2026-01-02T03:06:05.000Z"),
    {
      id: "00000000-0000-0000-0000-000000000000",
      createdAt: "2026-01-02T03:06:05.000Z",
    },
  );
  assert.equal(getMessageSyncCursor([]), null);
});

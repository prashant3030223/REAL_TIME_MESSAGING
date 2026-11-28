import test from "node:test";
import assert from "node:assert/strict";
import { isRemoteReaction, updateMessageReaction } from "../../apps/web/src/services/reactions.js";

test("reaction feedback ignores self echoes while identity is loading or casing differs", () => {
  assert.equal(isRemoteReaction("user-1", null), false);
  assert.equal(isRemoteReaction("ABC-123", "abc-123"), false);
  assert.equal(isRemoteReaction("user-2", "user-1"), true);
  assert.equal(isRemoteReaction("different-server-id", "user-1", true), false);
});

test("adding a reaction does not remove a user's other emoji reactions", () => {
  const reactions = updateMessageReaction(
    { "👍": ["user-1", "user-2"], "❤️": ["user-1"], "🙏": ["user-3"] },
    "❤️",
    "user-1",
    true,
  );

  assert.deepEqual(reactions, {
    "👍": ["user-1", "user-2"],
    "❤️": ["user-1"],
    "🙏": ["user-3"],
  });
});

test("a user can add a new emoji reaction when that emoji is not on the message yet", () => {
  const reactions = updateMessageReaction(undefined, "👍", "user-1", true);

  assert.deepEqual(reactions, { "👍": ["user-1"] });
});

test("a user can remove one emoji without removing their other emoji reactions", () => {
  const reactions = updateMessageReaction(
    { "👍": ["user-1", "user-2"], "❤️": ["user-1"] },
    "❤️",
    "user-1",
    false,
  );

  assert.deepEqual(reactions, { "👍": ["user-1", "user-2"] });
});

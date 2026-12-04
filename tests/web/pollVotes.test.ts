import test from "node:test";
import assert from "node:assert/strict";
import { restorePollVote, togglePollVote } from "../../apps/web/src/services/pollVotes.js";

test("single-choice votes move between options and can be removed", () => {
  const options = [
    { id: "option-a", votes: ["user-1"] },
    { id: "option-b", votes: ["user-2"] },
  ];

  const moved = togglePollVote(options, "option-b", "user-1", false);
  assert.ok(moved);
  assert.deepEqual(moved, [
    { id: "option-a", votes: [] },
    { id: "option-b", votes: ["user-2", "user-1"] },
  ]);
  assert.deepEqual(togglePollVote(moved, "option-b", "user-1", false), [
    { id: "option-a", votes: [] },
    { id: "option-b", votes: ["user-2"] },
  ]);
});

test("failed optimistic votes restore only the voter's previous choices", () => {
  const original = [
    { id: "option-a", votes: ["user-1", "user-2"] },
    { id: "option-b", votes: [] },
  ];
  const current = [
    { id: "option-a", votes: ["user-2", "user-3"] },
    { id: "option-b", votes: ["user-1", "user-4"] },
  ];

  assert.deepEqual(restorePollVote(current, original, "user-1"), [
    { id: "option-a", votes: ["user-2", "user-3", "user-1"] },
    { id: "option-b", votes: ["user-4"] },
  ]);
});

test("multiple-choice votes preserve other selections", () => {
  const options = [
    { id: "option-a", votes: ["user-1"] },
    { id: "option-b", votes: [] },
  ];

  assert.deepEqual(togglePollVote(options, "option-b", "user-1", true), [
    { id: "option-a", votes: ["user-1"] },
    { id: "option-b", votes: ["user-1"] },
  ]);
});

test("invalid options do not change poll votes", () => {
  assert.equal(togglePollVote([{ id: "option-a", votes: [] }], "missing", "user-1", false), null);
});

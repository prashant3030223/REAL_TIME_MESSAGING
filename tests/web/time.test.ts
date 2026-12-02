import test from "node:test";
import assert from "node:assert/strict";
import { formatMessageDateDivider } from "../../apps/web/src/services/time.js";

test("message date dividers label today and yesterday relative to the local day", () => {
  const now = new Date(2026, 11, 2, 12);

  assert.equal(formatMessageDateDivider(new Date(2026, 11, 2, 7).toISOString(), now), "Today");
  assert.equal(formatMessageDateDivider(new Date(2026, 11, 1, 23).toISOString(), now), "Yesterday");
});

test("message date dividers show weekdays this week and calendar dates for older messages", () => {
  const now = new Date(2026, 11, 2, 12);

  assert.equal(formatMessageDateDivider(new Date(2026, 10, 30, 12).toISOString(), now), "Monday");
  assert.match(formatMessageDateDivider(new Date(2026, 10, 22, 12).toISOString(), now), /November 22/);
  assert.match(formatMessageDateDivider(new Date(2025, 10, 30, 12).toISOString(), now), /2025/);
  assert.equal(formatMessageDateDivider("not-a-date", now), "");
});

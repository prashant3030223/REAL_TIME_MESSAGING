import assert from "node:assert/strict";
import test from "node:test";
import { isPasswordStrong } from "../../apps/api/src/passwordPolicy.js";

test("password policy requires length, a number, and a symbol", () => {
  assert.equal(isPasswordStrong("short1!"), false);
  assert.equal(isPasswordStrong("long-password"), false);
  assert.equal(isPasswordStrong("longpassword1"), false);
  assert.equal(isPasswordStrong("long-password1!"), true);
  assert.equal(isPasswordStrong(`${"a".repeat(128)}1!`), false);
});
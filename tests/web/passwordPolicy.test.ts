import test from "node:test";
import assert from "node:assert/strict";
import {
  getPasswordRequirements,
  getPasswordStrength,
  isPasswordStrong,
} from "../../apps/web/src/services/passwordPolicy.js";

test("password requirements track length, numeric digit, and symbol independently", () => {
  assert.deepEqual(getPasswordRequirements("abc"), {
    minLength: false,
    hasNumber: false,
    hasSymbol: false,
  });
  assert.deepEqual(getPasswordRequirements("abcdefgh1!"), {
    minLength: true,
    hasNumber: true,
    hasSymbol: true,
  });
});

test("isPasswordStrong enforces 8..128 characters with number and symbol", () => {
  assert.equal(isPasswordStrong("Short1!"), false);
  assert.equal(isPasswordStrong("LongWithoutSymbol1"), false);
  assert.equal(isPasswordStrong("LongWithoutNumber!"), false);
  assert.equal(isPasswordStrong("ValidPass1!"), true);
  assert.equal(isPasswordStrong(`${"a".repeat(126)}1!`), true);
  assert.equal(isPasswordStrong(`${"a".repeat(127)}1!`), false);
});

test("getPasswordStrength maps empty, weak, fair, and strong passwords", () => {
  assert.deepEqual(getPasswordStrength(""), { score: 0, label: "" });
  assert.deepEqual(getPasswordStrength("abcdef"), { score: 0, label: "Weak strength" });
  assert.deepEqual(getPasswordStrength("abcdefgh"), { score: 1, label: "Weak strength" });
  assert.deepEqual(getPasswordStrength("abcdefgh1"), { score: 2, label: "Fair strength" });
  assert.deepEqual(getPasswordStrength("abcdefgh1!"), { score: 4, label: "Strong strength" });
});

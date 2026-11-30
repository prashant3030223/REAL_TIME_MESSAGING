import test from "node:test";
import assert from "node:assert/strict";
import {
  ACCENT_COLORS,
  ACCENT_IDS,
  ACCENT_PALETTE,
  getAccentId,
  getStoredAccentColor,
} from "../../apps/web/src/services/accentColors.js";

test("every accent color survives saving and reloading by stable ID", () => {
  for (const id of ACCENT_IDS) {
    const color = ACCENT_PALETTE[id];
    const savedValue = getAccentId(color);
    assert.equal(savedValue, id);
    assert.equal(getStoredAccentColor(savedValue), color);
    assert.equal(getStoredAccentColor(color), color);
  }
  assert.equal(ACCENT_COLORS.length, ACCENT_IDS.length);
});

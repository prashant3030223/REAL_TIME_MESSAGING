import test from "node:test";
import assert from "node:assert/strict";
import {
  DEFAULT_STORY_ADJUSTMENTS,
  getStoryPhotoFilter,
  normalizeStoryCrop,
  normalizeStoryTextPosition,
  STORY_BGS,
  STORY_FILTERS,
} from "../../apps/web/src/services/storyEditor.js";

test("story editor presets expose valid gradients and filters", () => {
  assert.ok(STORY_BGS.length >= 4);
  assert.equal(STORY_FILTERS[0]?.id, "original");
  assert.equal(STORY_FILTERS[0]?.css, "");
});

test("getStoryPhotoFilter combines preset and photo adjustments", () => {
  assert.equal(
    getStoryPhotoFilter("original", DEFAULT_STORY_ADJUSTMENTS),
    "brightness(100%) contrast(100%) saturate(100%)",
  );
  assert.equal(
    getStoryPhotoFilter("mono", { brightness: 115, contrast: 90, saturation: 80 }),
    "grayscale(1) brightness(115%) contrast(90%) saturate(80%)",
  );
});

test("normalizeStoryCrop clamps out-of-range and non-finite coordinates", () => {
  assert.deepEqual(normalizeStoryCrop(), { zoom: 1, x: 50, y: 50 });
  assert.deepEqual(
    normalizeStoryCrop({ zoom: 5, x: -10, y: 150 }),
    { zoom: 3, x: 0, y: 100 },
  );
  assert.deepEqual(
    normalizeStoryCrop({ zoom: Number.NaN, x: Number.POSITIVE_INFINITY, y: 0.4 }),
    { zoom: 1, x: 50, y: 0.4 },
  );
});

test("normalizeStoryTextPosition constrains overlays within safe bounds", () => {
  assert.deepEqual(normalizeStoryTextPosition(), { x: 50, y: 50 });
  assert.deepEqual(normalizeStoryTextPosition({ x: 0, y: 100 }), { x: 5, y: 95 });
  assert.deepEqual(normalizeStoryTextPosition({ x: 42, y: 68 }), { x: 42, y: 68 });
});

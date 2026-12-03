import test from "node:test";
import assert from "node:assert/strict";
import { createUuid } from "../../apps/web/src/services/ids.js";

test("createUuid generates distinct RFC 4122 v4 UUID strings", () => {
  const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
  const generated = new Set<string>();
  for (let i = 0; i < 50; i += 1) {
    const id = createUuid();
    assert.match(id, uuidV4Pattern);
    generated.add(id);
  }
  assert.equal(generated.size, 50);
});

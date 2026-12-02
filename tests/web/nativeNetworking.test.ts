import test from "node:test";
import assert from "node:assert/strict";
import { getApiRequestUrl, getRealtimeUrl } from "../../apps/web/src/services/api.js";

test("native API routing preserves endpoint paths and query strings", () => {
  assert.equal(
    getApiRequestUrl("/api/conversations?limit=20", "capacitor://localhost/", "https://api.connectsphere.app"),
    "https://api.connectsphere.app/api/conversations?limit=20",
  );
});

test("native API routing leaves non-API and already external requests unchanged", () => {
  assert.equal(
    getApiRequestUrl("/icon.svg", "capacitor://localhost/", "https://api.connectsphere.app"),
    null,
  );
  assert.equal(
    getApiRequestUrl("https://cdn.connectsphere.app/media/file", "capacitor://localhost/", "https://api.connectsphere.app"),
    null,
  );
  assert.equal(
    getApiRequestUrl("/api/health/live", "https://connectsphere.app/", undefined),
    null,
  );
});

test("realtime URLs use secure WebSockets for secure API origins", () => {
  assert.equal(
    getRealtimeUrl("capacitor://localhost/", "https://api.connectsphere.app"),
    "wss://api.connectsphere.app/ws",
  );
  assert.equal(
    getRealtimeUrl("http://localhost:5173/", "http://localhost:3001"),
    "ws://localhost:3001/ws",
  );
});

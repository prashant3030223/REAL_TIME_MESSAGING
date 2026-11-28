import assert from "node:assert/strict";
import test from "node:test";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Writable } from "node:stream";
import type { Pool } from "pg";
import pino from "pino";
import { createApp } from "../../apps/api/src/app.js";

test("reset code can be verified before the password-reset request", async () => {
  const previousNodeEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "test";
  const logLines: string[] = [];
  const destination = new Writable({
    write(chunk, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  const logger = pino({ level: "info", timestamp: false }, destination);
  const database = {
    query: async (sql: string) => {
      assert.match(sql, /FROM app_users/);
      return {
        rows: [{
          id: "00000000-0000-4000-8000-000000000001",
          email: "person@example.com",
          username: "person",
          display_name: "Person",
        }],
      };
    },
  } as unknown as Pool;
  const server = createServer(createApp({ logger, database }));

  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address() as AddressInfo;
    const baseUrl = `http://127.0.0.1:${address.port}`;
    const requestCode = await fetch(`${baseUrl}/api/auth/forgot-password`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "person@example.com" }),
    });
    assert.equal(requestCode.status, 200);

    const resetCode = logLines
      .map((line) => JSON.parse(line) as { resetCode?: string })
      .find((entry) => entry.resetCode)?.resetCode;
    assert.match(resetCode ?? "", /^\d{6}$/);

    const invalidCode = `${resetCode![0] === "0" ? "1" : "0"}${resetCode!.slice(1)}`;
    const invalidVerification = await fetch(`${baseUrl}/api/auth/verify-reset-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "person@example.com", code: invalidCode }),
    });
    assert.equal(invalidVerification.status, 400);

    const validVerification = await fetch(`${baseUrl}/api/auth/verify-reset-code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: "person@example.com", code: resetCode }),
    });
    assert.equal(validVerification.status, 200);
    assert.deepEqual(await validVerification.json(), { success: true });
  } finally {
    await new Promise<void>((resolve, reject) => {
      server.close((error) => error ? reject(error) : resolve());
    });
    destination.end();
    if (previousNodeEnv === undefined) delete process.env.NODE_ENV;
    else process.env.NODE_ENV = previousNodeEnv;
  }
});
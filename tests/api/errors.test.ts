import test from "node:test";
import assert from "node:assert/strict";
import type { Request, Response } from "express";
import { ApiError, createErrorHandler } from "../../apps/api/src/errors.js";

function createMockResponse(requestId = "req-qa-123") {
  let statusCode = 200;
  let body: unknown = null;
  const response = {
    locals: { requestId },
    status(code: number) {
      statusCode = code;
      return this;
    },
    json(payload: unknown) {
      body = payload;
      return this;
    },
  } as unknown as Response;

  return {
    response,
    getResult: () => ({ statusCode, body }),
  };
}

const noopLogger = {
  error: () => {},
} as unknown as Parameters<typeof createErrorHandler>[0];

const mockRequest = { headers: {} } as unknown as Request;

test("error handler preserves structured ApiError envelopes", () => {
  const handler = createErrorHandler(noopLogger);
  const { response, getResult } = createMockResponse("req-api-400");

  handler(new ApiError(400, "BAD_INPUT", "Invalid payload"), mockRequest, response, () => {});
  assert.deepEqual(getResult(), {
    statusCode: 400,
    body: {
      error: {
        code: "BAD_INPUT",
        message: "Invalid payload",
        requestId: "req-api-400",
      },
    },
  });
});

test("error handler maps oversized payloads and malformed JSON cleanly", () => {
  const handler = createErrorHandler(noopLogger);

  const large = createMockResponse("req-413");
  handler({ type: "entity.too.large" }, mockRequest, large.response, () => {});
  assert.equal(large.getResult().statusCode, 413);
  assert.deepEqual(large.getResult().body, {
    error: {
      code: "PAYLOAD_TOO_LARGE",
      message: "Request payload exceeds size limit.",
      requestId: "req-413",
    },
  });

  const malformed = createMockResponse("req-json");
  const syntaxErr = Object.assign(new SyntaxError("Unexpected token"), { body: "{" });
  handler(syntaxErr, mockRequest, malformed.response, () => {});
  assert.equal(malformed.getResult().statusCode, 400);
  assert.deepEqual(malformed.getResult().body, {
    error: {
      code: "INVALID_JSON",
      message: "Malformed JSON payload.",
      requestId: "req-json",
    },
  });
});

test("error handler sanitizes unexpected internal error details in production", () => {
  const previousEnv = process.env.NODE_ENV;
  process.env.NODE_ENV = "production";
  try {
    const handler = createErrorHandler(noopLogger);
    const { response, getResult } = createMockResponse("req-500");

    handler(new Error("Internal SQL detail should stay hidden"), mockRequest, response, () => {});
    assert.deepEqual(getResult(), {
      statusCode: 500,
      body: {
        error: {
          code: "INTERNAL_SERVER_ERROR",
          message: "An unexpected error occurred.",
          requestId: "req-500",
        },
      },
    });
  } finally {
    process.env.NODE_ENV = previousEnv;
  }
});

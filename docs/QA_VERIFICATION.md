# ConnectSphere QA Verification Guide

## Automated Verification Commands

- `npm run typecheck`: TypeScript static verification across `apps/api` and `apps/web`.
- `npm test`: Full automated Node test suite (`tests/api/*.test.ts`, `tests/web/*.test.ts`, `tests/call-recovery/*.test.mjs`).
- `npm run test:api`: API, auth, realtime WebSocket, migrations, and storage tests.
- `npm run test:web`: Frontend helper logic, cursor/layout/scroll, story editor, password policy, and workspace link tests.
- `npm run test:coverage`: Runs the full test suite with Node's `--experimental-test-coverage` line/branch/function report.
- `npm run build`: Compiles API TypeScript, copies SQL migrations, builds Vite web bundle, and enforces the 200 KiB initial JS budget (`scripts/check-web-budget.js`).

## Test Suites Overview

| Area | Test Location | Key Covered Flows |
|---|---|---|
| Auth & Sessions | `tests/api/phone_auth.test.ts`, `tests/api/passwordPolicy.test.ts`, `tests/api/passwordReset.test.ts` | Registration, login, scrypt PIN verification, OTP, native cookie origin rules, password reset validation |
| Messaging & Storage | `tests/api/app.test.ts`, `tests/api/storage.test.ts`, `tests/api/forwarding.test.ts`, `tests/api/messageExpiry.test.ts` | Cursor history, disappearing messages, polls, group permissions, R2 attachments, forwarding safety |
| Realtime & Calls | `tests/api/realtime.test.ts`, `tests/api/calls.test.ts`, `tests/call-recovery/risk-estimator.test.mjs` | Authenticated `/ws` relays, reactions, collaborative workspaces, WebRTC ICE/TURN, call recovery heuristic |
| Stories & Errors | `tests/api/stories.test.ts`, `tests/api/errors.test.ts`, `tests/api/migrate.test.ts` | Story persistence/audio catalog, API error sanitization, transactional SQL migration locking |
| Web Client Helpers | `tests/web/*.test.ts` | Chat layout/cursor/scroll, workspace notes/links, story editor normalization, password strength, UUID generation |

## Pre-Release QA Checklist

1. Run `npm run typecheck` and confirm zero TypeScript errors.
2. Run `npm test` and confirm zero failed or unexpected skipped tests.
3. Run `npm run build` and verify `check:web-budget` passes.
4. Smoke test core user flows on desktop & mobile viewport:
   - Account sign-up / login / sign-out session clearance
   - Direct & group messaging, reactions, attachments, and media lightbox preview
   - Story creation (filters, crop, 5s music trimmer) and playback
   - Workspace notes/board collaboration and call signaling

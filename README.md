<p align="center">
  <img src="apps/web/public/logo.svg" alt="ConnectSphere" width="112" />
</p>

<h1 align="center">ConnectSphere</h1>

<p align="center">
  Real-time messaging, voice and video calls, and shared collaboration spaces.  
</p>

<p align="center">
  React · TypeScript · Express · PostgreSQL · WebSockets · Capacitor
</p>

ConnectSphere brings conversations, calls, and lightweight collaboration into one
web app, with Capacitor projects for Android and iOS. Its WebRTC recovery features
use recent connection telemetry to estimate network risk and guide media-quality
adaptation. These estimates are best-effort heuristics—not a guarantee of advance
warning or uninterrupted calls.

## Contents

- [Highlights](#highlights)
- [Technology](#technology)
- [Project layout](#project-layout)
- [Run locally](#run-locally)
- [Quality checks](#quality-checks)
- [Configuration](#configuration)
- [Production deployment](#production-deployment)
- [Mobile builds](#mobile-builds)
- [Health endpoints](#health-endpoints)

## Highlights

### Messaging

- Direct and group conversations with live delivery, sent/delivered/read states,
  typing and presence indicators, replies, reactions, and message search.
- Voice messages, image and document attachments, contact cards, and validated
  link previews.
- Forward one or more messages, edit or delete messages, pin messages, and create
  polls where group permissions allow.
- Per-conversation disappearing-message timers and scheduled message delivery.
- Group owners and admins can manage messaging, media, member, and conversation
  settings; the API enforces these permissions.

### Story music

- Story music search uses the Apple/iTunes catalog and can optionally merge
  Spotify track-catalog results through RapidAPI.
- Spotify results include track links; playable previews are included only when
  available from Spotify's response or a matching iTunes result. This is catalog
  search, not full Spotify playback or Spotify account sign-in.

### Calls and network recovery

- WebRTC voice and video calls, call history, and an in-call DTMF keypad.
- Live telemetry tracks available connection metrics such as round-trip time,
  jitter, packet loss, and outgoing bitrate.
- A rolling risk estimator uses recent metric values and trends to recommend
  media-quality changes when the connection degrades.
- A recovery lab lets you explore sample network conditions and view risk
  estimates and adaptation events.

The telemetry endpoint reports a nominal 5–10 second forecast horizon. Actual
results depend on the network, browser, device, and relay configuration.

### Shared work and personalization

- Shared call whiteboard, collaborative notes, and task lists.
- Contacts, online presence, profiles, communities, and workspaces.
- Themes, accent colors, chat privacy controls, and accessibility preferences.
- App Lock/PIN support. Biometric authentication is not currently connected to
  the app's sign-in session.

### Resilience

- Messages composed while offline can remain pending and sync when connectivity
  returns.
- A development toggle can simulate offline conditions for testing.
- The web app can be installed as a PWA; Capacitor packages the same frontend
  for native Android and iOS builds. Server-backed features still require a
  network connection.

## Technology

| Area | Stack |
| --- | --- |
| Web client | React 19, TypeScript, Vite 8, Lucide React |
| Native packaging | Capacitor 8 |
| API | Node.js, Express 5, TypeScript |
| Persistence | PostgreSQL |
| Realtime | WebSockets |
| Calls and media | WebRTC, Web Audio API, HTML Canvas |
| Validation and operations | Zod, Helmet, Pino |

## Project layout

```text
apps/
  api/                 Express API, authentication, persistence, realtime
  web/                 React application and Vite configuration
src/
  call-recovery/       Shared network-risk estimator
tests/
  api/                 API and integration tests
  web/                 Frontend logic tests
  call-recovery/       Estimator tests
docs/
  MOBILE_BUILD.md      Capacitor, signing, and mobile build guide
```

## Run locally

### Requirements

- Node.js `>=22.12.0`
- npm
- PostgreSQL for persistent local accounts, conversations, and messages

### Setup

```sh
# Copy the local template. .env.local takes precedence over .env.
cp .env.local.example .env.local

# Start PostgreSQL and create the development database.
createdb connect_sphere

# Install dependencies and start the API and web app.
npm ci
npm run dev
```

The API applies pending database migrations at startup when `DATABASE_URL` is
configured. To apply them manually, run `npm run db:migrate`.

| Service | Local URL |
| --- | --- |
| Web app | <http://127.0.0.1:5173/> |
| API | <http://127.0.0.1:3001/> |

If PostgreSQL uses a different username, host, port, or database, update
`DATABASE_URL` in `.env.local`. Optional services such as SMS delivery, email,
TURN relays, and object storage need their own credentials; see
[Configuration](#configuration).

## Quality checks

```sh
npm run typecheck   # Type-check API and web app
npm test            # Run API, web, and call-recovery tests
npm run build       # Build API and web production bundles
```

For a Capacitor build, configure `VITE_API_BASE_URL` as described in
[Mobile builds](#mobile-builds), then run:

```sh
npm run build:mobile
```

## Configuration

Use `.env.local` for local development and your hosting provider's secret
manager for production. Never commit credentials or put private API keys in
frontend `VITE_*` variables.

### Core and optional settings

| Setting | Purpose |
| --- | --- |
| `DATABASE_URL` | PostgreSQL connection string; required in production. |
| `DATABASE_SSL` | Enable TLS when required by the database provider. |
| `CORS_ORIGIN` | Exact browser and Capacitor origins allowed to call the API. |
| `TRUST_PROXY` | Configure trusted reverse-proxy headers when deployed behind a proxy. |
| `SMS_HORIZON_TOKEN`, `SMS_HORIZON_USER`, `SMS_HORIZON_SENDER_ID`, `SMS_HORIZON_TID` | Phone OTP delivery. |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | Password-reset email delivery. |
| `RAPIDAPI_KEY` or `SPOTIFY_RAPIDAPI_KEY` | Optional RapidAPI key for Spotify track-catalog results in story music search. Used by the API server only. |
| `RAPIDAPI_SPOTIFY_HOST` | Optional RapidAPI host override; defaults to `spotify23.p.rapidapi.com`. |
| `TURNIX_API_TOKEN` | Server-side retrieval of short-lived TURN credentials. |
| `R2_ACCOUNT_ID`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET_NAME` | Private Cloudflare R2 attachment storage. |
| `VAPID_PUBLIC`, `VAPID_PRIVATE`, `VAPID_SUBJECT` | Browser/PWA Web Push. Keep the private key server-side. |
| `REDIS_URL` | Shared presence coordination across multiple API instances. |

See [.env.production.example](.env.production.example) for the production
template. Set only the integrations you use. Provider and hosting limits still
apply to calls, uploads, and push delivery.

## Production deployment

### Docker Compose

Docker Compose starts PostgreSQL and the application, waits for database
readiness, and applies migrations before starting the API.

```sh
cp .env.production.example .env
# Set a strong, unique POSTGRES_PASSWORD in .env.
docker compose up -d --build
docker compose logs -f app
```

Open <http://localhost:3001/>. Keep `.env` out of version control.

### Container with an external database

Build the image:

```sh
docker build -t connect-sphere:latest .
```

Run it with your production settings supplied by a secret manager or deployment
platform. At minimum, configure `NODE_ENV=production`, `PORT`, `DATABASE_URL`,
and `DATABASE_SSL` as required by your provider. Configure `TRUST_PROXY` when
behind a reverse proxy.

### Linux VM or PaaS

```sh
npm ci
npm run build

# Configure DATABASE_URL and other production variables in the environment.
npm run db:migrate:prod
npm start
```

The unified server listens on `PORT` (default `3001`) and serves the API and
production web app.

### Reverse proxy

When using Nginx or another proxy, forward WebSocket upgrade headers and the
original host and protocol. For example:

```nginx
location / {
    proxy_pass http://127.0.0.1:3001;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_set_header X-Forwarded-Proto $scheme;
}
```

## Mobile builds

The existing React/Vite frontend is packaged with Capacitor; the API and
database remain the same. Native project setup, API/CORS configuration,
Codemagic workflows, signing, and device-testing guidance are in
[docs/MOBILE_BUILD.md](docs/MOBILE_BUILD.md).

For a native build, set `VITE_API_BASE_URL` to the public HTTPS origin of the API.
This is a public endpoint, not a secret. The mobile build validates that it is
configured; native builds also require the relevant Android or Apple signing
setup.

## Health endpoints

| Endpoint | Purpose |
| --- | --- |
| `GET /api/health/live` | Liveness probe for the API process. |
| `GET /api/health/ready` | Readiness probe, including database availability. |
| `GET /api/telemetry/health` | Predictive call-recovery estimator status and supported metrics. |

# ❄ SnowTogether — The Global Winter Festival

A real-time **3D multiplayer** winter-festival game for **WeMakeDevs Winter Hacks (17–20 Dec 2026)**.
Friends build a cozy village together, decorate one shared Christmas tree (saved forever and safe when two people edit at once), visit other villages to leave gifts, and send teams into a 60-second **Gift Hunt** against rival villages. Wins earn season points, and every player in a match sees the same fireworks finale at the same moment.

It runs in any modern browser on **desktop and phones** (touch joystick, adaptive graphics), and the backend is **AWS serverless** (API Gateway WebSockets + Lambda + DynamoDB + Step Functions + EventBridge Scheduler + CloudFront …).

> **Deviation from the blueprint — 3D instead of 2D pixel art.** The blueprint suggested Phaser 2D. The brief for this build asked for *"top-notch graphics, just like real world"*, so the client is a **Three.js** 3D game with a stylized-realistic look: a blue-hour twilight with aurora, moonlight shadows, HDR bloom, warm glowing windows, falling snow and GPU fireworks. All gameplay rules, the protocol and the AWS architecture follow the blueprint unchanged.

---

## Features

| Blueprint item | Status |
| --- | --- |
| Villages of 2–4 players: create, or join with a 6-character invite code / link | ✅ |
| Live presence & movement (5 Hz uploads, server-validated, adaptive jitter-buffer interpolation on sender timestamps) | ✅ |
| 12-slot shared tree: persistent and conflict-safe (versioned, slot ownership, owner reset) | ✅ |
| 14 hand-modelled ornaments, including an Indian touch: a glowing clay diya and a marigold (genda phool) string | ✅ |
| Gift Hunt arena: two villages, ≤ 2 per side, **equal ready rosters for ranked**, 60 s, 20 gifts × 10 pts, server-seeded **mirror-fair** spawns, ties shared | ✅ |
| Season points (win 100 / loss 25 / tie 50), **one ranked match per village per festival round**, unlimited practice | ✅ |
| Festival finale: same winner + **synchronized fireworks** on every client (`revealAt` + measured clock offset) | ✅ |
| P1: visit public villages read-only + capped non-scoring gift exchange (3/day) | ✅ |
| Festival rounds every 30 min (closed by EventBridge Scheduler) with a champions broadcast + fireworks | ✅ |
| Emotes (wave, cheer, dance, love, laugh, shiver), name tags, procedural audio & music | ✅ |
| Mobile: dynamic touch joystick, drag-to-look, pinch zoom, bottom-sheet UI, safe areas, PWA manifest | ✅ |

## Quick start (local, no AWS needed)

Requirements: **Node.js 22+** (built and tested on Node 24).

```powershell
npm install
npm run dev
```

Open **http://localhost:5173**. The local API (same handlers as the Lambdas, in-memory DynamoDB stand-in persisted to `.local-data/`) runs on port 8787 and Vite proxies `/api` and `/ws` to it. Settings are optional: copy `.env.example` to `.env` (for example `SNOW_API_PORT` to move the API, or `SNOW_GAME_CONFIG` for shorter test matches).

- **Two players in one browser:** open `http://localhost:5173/?player=alice` and `http://localhost:5173/?player=bob` in two tabs. Each `?player=` value is a separate guest identity.
- **On your phone:** same Wi-Fi, open `http://<your-PC-LAN-IP>:5173` (Vite listens on all interfaces).
- **Production-like single server:** `npm start` builds the web app and serves it together with the API on http://localhost:8787.
- **Simulate a bad network:** `SNOW_LATENCY_MS=180 npm run dev:api` (in PowerShell: `$env:SNOW_LATENCY_MS=180; npm run dev:api`).
- **Inspect a running game:** in the browser console, `__snow.debugState()` shows the room, position, frame rate, CPU time per frame, pixel ratio, draw calls, triangles and clock offset.

The full local guide (phone setup, every `.env` variable, resetting data, pointing the UI at a deployed backend, troubleshooting) is **[docs/ENVIRONMENT_SETUP.md](docs/ENVIRONMENT_SETUP.md)**.

| Script | What it does |
| --- | --- |
| `npm run dev` | API (tsx watch) + web (Vite HMR) together |
| `npm test` | Unit tests (Vitest): game rules, collision, protocol, client netcode, dynamic resolution, AWS adapters (mocked SDK) |
| `npm run smoke` | End-to-end test: spawns a real server and plays a full session over HTTP + WebSockets (28 checks) |
| `npm run build` | Typecheck + production build of the web client (`apps/web/dist`) |
| `npm run typecheck` | Typecheck every workspace |
| `npm run bootstrap` | Prepare an AWS account and region for CDK (once) |
| `npm run synth` / `diff` / `deploy` / `destroy` | AWS CDK. Settings go after `--`, for example `npm run deploy -- -c stage=dev` (see below) |
| `npm run deploy:amplify` | Publish `apps/web/dist` to AWS Amplify Hosting, for stacks deployed with `"cdn": false` ([guide, step 14a](docs/AWS_DEPLOYMENT.md#14a-manual-deployment-from-your-machine)) |

## How to play

1. Pick a name and one of 8 winter outfits — no sign-up, you're a guest on this device.
2. **Create a village** (public or private) or **join** with a friend's code.
3. Walk to the tree and **decorate** one of its 12 hooks. Everyone sees it instantly, and it stays.
4. Step through the **ice portal** to host or join a match. In **ranked**, both villages need the same number of *ready* players.
5. **Gift Hunt:** run over glowing presents to collect them (10 pts each). The server decides every claim.
6. The **finale**: the winner is revealed with the same fireworks show on everyone's screen. Ranked results feed the season leaderboard.

| Desktop | Mobile |
| --- | --- |
| `WASD`/arrows move (by key position, so `ZQSD` on AZERTY) · `Shift` walk · drag to look · wheel zoom | Left thumb: floating joystick · right thumb: look · pinch: zoom |
| `E` interact · `1–6` emotes · `Esc` settings | Action button near the tree/portal/kiosk · 😊 emotes |

## Architecture

```
 Browser (React + Three.js)                           AWS (one CDK stack: SnowTogether-<stage>)
 ┌───────────────────────────┐   HTTPS   ┌──────────────┐  ┌─────────────────────────────┐
 │ UI (Zustand)  3D Engine   │──────────▶│  CloudFront  │─▶│ S3 (private, OAC): web app  │
 │ GameSocket ◀─ clock sync  │           └──────────────┘  └─────────────────────────────┘
 │ Api (JWT + refresh)       │   REST    ┌──────────────┐  ┌──────────────┐
 │                           │──────────▶│ HTTP API GW  │─▶│ λ http       │──┐
 │                           │   WSS     ┌──────────────┐  ┌──────────────┐  │  ┌──────────────────┐
 │                           │◀────────▶ │ WebSocket GW │─▶│ λ ws         │──┼─▶│ DynamoDB ×3      │
 └───────────────────────────┘           └──────────────┘  └──────────────┘  │  │ World·Presence·  │
                         ▲  PostToConnection (broadcasts)         ▲          │  │ Matches          │
                         └────────────────────────────────────────┤          │  └──────────────────┘
          Step Functions (match timer: wait→start→wait→finalize) ─▶ λ timer ──┤
          EventBridge Scheduler (one-time finalize safety net,    ─▶ λ timer  │  Secrets Manager (signing key)
                                 rate(5 min) festival rounds)     ─▶ λ festival  SSM (game config)
          CloudWatch (logs, metrics, alarms, dashboard) · X-Ray · RUM · SNS · Budgets · SQS DLQ
```

**Ports and adapters.** All game rules live in `services/game` and are pure TypeScript behind small interfaces (`Repo`, `Gateway`, `MatchTimers`, `Clock`, `Logger`, `Metrics`). The same code runs:
- **locally** with `MemoryRepo` + the `ws` package + `setTimeout`, and
- **on AWS** with `DynamoRepo` (transactions) + API Gateway Management API + Step Functions/Scheduler.

### Multiplayer correctness

- **Protocol:** every server message is `{ type, roomId?, requestId?, version?, serverTime, payload }`. Client actions are validated with Zod (2 KB cap).
- **Authoritative movement:** clients predict locally with the *same* collision code (`packages/shared/src/collision.ts`) and upload positions at 5 Hz with strictly increasing `seq`. The server checks a refilling speed budget, play bounds and obstacle sweeps; rejects snap the client back. Each upload also carries when it was sampled, on the sender's server-synced clock (the server clamps it to the last second), so uplink and Lambda jitter don't distort the timeline. Receivers interpolate on those times through an adaptive jitter buffer: the render delay follows each player's update spacing and arrival jitter (150–700 ms) and changes gradually, and light smoothing hides small corrections, so remote players glide instead of stuttering when messages arrive unevenly. Uploads stay at 5 Hz, so this costs nothing extra.
- **Atomic gift claims:** one DynamoDB `TransactWriteItems` = gift unclaimed + player's presence `seq` unchanged + score increment + claim record. Exactly one of any number of simultaneous claims wins.
- **Exactly-once finalize:** `ACTIVE → FINALIZING` guard, then a transaction that writes per-village `AWARD` markers (`attribute_not_exists`) together with the season-score increments. The Step Functions timer, the Scheduler safety net and clients may all request it, but points are awarded only once.
- **Synchronized finale:** the server picks `revealAt` and a fireworks seed. Each client converts `revealAt` to its own clock using a ping-measured offset (min-RTT median), so the deterministic show starts together everywhere, and late joiners fast-forward.
- **Fairness:** gift spawns come in mirror-symmetric pairs from a server seed, and ranked needs equal ready rosters. There is one ranked match per village per 30-minute festival round, enforced by a transactional marker.

### Security

Signed HS256 access tokens (12 h) plus rotating, hashed refresh tokens (30 d). WebSockets use **single-use 60 s tickets** (stored hashed) and an **Origin check** at `$connect`. HTTP CORS allows exact origins only, IAM is least-privilege per Lambda, and API Gateway throttles each route. Names are validated and normalized (and React escapes output), there is **no free-text chat**, and a duplicate session kicks the older socket.

## AWS services used (and why)

| Service | Role |
| --- | --- |
| **API Gateway (WebSocket)** | Real-time room traffic, per-route throttling, `$connect` auth |
| **API Gateway (HTTP API)** | Sessions, villages, lobbies, leaderboard, kiosk gifts |
| **AWS Lambda** (Node 24, arm64) | `http`, `ws`, `timer`, `festival` handlers |
| **Amazon DynamoDB** (on-demand) | World / Presence / Matches tables, TTL, sparse GSIs, transactions, PITR |
| **AWS Step Functions** | Per-match timer: wait → start → wait → finalize with retries |
| **Amazon EventBridge Scheduler** | One-time finalize safety net per match + recurring festival-round closer |
| **Amazon SQS** | Dead-letter queue for scheduler targets / async failures |
| **AWS Secrets Manager** | Token-signing secret |
| **AWS Systems Manager Parameter Store** | Live-tunable game rules (match length, gift count, points…) |
| **Amazon S3 + Amazon CloudFront** | Private static hosting with OAC, HTTP/3, security headers, SPA routing |
| **Amazon CloudWatch** | Structured logs (Powertools), custom game metrics, alarms, dashboard |
| **AWS X-Ray** | Tracing across API Gateway → Lambda → DynamoDB |
| **CloudWatch RUM + Amazon Cognito** | Real-user performance/errors from players' devices (unauthenticated identity pool) |
| **Amazon SNS + AWS Budgets** | Alarm notifications and cost alerts (50/80/100 %) |
| **AWS Amplify Hosting** (optional) | Alternative CI/CD hosting path via `amplify.yml` |

The architecture, data model and a cost estimate are in **[docs/AWS.md](docs/AWS.md)**. In short: about $1–2 for an idle month and roughly $15–25 for a busy hackathon weekend (about 300 player-hours), well within the $100 new-account credit. Budget alerts are built in.

### Deploy to AWS

The step-by-step guide, from creating the AWS account to running a live event and tearing it down, is **[docs/AWS_DEPLOYMENT.md](docs/AWS_DEPLOYMENT.md)**. Once the AWS CLI is signed in to your account:

```powershell
npm ci
npm run bootstrap
npm run deploy
```

`npm run bootstrap` is needed once per account and region. Put settings such as the alert email and the budget in `infra/cdk.context.json`, which is gitignored, so that every deploy uses them:

```json
{ "alertEmail": "you@example.com", "budgetUsd": 25 }
```

You can also pass settings for a single deploy after `--`: `npm run deploy -- -c stage=dev`.

The stack outputs the CloudFront **WebUrl** and also writes it to `infra/cdk-outputs.json`. The web app reads a `config.json` that is generated during deployment, so the endpoints are never baked into the build. `npm run destroy` removes everything.

> New AWS accounts start with a low Lambda concurrency quota (often 10). That is plenty for judging and demos. For bigger events, request a quota increase in Service Quotas.

## Repository layout

```
apps/web/            React UI + Three.js engine (game/), procedural art (game/art/env, game/art/actors), net/, ui/
services/game/       Pure game rules + MemoryRepo (ports & adapters), unit tests
services/api/        Transport-agnostic HTTP/WS handlers (core/), AWS adapters (aws/), Lambda entrypoints (lambda/), local server
packages/shared/     Protocol (Zod), constants, maps, collision, catalog, seeded RNG — shared by client and server
infra/               AWS CDK app
tests/smoke/         End-to-end smoke test (real server, WebSocket clients)
docs/                AWS architecture (AWS.md), deployment guide (AWS_DEPLOYMENT.md), local and production setup (ENVIRONMENT_SETUP.md)
```

## Graphics and performance

- **Look:** a twilight gradient sky with animated aurora, a moon and stars, PMREM image-based lighting, a moonlight shadow map that follows the camera, fog, emissive HDR lights with mipmap bloom, ACES tone mapping and a soft vignette. Footprints in the snow, chimney smoke, a fire with embers, a glittering snow shader on higher tiers.
- **Everything is procedural:** no downloaded models, textures or audio. Geometry, canvas textures, shaders and WebAudio synthesis are generated at runtime. See [ASSETS.md](ASSETS.md).
- **Adaptive quality:** GPU detection picks *low / medium / high*. Low turns off post-processing and shadows and uses fewer particles. **Dynamic resolution** then keeps the frame rate up: every resolution drop is a probe that is undone if it doesn't help, so a 30 Hz cap (iOS Low Power Mode) or a throttled tab never costs sharpness. With quality on *Auto*, a device that still can't keep up steps down a tier. Static props are merged, repeated ones are instanced, the scenes have draw-call budgets, shaders are precompiled, nothing is allocated per frame, and rendering pauses in background tabs.
- **Robust HDR:** shaders avoid NaN-prone math (`pow` of negatives, `atan(0, 0)`), and the bloom input is sanitised, so a single bad pixel on an unusual GPU can't smear into black blocks.
- **Measured:** on an RTX 3050 laptop GPU the *high* tier renders a full village frame (about 95 draw calls, 0.5M triangles including the shadow pass) in about 3.5 ms of GPU time and 1.5 ms of CPU time.

## Known limitations

- Guest identities live in the browser. Clearing site data creates a new player (a Cognito sign-in could be added).
- API Gateway closes WebSockets after 2 h and the client reconnects transparently. Visiting is limited to 16 concurrent players per village room.
- The arena has a single map, and practice matches can be solo.

## License

Code: MIT (see [LICENSE](LICENSE)). The Fredoka font is used under the SIL Open Font License, and all other assets are original and procedural (see [ASSETS.md](ASSETS.md)).

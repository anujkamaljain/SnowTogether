# SnowTogether on AWS

SnowTogether runs entirely on AWS serverless services. Nothing runs while nobody is playing, and the
whole stack is one CDK app (`infra/`) that you deploy with one command. The game rules
(`services/game`) do not know about AWS. They talk to five ports (`Repo`, `Gateway`, `MatchTimers`,
`Logger`, `Metrics`). `services/api/src/aws/*` implements those ports with AWS services, and
`services/api/src/lambda/*` connects them to API Gateway, Step Functions and EventBridge Scheduler.
The local dev server (`services/api/src/local`) runs the same handlers with an in-memory repo.

## Architecture

```
                         Browser (React + Three.js, desktop and mobile)
     static files │            REST │              real-time │             telemetry │
                  ▼                 ▼                        ▼                       ▼
  CloudFront (OAC, HTTP/2+3,   API Gateway         API Gateway WebSocket API   CloudWatch RUM
  security headers, SPA)       HTTP API            routes $connect/$disconnect/     ▲ guest credentials
        │                          │                $default + one per action   Cognito identity pool
        ▼                          ▼                        │
  S3 (private bucket)        http Lambda                ws Lambda ── PostToConnection ──► players
  + generated /config.json     │   │  │                     │
                               │   │  └─► EventBridge Scheduler: one-time "finalize" at endsAt + 90 s ─┐
                               │   └────► Step Functions "match timer": wait → start → wait → finalize ├─► timer Lambda
                               ▼                            ▼                                          │
                DynamoDB (on-demand): World · Presence · Matches ◄──────────────────────────────────────┘
                Secrets Manager (session signing key) · SSM Parameter Store (live game config)
                EventBridge Scheduler rate(5 min) ──► festival Lambda (closes festival rounds)

  Operations: CloudWatch Logs (1 week) · EMF custom metrics · dashboard · alarms ─► SNS email
              X-Ray traces · SQS dead-letter queue · AWS Budgets cost alerts
```

### What each service does, and why

| Service | Role in the game | Why this service |
|---|---|---|
| **Amazon CloudFront + S3** | Serves the Vite build from a private bucket through Origin Access Control. Hashed `/assets/*` are cached for a year; `index.html` and `config.json` are never cached. Unknown paths fall back to the app shell (SPA). | Global edge cache, HTTP/3, compression and security headers (HSTS, CSP, frame DENY, nosniff, referrer policy) with no servers. The always-free tier (1 TB/month) covers a hackathon. New accounts that can't create CloudFront yet deploy with `"cdn": false` and host the site on AWS Amplify instead ([guide, step 14a](AWS_DEPLOYMENT.md#14a-manual-deployment-from-your-machine)). |
| **API Gateway WebSocket API** | The real-time channel. `$connect` checks the one-time ticket and the `Origin` header. Each client action (`move`, `claimGift`, `decorate`, ...) has its own route to the ws Lambda. The server pushes events with `PostToConnection`. | Managed persistent connections, billed per message. Per-route throttling: the stage allows 200 rps (burst 400) by default and `move` allows 1000 rps (burst 2000). |
| **API Gateway HTTP API** | Sessions, profile, villages, matches, gifts and leaderboard (19 routes from `HTTP_ROUTE_KEYS`). CORS lists exact origins. | Cheapest API Gateway flavour, native CORS and stage throttling (50 rps, burst 100). |
| **AWS Lambda** (Node.js 24, arm64) | `ws` (1024 MB), `http` (512 MB), `timer` (512 MB) and `festival` (512 MB). Bundled locally with esbuild and minified. The AWS SDK v3 comes from the runtime. | Scale to zero. Graviton (arm64) is about 20% cheaper per GB-second. SDK clients are reused across warm invocations. |
| **Amazon DynamoDB** (on-demand) | All game state. The contract's "atomic" methods use `TransactWriteItems`; everything else uses conditional writes. TTL expires tickets, connections, gift caps and old matches. PITR is on for the World table. | Single-digit-millisecond latency, no capacity planning, pay per request. |
| **AWS Step Functions** (Standard) | One execution per match, named after `matchId` so retries are idempotent: wait until `startsAt` → `start` → wait until `endsAt` → `finalize`. Finalize retries 5 times (1 s, ×2 backoff). | Exact, durable timers. A waiting execution costs nothing. |
| **Amazon EventBridge Scheduler** | (1) A one-time `at()` schedule per match, 90 s after `endsAt`, that calls the same finalize. It is the recovery path if the state machine failed, and it deletes itself afterwards. (2) A recurring `rate(5 minutes)` schedule for the festival Lambda. | Serverless cron and one-off timers with retries and a dead-letter queue. 14M invocations/month are free. |
| **Amazon SQS** | Dead-letter queue (SSE, 14 days) for failed scheduler deliveries and failed async Lambda invocations. An alarm fires on the first message. | Nothing fails silently. |
| **AWS Secrets Manager** | Session/ticket HMAC key, generated at deploy time and read only by the ws and http functions (cached per container). It never reaches the browser. | Keeps the key out of code, environment variables and outputs. |
| **SSM Parameter Store** | `/snowtogether/<stage>/game-config` holds the JSON config (match duration, gift count, points...). It is merged over the defaults and cached for 60 s. | Tune the game live without a redeploy. Standard parameters are free. |
| **Amazon CloudWatch** | Powertools JSON logs, EMF custom metrics (`SnowTogether` namespace with `service`/`stage` dimensions), the dashboard `SnowTogether-<stage>`, and alarms (Lambda errors, DLQ not empty, `FinalizeFailed`, HTTP 5xx, WebSocket integration errors). | One place to watch a live event. |
| **CloudWatch RUM + Amazon Cognito** | Real-user page performance, JS errors and API latency from players' browsers. An unauthenticated identity pool hands out credentials whose only permission is `rum:PutRumEvents` on this monitor. | Shows what players actually experience, at $1 per 100k events. |
| **AWS X-Ray** | Active tracing on every function and on the state machine. | Latency breakdown per invocation. |
| **Amazon SNS** | Alarm topic, with an optional email subscription. | Alerts in your inbox. |
| **AWS Budgets** | Monthly cost budget (default $20) with emails at 50/80/100% actual and 100% forecast. Credits are excluded, so alerts fire while the credit is being used. | Protects the $100 credit. |
| **AWS CDK / CloudFormation** | Everything above is in one stack, `SnowTogether-<stage>`. | Reproducible deploys and a single `destroy`. |

## Data model

There are three tables. Key names, index names and the TTL attribute are defined once in
`services/api/src/aws/schema.ts` and used by both the repo and the CDK stack. Every table has TTL
on `ttl` (epoch seconds). Items never contain `undefined`. A `null` field is stored as an absent
attribute.

**World** (`pk`, `sk`), with point-in-time recovery

| pk | sk | Item |
|---|---|---|
| `PLAYER#<id>` | `PROFILE` | Player profile (avatar, villageId, ...) |
| `TICKET#<hash>` | `META` | One-time WebSocket ticket `{playerId, expiresAt, ttl}`, deleted when used |
| `VILLAGE#<id>` | `META` | Village. Also has `lb = <seasonId>` and a numeric `score` for the leaderboard index |
| `VILLAGE#<id>` | `MEMBER#<playerId>` | Membership |
| `VILLAGE#<id>` | `SLOT#<nn>` | Tree decoration slot (2-digit index, optimistic version) |
| `VILLAGE#<id>` | `GIFTIN#<createdAt 13 digits>#<id>` | Incoming gift (with TTL) |
| `INVITE#<hash>` | `META` | Invite code → `villageId` |
| `GIFTCAP#<playerId>#<day>` | `META` | Daily gift counter `{count, ttl}` |
| `RANKED#<roundId>` | `VILLAGE#<id>` | "Already played ranked this festival round" marker (with TTL) |

GSI `byScore`: `lb` (S) + `score` (N), projection ALL. It is sparse: only village META items have `lb`.

**Presence** (`connectionId`): one item per WebSocket connection (player, room, position, movement
budget, `seq`, `ttl`). When a connection leaves its room, `roomId` is removed, not set to NULL.

- GSI `byRoom`: `roomId` + `connectionId`, KEYS_ONLY, sparse. Broadcasts query it.
  `listRoomConnections` then runs a consistent `BatchGetItem` on the base table and drops expired
  records.
- GSI `byPlayer`: `playerId`, KEYS_ONLY.

**Matches** (`pk`, `sk`)

| pk | sk | Item |
|---|---|---|
| `MATCH#<id>` | `META` | Match record (state, roster, `startsAt`/`endsAt`, version, result). Also has `openKey = 'OPEN'` and a numeric `createdAt` while WAITING. TTL is 7 days |
| `MATCH#<id>` | `GIFT#g<n>` | Gift spawn and its claim |
| `MATCH#<id>` | `SCORE#<villageId>` | `{points}` |
| `MATCH#<id>` | `AWARD#<villageId>` | "Season points already awarded" marker |
| `FESTIVAL#<roundId>` | `META` / `VPTS#<villageId>` | Festival round and per-village points |

GSI `byOpen`: `openKey` (S) + `createdAt` (N), projection ALL. It is sparse and lists open lobbies.

Atomic operations (each one is a single `TransactWriteItems`):

- **claimGift** (4 items):
  1. Condition: the match is COUNTDOWN/ACTIVE inside `[startsAt, endsAt)`.
  2. Condition: the player's connection `seq` is the one the server validated.
  3. Update: the gift is unclaimed (`claimedBy` absent or NULL), then claim it.
  4. Update: `ADD` the points to the village score.

  The response is mapped by `CancellationReasons` index to `NOT_FOUND` / `NOT_ACTIVE` /
  `STALE_POSITION` / `ALREADY_CLAIMED` / contention.
- **startMatch**: match META (version + WAITING) + every GIFT + zeroed SCOREs + `RANKED#` markers
  (`attribute_not_exists`, which gives `ALREADY_RANKED`).
- **completeFinalize**: META → FINISHED, plus one `AWARD#` marker per village
  (`attribute_not_exists`, so season points can never be awarded twice), plus the village `score`
  and festival points (`ADD`).
- **createVillage**, **addMember**, **writeSlot** and **addGiftIn** (with the daily cap) follow the
  same pattern. Transaction conflicts are retried with jitter, except `claimGift`, where a conflict
  means someone else won the gift.

Match lifecycle:

1. `POST /matches/{id}/start` runs the startMatch transaction.
2. Step Functions `StartExecution` (name = matchId) and Scheduler `CreateSchedule`
   (`finalize-<matchId>` at endsAt + 90 s) are created in parallel. Starting the match only fails
   if both fail.
3. The state machine calls the timer Lambda with `start` and then `finalize`. Any client may also
   send the `finalize` action after `endsAt`.
4. Finalization is idempotent: `beginFinalize` is a conditional write, and the award markers
   prevent double counting. Whichever path arrives first wins and the others return `already`.

## Deploy and operate

The step-by-step guide is **[AWS_DEPLOYMENT.md](AWS_DEPLOYMENT.md)**. It covers account and
credentials setup, bootstrap, deploy settings, verification, running a live event (logs, live game
tuning, quotas), updates, test stages, AWS Amplify Hosting, teardown and troubleshooting.
**[ENVIRONMENT_SETUP.md](ENVIRONMENT_SETUP.md)** covers local development and where each production
setting lives.

The short version, once the AWS CLI is signed in to your account:

```powershell
npm ci
npm run bootstrap    # once per account and region
npm run deploy       # builds apps/web, then deploys SnowTogether-prod
```

- **Settings:** put them in `infra/cdk.context.json` (gitignored), for example
  `{"alertEmail": "you@example.com", "budgetUsd": 20}`, so that every deploy uses them. Or pass
  them for a single deploy after `--`, as in `npm run deploy -- -c stage=dev`. The full list is
  in [AWS_DEPLOYMENT.md, step 7](AWS_DEPLOYMENT.md#7-choose-your-deploy-settings).
- **Outputs:** `WebUrl` (the game), `HttpApiUrl`, `WebSocketUrl`, `DashboardUrl` and the
  resource names are printed and written to `infra/cdk-outputs.json`.
- **Live game tuning:** the JSON in `/snowtogether/<stage>/game-config` (SSM Parameter Store)
  applies within about 60 seconds, without a redeploy. See
  [AWS_DEPLOYMENT.md, step 11](AWS_DEPLOYMENT.md#11-run-a-live-event).
- **WebSocket connections last at most 2 hours** (an API Gateway limit). The 25-second heartbeat
  keeps them past the 10-minute idle timeout, and clients reconnect with a fresh ticket.

## Observability

- **Dashboard `SnowTogether-<stage>`** (link in `DashboardUrl`):
  - WebSocket messages, connects and integration errors
  - HTTP requests, 4xx and 5xx
  - match-timer executions
  - Lambda invocations, errors and p95 duration
  - DynamoDB consumed RCU/WCU and throttles
  - game metrics: MoveAccepted/MoveRejected, GiftClaimed/GiftConflict,
    FinalizeOk/FinalizeFailed/StaleConnection, and DLQ depth
- **Alarms** (sent to the SNS topic):
  - any Lambda error or timeout
  - DLQ has at least 1 message
  - `FinalizeFailed` at least 1
  - HTTP API 5xx at least 5 in 5 minutes
  - WebSocket integration errors at least 5 in 5 minutes
- **Logs:** structured JSON from Powertools, with `stage` and `fn` keys and the Lambda request id.
  Retention is 1 week.
- **Traces:** X-Ray service map for functions and the state machine.
- **RUM:** in the CloudWatch console, open RUM (under Application Signals / Application
  monitoring) and select the app monitor `snowtogether-<stage>`.

## Cost and the $100 credit

These are us-east-1 list prices; most other regions are within 10–20%. Always-free tiers apply:
Lambda (1M requests and 400k GB-s), DynamoDB storage (25 GB), CloudFront (1 TB and 10M requests),
SQS and SNS (1M each), Scheduler (14M invocations), Step Functions (4,000 transitions),
CloudWatch (10 metrics, 10 alarms, 3 dashboards, 5 GB logs) and X-Ray (100k traces).

**Unit costs that matter**

| Item | Price | Notes |
|---|---|---|
| WebSocket messages | $1.00 per million | Counts inbound actions and every pushed event. This is the main cost driver. |
| WebSocket connection minutes | $0.25 per million | About $0.0015 per 100 player-hours. |
| HTTP API requests | $1.00 per million | |
| DynamoDB on-demand | $0.625 per million writes, $0.125 per million reads | |
| CloudWatch RUM | $1 per 100k events | At most about 200 events per session. |
| Secrets Manager | $0.40 per secret-month | |
| Custom metrics beyond 10 free | $0.30 per metric-month | 12 metric names, so about $0.60. |

**Estimate for one player-hour of active play.** A moving player sends 5 moves per second, and each
move is pushed to the other players in the room. With rooms averaging 6 players and players moving
half the time:

- **WebSocket:** 5 × 0.5 × 3,600 × 6 ≈ 54k messages ≈ $0.054
- **DynamoDB:** about 9k moves, each about 1 write and 1.5 reads ≈ $0.007
- **Lambda:** about 9k ws invocations, mostly inside the free tier

| Scenario | Estimated cost |
|---|---|
| Idle month (deployed, nobody playing) | about $1–2: secret, alarms beyond the free 10, festival ticks and logs |
| Hackathon weekend, about 300 player-hours (judges, testers, demo sessions) | about $15–25 |
| Heavy load test, 1,000 player-hours | about $55–75. Keep the budget alerts on. |

The stack itself has no hourly charges: no NAT gateways, load balancers, VPCs or provisioned
capacity. If you set `alertEmail` and keep the default `budgetUsd=20`, the budget emails arrive at
$10, $16 and $20 of gross spend, well before the $100 credit runs out. On the AWS Free plan these
charges come out of your credits. Upgrade to the Paid plan if the game must keep running after the
credits or the free-plan period end.

## Clean up, Amplify Hosting and troubleshooting

These are in the deployment guide: hosting the frontend on AWS Amplify is
[step 14](AWS_DEPLOYMENT.md#14-optional-host-the-frontend-on-aws-amplify), teardown is
[step 15](AWS_DEPLOYMENT.md#15-tear-down), and
[Troubleshooting](AWS_DEPLOYMENT.md#troubleshooting) lists common errors and their fixes.

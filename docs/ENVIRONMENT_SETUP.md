# Environment setup: local and production

SnowTogether runs in two kinds of environment, with the same game code:

- **Local:** your own computer. No AWS account is needed. A Node.js server runs the same HTTP and
  WebSocket handlers as the Lambda functions, with an in-memory database saved to a JSON file and
  ordinary timers in place of Step Functions and EventBridge Scheduler.
- **Production:** an AWS *stage*, which is one CloudFormation stack named `SnowTogether-<stage>`.
  `prod` is the live game; you can add others such as `dev`. Deploying is covered step by step in
  [AWS_DEPLOYMENT.md](AWS_DEPLOYMENT.md). This guide explains how a deployed stage is configured and
  how to change it.

Commands are for PowerShell on Windows, run in the repository root (the folder that contains
`package.json`). Bash versions are given where they differ.

**Contents**

- [Part 1: Local environment](#part-1-local-environment)
- [Part 2: Production environment on AWS](#part-2-production-environment-on-aws)
- [Part 3: How local and production differ](#part-3-how-local-and-production-differ)
- [Reference: every environment variable](#reference-every-environment-variable)

---

## Part 1: Local environment

### 1.1 Install the prerequisites

| Tool | Version | Notes |
|---|---|---|
| Node.js | 24 recommended (22 or newer works) | Installer from <https://nodejs.org>. It includes npm. |
| A modern browser | Chrome, Edge, Firefox or Safari with WebGL 2 | Hardware acceleration must be on |
| Git | any | Optional; only needed to share code or for Amplify |

Open a new PowerShell window after installing, then check the versions:

```powershell
node -v
```

```powershell
npm -v
```

### 1.2 Install the project's dependencies

In the repository root:

```powershell
npm ci
```

`npm ci` installs the exact versions in `package-lock.json` for every workspace (`apps/web`,
`services/*`, `packages/shared` and `infra`). Use `npm install` instead only when you add or update
a dependency on purpose.

### 1.3 Optional: create a `.env` file

The local environment works with no settings at all. To change something, copy the example file
and uncomment the lines you need:

```powershell
Copy-Item .env.example .env
```

```powershell
notepad .env
```

- **Who reads `.env`:** the local API server reads every variable in it. The Vite web server reads
  the `SNOW_*` variables for its own configuration, and passes the `VITE_*` variables into the
  browser code.
- **Real environment variables win** over values in `.env`.
- **`.env` is gitignored.** Never commit it.
- **Restart** `npm run dev` after editing `.env`.

| Variable | Default | What it does |
|---|---|---|
| `SNOW_API_PORT` | `8787` | Port of the local API server. Vite proxies `/api` and `/ws` to it. |
| `SNOW_DATA_DIR` | `.local-data` | Where the local server saves its database (`db.json`) and generated signing secret (`secret.txt`). |
| `SESSION_SECRET` | generated into `.local-data/secret.txt` | Signing key for local session tokens. |
| `SNOW_LATENCY_MS` | `0` | Adds artificial delay to API responses and WebSocket messages, so you can see how the game behaves on a slow network. Try `180`. |
| `SNOW_VERBOSE` | off | `1` prints debug logs from the local server. |
| `SNOW_GAME_CONFIG` | built-in rules | JSON that overrides game rules, for example `{"matchDurationMs":20000,"countdownMs":2000,"giftCount":8}` for short test matches. Values are clamped to the [allowed ranges](AWS_DEPLOYMENT.md#11-run-a-live-event), and invalid JSON falls back to the defaults. |
| `SNOW_API_TARGET` | `http://localhost:<SNOW_API_PORT>` | Makes the Vite proxy forward `/api` and `/ws` to another *local-style* API server, for example a teammate's machine (`http://192.168.1.20:8787`). For a deployed AWS backend, use [section 1.10](#110-point-the-local-web-app-at-a-deployed-backend) instead. |
| `VITE_HTTP_URL`, `VITE_WS_URL`, `VITE_STAGE` | unset | API endpoints compiled into the web build, for hosting without `config.json` (Amplify). **Leave them unset for local work:** when set, the local web app talks to that backend instead of your local server. |

You can also set a variable for one PowerShell window without a `.env` file:

```powershell
$env:SNOW_LATENCY_MS = "180"
```

Remove it again with `Remove-Item Env:SNOW_LATENCY_MS`. Bash: `SNOW_LATENCY_MS=180 npm run dev`.

### 1.4 Start the game

```powershell
npm run dev
```

This starts two processes in one terminal:

| Prefix | Process | Address |
|---|---|---|
| `api` | Local API server (`tsx watch`, restarts when server code changes) | `http://localhost:8787`, WebSocket on the same port |
| `web` | Vite dev server (hot reload for the UI; game-engine changes reload the page) | `http://localhost:5173`, plus a `Network:` address for your LAN |

Open <http://localhost:5173>, pick a name and an outfit, and create a village. Press **Ctrl+C** to
stop both processes.

To run them in separate terminals, for example to read the logs apart, use `npm run dev:api` in one
and `npm run dev:web` in the other.

### 1.5 Play as several players on one computer

Each `?player=` value in the URL is a separate guest identity, stored in that browser:

- <http://localhost:5173/?player=alice>
- <http://localhost:5173/?player=bob>

Open them in two tabs or windows. Create a village as Alice, open **Invite friends** (the ✉️ button
at the top) to see the 6-character code, and join with it as Bob. A practice match works with a single player. A ranked match
needs two villages with the same number of ready players.

### 1.6 Play from your phone

1. Connect the phone to the same Wi-Fi network as the computer.
2. Find the computer's address. It is the `Network:` line that `npm run dev` prints, or the
   **IPv4 Address** of the Wi-Fi adapter in `ipconfig`.
3. On the phone, open `http://<that address>:5173`, for example `http://192.168.1.16:5173`.
4. If it doesn't load:
   - **Windows Firewall:** the first time, Windows asks whether Node.js may accept connections.
     Allow it on **Private** networks. If you dismissed the prompt, go to **Windows Security** →
     **Firewall & network protection** → **Allow an app through firewall** and tick **Node.js** for
     Private.
   - **Network profile:** the Wi-Fi network must be set to **Private**, not Public (**Settings** →
     **Network & internet** → **Wi-Fi** → your network).
   - **Guest or public Wi-Fi:** some networks block devices from talking to each other. Use a
     hotspot or your home network instead.

Over plain `http://` on a LAN, the browser doesn't allow clipboard access, so the invite panel's
**Copy** and **Share** buttons can't work. Read the 6-character code off the screen instead.

### 1.7 Run the production build locally

`npm start` builds the web app and serves it from the API server, on a single port, the way a
simple host would:

```powershell
npm start
```

Then open <http://localhost:8787>. It honours `PORT` (for example `$env:PORT = "3000"`) as well as
`SNOW_API_PORT`. Use it to check production performance and bundle behaviour without Vite's
development mode.

Alternatively, use Vite's preview server on port 4173, which uses the same proxy as development.
Run `npm run dev:api` in one terminal, then in another:

```powershell
npm run build
```

```powershell
npm run preview -w @snowtogether/web
```

### 1.8 Run the checks

| Command | What it does | Time |
|---|---|---|
| `npm run typecheck` | TypeScript check of every workspace | a few seconds |
| `npm test` | 115 unit tests (Vitest): game rules, collision, protocol, client netcode, dynamic resolution, AWS adapters with a mocked SDK | a few seconds |
| `npm run test:watch` | Re-runs the tests when files change | |
| `npm run smoke` | Starts a throwaway server on port 8799 and plays a complete session over HTTP and WebSockets, 28 checks. Add `$env:SMOKE_VERBOSE = "1"` to see the server's log. | ~15 s |
| `npm run build` | Typecheck and production build of the web app into `apps/web/dist` | a few seconds |

**In the browser:** open the developer console and run `__snow.debugState()`. It shows the room,
your position, the frame rate, CPU time per frame, pixel ratio, draw calls, triangles and the
measured clock offset to the server.

### 1.9 Inspect or reset local data

- The local server keeps everything in `.local-data/db.json` (players, villages, decorations,
  matches and the leaderboard), plus its signing key in `.local-data/secret.txt`.
- **To start from scratch:** stop the servers, delete the folder, and start again. Browsers that
  still remember an old guest simply get a new one.

  ```powershell
  Remove-Item -Recurse -Force .local-data
  ```

- Each browser remembers its guest identity in local storage. Clearing the site data creates a new
  player.

### 1.10 Point the local web app at a deployed backend

To run the UI locally against a real AWS stage, for example to debug the deployed API, create
`apps/web/public/config.json` from the deploy outputs. This file is gitignored.

```powershell
$o = (Get-Content infra\cdk-outputs.json -Raw | ConvertFrom-Json).'SnowTogether-prod'
@{ httpUrl = $o.HttpApiUrl; wsUrl = $o.WebSocketUrl; stage = 'prod' } | ConvertTo-Json | Set-Content -Encoding ascii apps\web\public\config.json
```

```powershell
npm run dev:web
```

- Open <http://localhost:5173>. The browser now talks to AWS directly; the local API isn't used.
- Only `http://localhost:5173` and `http://localhost:4173` are allowed origins on a deployed
  backend. A phone opening your LAN address, or `npm start` on port 8787, is rejected (CORS errors
  and WebSocket 403). To allow another origin, add it to `extraOrigins` (see
  [AWS_DEPLOYMENT.md, step 7](AWS_DEPLOYMENT.md#7-choose-your-deploy-settings)).
- You are playing on that stage's real data. Prefer a `dev` stage over `prod`.
- **Delete the file when you're done:**

  ```powershell
  Remove-Item apps\web\public\config.json
  ```

  While it exists, every build copies it into `apps/web/dist`, so `npm start` would point at AWS
  too. Deploys are not affected: CDK generates its own `config.json`.

### 1.11 Local troubleshooting

| Symptom | Fix |
|---|---|
| `npm.ps1 cannot be loaded because running scripts is disabled` | Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or type `npm.cmd` instead of `npm`. |
| `EADDRINUSE` for port 8787, or `Port 5173 is already in use` | Another process holds the port, often an old dev server. Find it with `Get-NetTCPConnection -LocalPort 5173 -State Listen` and stop that process (`Stop-Process -Id <OwningProcess>`), or move the API with `SNOW_API_PORT`. Vite deliberately refuses to switch ports, because deployed backends only allow 5173 and 4173. |
| The page loads, but creating a profile fails or `/api` returns 502 | The API server isn't running or crashed. Check the `api` lines in the terminal, or start it with `npm run dev:api`. |
| `npm ci` fails with an engine or syntax error | Node.js is too old. Install Node 24 and open a new terminal. |
| Black screen or `WebGL` errors | Turn on hardware acceleration in the browser settings, and update the graphics driver. |
| Choppy on a weak laptop or phone | Open **Settings** in the game and choose a lower graphics tier, or leave it on **Auto**. |
| The phone can't reach the dev server | See [section 1.6](#16-play-from-your-phone). |
| Strange state after big code changes | Stop the servers, delete `.local-data` and start again. |

---

## Part 2: Production environment on AWS

A deployed stage takes no `.env` file. Each kind of setting has its own home, and CDK writes most of
them at deploy time:

| What | Where it lives | Who sets it | How to change it |
|---|---|---|---|
| Account and region | Your AWS CLI profile (`AWS_PROFILE`, region in `~/.aws/config`) | You | [AWS_DEPLOYMENT.md, steps 4–5](AWS_DEPLOYMENT.md#4-choose-a-region) |
| Deploy settings (alert email, budget, origins, RUM, data retention…) | CDK context: `infra/cdk.context.json` (private), `infra/cdk.json`, or `-c key=value` | You | Edit the file, then `npm run deploy`. [Step 7](AWS_DEPLOYMENT.md#7-choose-your-deploy-settings) lists every setting |
| API URLs and RUM settings for the browser | `/config.json` on the website, generated during each deploy | CDK | Redeploy. Never cached by CloudFront |
| Lambda environment variables (table names, endpoints, ARNs) | Each function's configuration | CDK | Change `infra/lib/backend.ts` and redeploy. Manual console edits are lost on the next deploy that touches the function |
| Session signing key | AWS Secrets Manager, generated at first deploy | CDK | [Rotate it](AWS_DEPLOYMENT.md#11-run-a-live-event) in the console |
| Game rules (match length, gifts, points…) | SSM Parameter Store `/snowtogether/<stage>/game-config` | CDK writes the defaults | `aws ssm put-parameter`, live within about 60 s ([step 11](AWS_DEPLOYMENT.md#11-run-a-live-event)) |
| Allowed browser origins | `ALLOWED_ORIGINS` on the functions, and the HTTP API's CORS settings | CDK: the CloudFront URL, `http://localhost:5173`, `http://localhost:4173` and `extraOrigins` | `extraOrigins`, then redeploy |
| Throttling, memory, timeouts, log retention | `infra/lib/backend.ts` | Code | Edit and redeploy |

### 2.1 How the browser finds the backend

At startup the web app loads its endpoints in this order:

1. **`/config.json`**, written by the CDK deploy next to the website:

   ```json
   {
     "httpUrl": "https://abc123.execute-api.ap-south-1.amazonaws.com",
     "wsUrl": "wss://def456.execute-api.ap-south-1.amazonaws.com/prod",
     "stage": "prod",
     "region": "ap-south-1",
     "rum": { "applicationId": "…", "identityPoolId": "…", "guestRoleArn": "…", "region": "ap-south-1", "endpoint": "…" }
   }
   ```

   Because the endpoints aren't compiled into the JavaScript, one build works for every stage, and
   no rebuild is needed when URLs change.
2. **`VITE_HTTP_URL` / `VITE_WS_URL`**, compiled in at build time. Only Amplify Hosting uses these,
   since it has no `config.json`.
3. **Same-origin defaults** (`/api` and `/ws`): the local setups.

To check what a stage is serving, run `Invoke-RestMethod "$($o.WebUrl)/config.json"`.

### 2.2 Lambda environment variables (reference)

CDK sets these on the functions. Never set them by hand: they are listed so that logs and the
console make sense.

| Variable | Functions | Meaning |
|---|---|---|
| `STAGE` | all | Stage name, included in every log line and metric |
| `WORLD_TABLE`, `PRESENCE_TABLE`, `MATCHES_TABLE` | all | DynamoDB table names |
| `WS_MANAGEMENT_ENDPOINT` | all | API Gateway endpoint for pushing messages to WebSocket clients |
| `GAME_CONFIG_PARAM` | all | Name of the SSM parameter with the game rules |
| `SESSION_SECRET_ARN` | ws, http | Secrets Manager secret with the signing key |
| `ALLOWED_ORIGINS` | ws, http | Comma-separated exact origins accepted by the WebSocket `$connect` check |
| `STATE_MACHINE_ARN`, `SCHEDULE_GROUP`, `TIMER_FUNCTION_ARN`, `SCHEDULER_ROLE_ARN`, `DLQ_ARN` | http | What starting a match needs: the Step Functions timer and the one-time recovery schedule |
| `POWERTOOLS_SERVICE_NAME`, `POWERTOOLS_METRICS_NAMESPACE`, `POWERTOOLS_LOG_LEVEL` | all | Structured logging and metrics (`snowtogether`, `SnowTogether`, `INFO`) |

### 2.3 Environments (stages)

- `prod` is the default. Every other stage is created by adding `-c stage=<name>` to the deploy,
  for example `npm run deploy -- -c stage=dev`.
- Each stage is fully separate: its own website URL, APIs, tables, secret, game config parameter,
  alarms, dashboard and RUM monitor. Players and villages never cross between stages.
- The deploy settings in `infra/cdk.context.json` apply to every stage. Override one for a single
  deploy with `-c`, for example `-c budgetUsd=5`.
- A suggested flow:
  1. Develop and test locally (`npm test`, `npm run smoke`).
  2. Deploy to `dev` and play-test there. The smoke test can run against `dev`
     ([AWS_DEPLOYMENT.md, step 10](AWS_DEPLOYMENT.md#10-verify-the-deployment)).
  3. Deploy `prod` and run the checks from [step 10](AWS_DEPLOYMENT.md#10-verify-the-deployment).
  4. Destroy `dev` when you no longer need it: `npm run destroy -- -c stage=dev`.

### 2.4 Production checklist

Before you share the URL:

- [ ] `alertEmail` set in `infra/cdk.context.json`, and the subscription confirmed
- [ ] `npm test` passes and the deploy finished without errors
- [ ] `/health` returns `ok`, and `/config.json` shows the right URLs and stage
- [ ] One full match played on the deployed URL, from a phone on mobile data and from a laptop
- [ ] The dashboard shows traffic, and every alarm is OK
- [ ] Lambda concurrency quota checked ([step 11](AWS_DEPLOYMENT.md#11-run-a-live-event))
- [ ] Game rules in SSM set the way you want them for the event
- [ ] Decided whether the tables must survive a `destroy` (`retainData`)

---

## Part 3: How local and production differ

The game rules and request handlers are the same code in both. Only the adapters around them
change:

| Concern | Local | Production (AWS) |
|---|---|---|
| Website | Vite dev server (5173), or `npm start` (8787) | S3 + CloudFront, HTTPS, security headers, global cache |
| HTTP API | Node `http` server, behind the Vite proxy at `/api` | API Gateway HTTP API (own domain), with CORS and throttling |
| Real-time | `ws` WebSocket server, behind the proxy at `/ws` | API Gateway WebSocket API. Connections last at most 2 hours, then the client reconnects |
| Database | In memory, saved to `.local-data/db.json` | DynamoDB (3 on-demand tables, TTL, point-in-time recovery on World) |
| Match timers | `setTimeout` | Step Functions, plus an EventBridge Scheduler recovery schedule |
| Festival round closing | Every 60 seconds (`setInterval`) | Every 5 minutes (EventBridge Scheduler) |
| Signing key | `.local-data/secret.txt` or `SESSION_SECRET` | Secrets Manager |
| Game rules | `SNOW_GAME_CONFIG` | SSM Parameter Store, cached for 60 s |
| Browser origin check | Off: any origin, so phones on the LAN work | Exact list: CloudFront URL, localhost 5173/4173, `extraOrigins` |
| Throttling | None | 200 rps WebSocket actions, 1000 rps movement, 50 rps HTTP (bursts 400, 2000, 100) |
| Logs and metrics | Terminal output; metrics are discarded | CloudWatch Logs (JSON, 1 week), custom metrics, dashboard, alarms, X-Ray, RUM |
| Network latency | Near zero (simulate it with `SNOW_LATENCY_MS`) | Real: tens to hundreds of ms depending on region and network |
| Cost | Free | Pay per use, about $1–2 for an idle month |

What this means in practice:

- **Something works locally but not on AWS?** Check the origin list first (CORS errors, WebSocket
  403), then the CloudWatch logs.
- **Test timing-sensitive changes** with `SNOW_LATENCY_MS=180` locally, then on a `dev` stage.

---

## Reference: every environment variable

| Variable | Read by | Default | Purpose |
|---|---|---|---|
| `SNOW_API_PORT` | Local API server, Vite proxy | `8787` | Local API port. The smoke test always starts its own server on `8799`. |
| `PORT` | Local API server, `npm start` only | — | Port for the single-server mode, as hosting platforms set it |
| `SNOW_DATA_DIR` | Local API server | `.local-data` | Local database and secret folder |
| `SESSION_SECRET` | Local API server | generated | Local token signing key |
| `SNOW_LATENCY_MS` | Local API server | `0` | Simulated network delay |
| `SNOW_VERBOSE` | Local API server | off | `1` prints debug logs |
| `SNOW_GAME_CONFIG` | Local API server | built-in rules | Game rule overrides (JSON) |
| `SNOW_API_TARGET` | Vite dev and preview proxy | local API | Proxy `/api` and `/ws` to another local-style server |
| `VITE_HTTP_URL`, `VITE_WS_URL`, `VITE_STAGE` | Web build | unset | Endpoints compiled in when there is no `config.json` (Amplify) |
| `SMOKE_URL`, `SMOKE_WS_URL` | `npm run smoke` | unset (starts its own server) | Run the smoke test against a deployed stage. Both are required, because the HTTP and WebSocket APIs are on different hosts |
| `SMOKE_VERBOSE` | `npm run smoke` | off | `1` prints the throwaway server's logs |
| `AWS_PROFILE` | AWS CLI, CDK | `default` | Which AWS CLI profile, and so which account and credentials |
| `AWS_REGION` | AWS CLI, CDK | the profile's region | Overrides the region for one shell session |

`CDK_DEFAULT_ACCOUNT` and `CDK_DEFAULT_REGION` appear in `infra/bin/app.ts`. The CDK CLI sets them
itself from your profile, so you never set them.

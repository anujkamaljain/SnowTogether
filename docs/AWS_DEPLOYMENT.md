# Deploying SnowTogether to AWS

This guide walks from a brand-new AWS account to a live game URL. It then covers running an event,
shipping updates, a second test environment and teardown.

- **Shell:** the commands are for PowerShell on Windows. Run them in the repository root (the folder
  that contains `package.json`) unless a step says otherwise. On macOS or Linux the commands are the
  same, except where a bash version is given.
- **Time:** about 45 minutes the first time, most of it account setup. Later deploys take a few
  minutes.
- **Cost:** the stack has no hourly charges. Expect about $1–2 for an idle month and $15–25 for a
  busy hackathon weekend. [AWS.md](AWS.md#cost-and-the-100-credit) has the breakdown. On the Free
  account plan you can't be charged at all.
- **What you get:** one CloudFormation stack, `SnowTogether-<stage>` (`SnowTogether-prod` by
  default), with about 110 resources. [AWS.md](AWS.md) explains the architecture and every service.
- **Local development and the full configuration reference:** see
  [ENVIRONMENT_SETUP.md](ENVIRONMENT_SETUP.md).

> **What has been verified (18 Dec 2026).** Every command that doesn't need an AWS account was run
> on Windows 11 with Node 24.22, npm 12.0, AWS CLI 2.36 and CDK CLI 2.1151. That covers the build,
> the tests, `cdk synth` with each setting, the bootstrap pre-check, and the deployed-mode smoke test
> (run against a local server). The stack has **not yet been deployed to a real AWS account** from
> this repository. Treat your first deploy as its first live run, and do every check in
> [step 10](#10-verify-the-deployment).

## Overview

| Step | What | How often |
|---|---|---|
| [1](#1-create-and-secure-the-aws-account) | Create and secure the AWS account | Once |
| [2](#2-create-an-admin-user-for-everyday-work) | Create an admin user for everyday work | Once |
| [3](#3-install-the-tools-and-the-project) | Install the tools and the project | Once per computer |
| [4](#4-choose-a-region) | Choose a region | Once |
| [5](#5-sign-the-aws-cli-in) | Sign the AWS CLI in | Each work session |
| [6](#6-bootstrap-cdk) | Bootstrap CDK | Once per account and region |
| [7](#7-choose-your-deploy-settings) | Choose your deploy settings | Once |
| [8](#8-deploy) | Deploy | Every release |
| [9](#9-confirm-the-alert-email) | Confirm the alert email | Once |
| [10](#10-verify-the-deployment) | Verify the deployment | Every release |
| [11](#11-run-a-live-event) | Run a live event | During events |
| [12](#12-ship-updates) | Ship updates | As needed |
| [13](#13-add-a-test-stage) | Add a test stage | Optional |
| [14](#14-optional-host-the-frontend-on-aws-amplify) | Host the frontend on AWS Amplify | Optional |
| [15](#15-tear-down) | Tear down | At the end |

---

## 1. Create and secure the AWS account

1. Go to <https://aws.amazon.com/free> and choose **Create a free account**. You need an email
   address, a phone number and a payment card (used for identity verification).
2. Choose an account plan when asked:

   | | Free plan | Paid plan |
   |---|---|---|
   | Credits | USD 100 at sign-up, and up to USD 100 more for completing activities | Same |
   | Charges | None. Usage only draws down credits | Pay-as-you-go for usage beyond the credits |
   | Services | A selection of services (AWS excludes things that could use up credits, such as Savings Plans or Reserved Instances) | All services |
   | When it ends | After 6 months or when the credits are used up, whichever comes first. The account then closes unless you upgrade within 90 days | Doesn't close |

   **The Free plan is the safest choice for a hackathon:** it can't produce a bill. You can upgrade
   at any time (Billing and Cost Management console → **Upgrade plan**), and the remaining credits
   carry over. You can't switch back.
3. Sign in as the **root user** (the email address you signed up with) and turn on MFA: account
   name (top right) → **Security credentials** → **Assign MFA device**.
4. **Don't enable AWS Organizations, IAM Identity Center or Control Tower on this account.** The
   AWS Free Tier terms say that a Free-plan account that enrolls in AWS Organizations is upgraded to
   the Paid plan and can no longer use or earn Free Tier credits. IAM Identity Center normally
   needs Organizations, so this guide uses an IAM user with `aws login` instead.

## 2. Create an admin user for everyday work

Use the root user only for account and billing tasks. Deploy with an IAM user:

1. In the console search bar, open **IAM** → **Users** → **Create user**.
2. User name: `snow-admin`. Tick **Provide user access to the AWS Management Console**. If you are
   asked how, choose **I want to create an IAM user**, not the Identity Center option (see step 1.4).
   Set a custom password.
3. **Set permissions** → **Attach policies directly** → tick **AdministratorAccess**. CDK creates IAM
   roles and many kinds of resources, so it needs broad permissions.
4. Choose **Create user**. Copy the **Console sign-in URL** that is shown, which looks like
   `https://123456789012.signin.aws.amazon.com/console`.
5. Sign out, open that URL and sign in as `snow-admin`. Add MFA for this user too: **IAM** →
   **Users** → `snow-admin` → **Security credentials** → **Assign MFA device**.

## 3. Install the tools and the project

| Tool | Version | Install on Windows | Check |
|---|---|---|---|
| Node.js | 24 (22 or newer works; Lambda runs 24) | Installer for v24 from <https://nodejs.org> | `node -v` |
| AWS CLI | v2, recent enough to have `aws login` | `winget install -e --id Amazon.AWSCLI` | `aws --version` |
| Git | any | `winget install -e --id Git.Git` | only needed for Amplify ([step 14](#14-optional-host-the-frontend-on-aws-amplify)) |

You don't need Docker: the Lambda code is bundled with esbuild from the repository. You don't need a
global CDK install either: `npm ci` installs the CDK CLI into the project, and the npm scripts use
it.

Open a **new** PowerShell window, so it picks up the updated PATH, then go to the repository root:

```powershell
npm ci
```

`npm ci` installs the exact versions from `package-lock.json`. Then make sure everything works
before you involve AWS:

```powershell
npm test
```

You should see 115 passing tests. Optionally, run `npm run smoke` as well. It plays a complete
session against a throwaway local server, and should end with `28 checks passed`.

If PowerShell says *running scripts is disabled on this system* when you run `npm`, see
[Troubleshooting](#troubleshooting).

## 4. Choose a region

All game data and functions live in one region; CloudFront serves the website worldwide either way.
Pick the region closest to your players:

| Players mostly in | Region | Code |
|---|---|---|
| India | Asia Pacific (Mumbai) | `ap-south-1` |
| South-East Asia | Asia Pacific (Singapore) | `ap-southeast-1` |
| Europe | Europe (Ireland) | `eu-west-1` |
| North America | US East (N. Virginia) | `us-east-1` |

For example, players in India get about 30–50 ms round trips to Mumbai, compared with about 250 ms
to N. Virginia. All four regions offer every service the stack uses, including CloudWatch RUM.

Create an AWS CLI profile named `snowtogether` with your region:

```powershell
aws configure set region ap-south-1 --profile snowtogether
```

```powershell
aws configure get region --profile snowtogether
```

## 5. Sign the AWS CLI in

`aws login` uses your console sign-in to get short-lived credentials. No access keys are stored on
disk.

```powershell
aws login --profile snowtogether
```

A browser window opens. Sign in as `snow-admin` (or choose that session if you are already signed
in) and approve the request. The CLI then refreshes the credentials automatically for as long as
the login session is valid. Run the command again when a command reports an expired token.

Tell this PowerShell window to use the profile, then check who you are:

```powershell
$env:AWS_PROFILE = "snowtogether"
```

```powershell
aws sts get-caller-identity
```

The output should show your 12-digit `Account` and an `Arn` ending in `:user/snow-admin`.
`$env:AWS_PROFILE` lasts until you close the window, so set it again in every new window (bash:
`export AWS_PROFILE=snowtogether`). The deploy scripts and the CDK CLI read it too.

<details>
<summary>Alternative: access keys</summary>

If `aws login` isn't available to you, create an access key: **IAM** → **Users** → `snow-admin` →
**Security credentials** → **Create access key** → **Command Line Interface (CLI)**. Then run
`aws configure --profile snowtogether` and paste the key ID and secret. Access keys don't expire,
so delete them when the event is over and never commit them.

</details>

## 6. Bootstrap CDK

Do this once for each account and region combination:

```powershell
npm run bootstrap
```

This creates a stack named `CDKToolkit`. It holds an S3 bucket and an ECR repository for deployment
assets, plus the IAM roles CDK deploys with. It takes 1–3 minutes and ends with a line like
`Environment aws://123456789012/ap-south-1 bootstrapped`. You can run it again safely. It doesn't
need a web build, because the script passes `-c skipWeb=true`.

The CDK CLI sends anonymous usage telemetry to AWS by default. To opt out, run
`npx cdk cli-telemetry --disable` (or `--status` to check).

## 7. Choose your deploy settings

Deploy settings are CDK *context* values. Put the ones you want to keep in
`infra/cdk.context.json`. That file is gitignored, so your email address never ends up in the
repository. Create it in any editor, for example `notepad infra\cdk.context.json`:

```json
{
  "alertEmail": "you@example.com",
  "budgetUsd": 20
}
```

It must be valid JSON: double quotes, and no comma after the last entry.

| Setting | Default | What it does |
|---|---|---|
| `alertEmail` | none | Email address for alarm notifications. It also creates a monthly AWS Budgets budget. **Recommended.** |
| `budgetUsd` | `20` | Budget amount in USD. You get emails when actual spend passes 50 %, 80 % and 100 %, and when forecast spend passes 100 %. The budget counts the whole account's gross spend, before credits, so it warns you while the credits are being used. Only used when `alertEmail` is set. |
| `stage` | `prod` | The environment name: stack `SnowTogether-<stage>`. It also prefixes resource names, the SSM parameter, the dashboard and the alarms. Use 1–20 lowercase letters, digits or hyphens, starting with a letter. **Set it on the command line** (`-c stage=dev`). `infra/cdk.json` already sets `prod`, and that value takes precedence over `cdk.context.json`. |
| `enableRum` | `true` | `false` skips CloudWatch RUM (real-user monitoring) and its Cognito identity pool. |
| `cdn` | `true` | `false` leaves out CloudFront and the website bucket. Use it when AWS hasn't yet allowed your account to create CloudFront distributions (see [Troubleshooting](#troubleshooting)), and host the site on Amplify instead ([step 14](#14-optional-host-the-frontend-on-aws-amplify)). Add the Amplify URL to `extraOrigins`. RUM then monitors that domain. |
| `extraOrigins` | none | Extra browser origins allowed to call the APIs, for example an Amplify domain. In the JSON file use a list: `["https://main.d123abc.amplifyapp.com"]`. On the command line, separate them with commas. The CloudFront URL, `http://localhost:5173` and `http://localhost:4173` are always allowed. |
| `retainData` | `false` | `true` keeps the three DynamoDB tables (with deletion protection on) when the stack is destroyed. |
| `reservedConcurrency` | unset | Reserved Lambda concurrency for the `ws` and `http` functions. Leave it unset unless your account's concurrency quota is well above 100: Lambda always keeps 100 unreserved. |
| `skipWeb` | `false` | Deploy the backend without uploading the website. The CloudFront distribution is still created. |
| `webDist` | `apps/web/dist` | Upload a web build from another folder. |

**Settings passed on the command line apply to that one deploy only.** For example,
`npm run deploy -- -c budgetUsd=30` uses 30 just this time. The `--` is required, so that npm passes
the settings on to CDK. The next deploy without it goes back to the value from the file or the
default. In the same way, deploying without `alertEmail` *removes* the budget and the email
subscription. That is why the file is the recommended place for your settings.

Values are looked up in this order, and the first one found wins: command line (`-c`), then
`infra/cdk.json`, then `infra/cdk.context.json`, then the default.

## 8. Deploy

```powershell
npm run deploy
```

This runs:

1. `npm run build`: typecheck and production build of the web app into `apps/web/dist`.
2. `cdk synth`: generates the CloudFormation template and bundles the four Lambda functions with
   esbuild.
3. `cdk deploy`: uploads the assets, then CloudFormation creates or updates the stack. CloudFront
   takes the longest. On the first deploy expect roughly 5–10 minutes.
4. Website upload: the build is copied to S3, `/config.json` is generated with this stage's API
   URLs, and the CloudFront cache is invalidated.
5. The outputs are printed and written to `infra/cdk-outputs.json`.

The deploy doesn't stop to ask about IAM or security changes (`--require-approval never`). To review
the changes first, run `npm run diff`. If you close the terminal during a deploy, CloudFormation
carries on; follow it in the CloudFormation console.

**Stack outputs**

| Output | What it is |
|---|---|
| `WebUrl` | The game: share this link with players |
| `HttpApiUrl` | HTTP API base URL (sessions, villages, matches, leaderboard) |
| `WebSocketUrl` | Real-time WebSocket URL. It always ends in `/prod`, the API Gateway stage name, whatever your CDK stage is |
| `DashboardUrl` | The CloudWatch dashboard |
| `StateMachineArn` | The Step Functions match timer |
| `WorldTableName`, `PresenceTableName`, `MatchesTableName` | DynamoDB tables |
| `SiteBucketName`, `DistributionId` | Website bucket and CloudFront distribution |
| `DeadLetterQueueUrl` | SQS queue that collects failed timer and festival invocations |
| `AlarmTopicArn` | SNS topic that the alarms publish to |
| `RumAppMonitorId` | CloudWatch RUM app monitor (when `enableRum` is on) |

Load the outputs into PowerShell. The later steps use `$o`:

```powershell
$o = (Get-Content infra\cdk-outputs.json -Raw | ConvertFrom-Json).'SnowTogether-prod'
$o | Format-List
```

Each deploy rewrites `infra/cdk-outputs.json` with the outputs of the stage it deployed. To read
another stage's outputs from AWS:

```powershell
aws cloudformation describe-stacks --stack-name SnowTogether-prod --query "Stacks[0].Outputs[].[OutputKey,OutputValue]" --output table
```

## 9. Confirm the alert email

If you set `alertEmail`, you receive an email titled **AWS Notification - Subscription
Confirmation**. Choose **Confirm subscription**, or alarms can't reach you. Budget emails don't
need a confirmation.

No email? Check the spam folder. Then open the SNS console → **Subscriptions**, select the pending
subscription and choose **Request confirmation**.

## 10. Verify the deployment

1. **API health:**

   ```powershell
   Invoke-RestMethod "$($o.HttpApiUrl)/health"
   ```

   Expected: `ok : True` and `stage : prod`.
2. **Runtime config.** The website reads this at startup:

   ```powershell
   Invoke-RestMethod "$($o.WebUrl)/config.json"
   ```

   Expected: `httpUrl` and `wsUrl` matching the outputs, your `stage` and `region`, and a `rum`
   block (unless `enableRum` is `false`).
3. **Open the game:**

   ```powershell
   Start-Process $o.WebUrl
   ```

   Pick a name, create a village and walk around.
4. **Second player.** Open the same URL in a private window, or on a phone using mobile data (it's
   a public HTTPS site). Join the village with its invite code. Each player should see the other
   move, and decorations should appear for both.
5. **A match.** Walk through the ice portal and start a **practice** match (one player is enough).
   Collect gifts and wait for the finale. This exercises the Step Functions timer and the finalize
   path. For a **ranked** match you need two villages with the same number of ready players.
6. **Dashboard.** Open `DashboardUrl`. The graphs fill within about 5 minutes and every alarm should
   be OK (green).

**Optional: automated end-to-end test on a throwaway stage.** `npm run smoke` can play a scripted
session against a deployed stage. Point it at a separate stage, not at `prod`: it creates three
guest players and two villages ("Smoke Hollow" and "Frost Ridge") that stay on that stage's
leaderboard. It needs both URLs, because the HTTP and WebSocket APIs live on different hosts.

```powershell
npm run deploy -- -c stage=smoke -c alertEmail=
```

```powershell
$t = (Get-Content infra\cdk-outputs.json -Raw | ConvertFrom-Json).'SnowTogether-smoke'
$env:SMOKE_URL = $t.HttpApiUrl
$env:SMOKE_WS_URL = $t.WebSocketUrl
npm run smoke
```

It takes about a minute and should end with `28 checks passed`. Then clean up:

```powershell
Remove-Item Env:SMOKE_URL, Env:SMOKE_WS_URL
```

```powershell
npm run destroy -- -c stage=smoke -c alertEmail=
```

`-c alertEmail=` (empty) skips the alarm email and the budget for this short-lived stack, so it
doesn't create a second account-wide budget. Every stack has its own CloudFront distribution, so
the deploy and the destroy each take a few minutes.

## 11. Run a live event

**Before the event**

- **Check the Lambda concurrency quota.** New accounts can start with as few as 10 concurrent
  executions:

  ```powershell
  aws lambda get-account-settings --query "AccountLimit.ConcurrentExecutions"
  ```

  10 is enough for demos and judging. For larger crowds, open **Service Quotas** → **AWS Lambda** →
  **Concurrent executions** → **Request increase at account level** (for example to 1000). Do it
  days ahead: approval isn't instant.
- Play a full match on the deployed URL from a phone and from a laptop.
- Make sure the alert email subscription is confirmed ([step 9](#9-confirm-the-alert-email)).

**During the event**

- **Dashboard** (`DashboardUrl`): WebSocket traffic, HTTP requests and errors, match timers, Lambda
  invocations, errors and p95 duration, DynamoDB load and throttles, and game metrics (moves, gift
  claims, finalizes, dead-letter queue depth).
- **Alarm emails** arrive for any Lambda error, a message in the dead-letter queue, a failed match
  finalize, 5 or more HTTP 5xx in 5 minutes, or 5 or more WebSocket integration errors in 5 minutes.
- **Logs.** Each Lambda function writes JSON logs (kept for 1 week) to its own log group, named
  `SnowTogether-<stage>-Backend<Function>Logs…`. To follow the WebSocket function live:

  ```powershell
  $lg = aws logs describe-log-groups --log-group-name-prefix SnowTogether-prod-BackendWsLogs --query "logGroups[0].logGroupName" --output text
  aws logs tail $lg --follow --since 10m
  ```

  Replace `Ws` with `Http`, `Timer` or `Festival` for the other functions. If `$lg` comes back as
  `None`, open the function in the Lambda console instead (its name starts with
  `SnowTogether-prod-BackendWsFn`) → **Monitor** → **View CloudWatch logs**.

  To search across all functions, open **CloudWatch** → **Logs Insights**, select the four
  `SnowTogether-prod-Backend…Logs…` log groups and run:

  ```
  fields @timestamp, fn, level, message, route, code, err
  | filter level in ["ERROR", "WARN"]
  | sort @timestamp desc
  | limit 50
  ```

- **Traces:** CloudWatch → **X-Ray traces** → **Trace map** shows latency per function and the
  match timer.
- **Real-user monitoring:** CloudWatch → **RUM** (under *Application Signals* or *Application
  monitoring*, depending on the console version) → `snowtogether-prod` shows page load times,
  JavaScript errors and API latency from players' browsers.
- **Credits and spend:** the **Billing and Cost Management** home page shows the remaining credits
  (and, on the Free plan, the days left). **Cost Explorer** breaks spend down by service.

**Tune the game without redeploying.** The rules live in the SSM parameter
`/snowtogether/<stage>/game-config` as JSON. Write the JSON to a file first: PowerShell 5.1 strips
the quotes out of JSON passed directly on the command line.

```powershell
Set-Content -Path game-config.json -Encoding ascii -Value '{"matchDurationMs":90000,"giftCount":25}'
```

```powershell
aws ssm put-parameter --name /snowtogether/prod/game-config --type String --overwrite --value file://game-config.json
```

```powershell
aws ssm get-parameter --name /snowtogether/prod/game-config --query Parameter.Value --output text
```

- The functions pick up the new value within about 60 seconds. Matches that have already started
  keep their timing.
- The JSON *replaces* the previous value. Keys you leave out go back to their defaults, and `{}`
  restores all of them. Values outside the allowed range are clamped, and if the JSON can't be
  parsed, the functions keep using the last good value (or the defaults) and log a warning.
- Change `festivalRoundMs` only between events: it moves the round boundaries, and so which ranked
  matches count as "this round".
- A later `npm run deploy` leaves your value alone, unless the defaults in
  `packages/shared/src/constants.ts` changed since the last deploy. In that case CloudFormation
  writes the new defaults over it, so set it again afterwards.

| Key | Default | Allowed range | Meaning |
|---|---|---|---|
| `matchDurationMs` | `60000` | 15000–300000 | Length of a Gift Hunt |
| `countdownMs` | `5000` | 1000–30000 | Countdown before a match starts |
| `giftCount` | `20` | 2–40 | Gifts spawned per match |
| `giftPoints` | `10` | 1–1000 | Points per gift |
| `maxPlayersPerSide` | `2` | 1–4 | Players per village in a match |
| `revealDelayMs` | `3000` | 1000–15000 | Delay between the end of a match and the synchronized finale |
| `festivalRoundMs` | `1800000` | 60000–604800000 | Festival round length (one ranked match per village per round) |
| `seasonPoints` | `{"win":100,"loss":25,"tie":50}` | 0–10000 each | Season points per result |

**Rotate the session signing key** only if it may have leaked. It is a Secrets Manager secret whose
description is *SnowTogether prod: session token signing key*. In the Secrets Manager console open
it, choose **Retrieve secret value** → **Edit**, and enter a new random value of at least 32
characters.

- Players keep their identity. Refresh tokens don't depend on the key, and browsers renew their
  session automatically when a request is rejected.
- Lambda containers that are already running keep the old key until they are replaced. Until then,
  some requests fail once and are retried, so rotate between events, not during one.

**Limits to know:** API Gateway closes WebSocket connections after 2 hours, and the client reconnects
automatically. The stage throttles are 200 requests/s (burst 400) for WebSocket actions, 1000/s
(burst 2000) for movement and 50/s (burst 100) for the HTTP API. You can raise them in
`infra/lib/backend.ts`.

## 12. Ship updates

1. Change the code, then run `npm test` (and `npm run smoke` for gameplay changes).
2. Preview what will change in AWS:

   ```powershell
   npm run diff
   ```

3. Deploy:

   ```powershell
   npm run deploy
   ```

- **Website changes** are live as soon as the deploy finishes: `index.html` and `config.json` are
  never cached, and CloudFront is invalidated. Players get the new version when they reload. Files
  from earlier builds stay in the bucket, so a tab that is already open keeps working.
- **Backend changes** apply to new Lambda invocations straight away. Open WebSocket connections stay
  connected.
- **A failed deploy** rolls back automatically, and the previous version keeps running. Fix the
  problem and deploy again. To undo a release that succeeded, deploy the previous version of the
  code.

## 13. Add a test stage

Every stage is a complete, separate copy of the game, with its own URL, tables, alarms, dashboard
and game config:

```powershell
npm run deploy -- -c stage=dev
```

- Settings from `infra/cdk.context.json` apply to every stage. Override them per deploy, for example
  `-c budgetUsd=5`, or `-c alertEmail=` to skip the alarm email and the budget.
- AWS Budgets budgets cover the whole account, not one stage. With `alertEmail` set on two stages,
  you get two budgets and therefore duplicate budget emails.
- The usual flow: deploy to `dev`, test there (the smoke test in [step 10](#10-verify-the-deployment)
  is safe there), then deploy `prod`.
- Remove it with `npm run destroy -- -c stage=dev`.

## 14. Optional: host the frontend on AWS Amplify

The stack normally serves the game from CloudFront. Amplify Hosting is the alternative in two cases:

- **Your account can't create CloudFront distributions yet.** Some brand-new accounts need AWS
  Support to allow CloudFront first (see [Troubleshooting](#troubleshooting)). Use **14a** to go
  live in the meantime.
- **You want Git-based builds**, for example a preview deployment for every branch. Use **14b**.

The backend (APIs, functions, tables, timers, monitoring) stays in the CDK stack either way.

### 14a. Manual deployment from your machine

No Git connection is needed. `npm run deploy:amplify` uploads the local build.

1. **Create the Amplify app and its branch** once. They use the region of your profile:

   ```powershell
   aws amplify create-app --name snowtogether-prod --platform WEB --query app.appId --output text
   ```

   ```powershell
   aws amplify create-branch --app-id <appId> --branch-name main --stage PRODUCTION
   ```

   Replace `<appId>` with the ID the first command printed. The game will be at
   `https://main.<appId>.amplifyapp.com`.
2. **Point the stack at it.** In `infra/cdk.context.json`, add `cdn` (only while CloudFront isn't
   available) and the Amplify URL:

   ```json
   {
     "alertEmail": "you@example.com",
     "budgetUsd": 20,
     "cdn": false,
     "extraOrigins": ["https://main.<appId>.amplifyapp.com"]
   }
   ```

3. **Deploy the backend:** `npm run deploy`. Its `WebUrl` output is now the Amplify URL, and the
   RUM monitor watches that domain.
4. **Publish the website:**

   ```powershell
   npm run deploy:amplify
   ```

   The script writes `config.json` from the stack's `WebConfig` output (API URLs and RUM settings),
   sets the app's security headers (the same Content-Security-Policy as the CloudFront site) and its
   single-page-app rewrite, zips `apps/web/dist`, uploads it and waits until it's live. That takes
   about a minute.
5. **Check it** with [step 10](#10-verify-the-deployment). `$o.WebUrl` is the Amplify URL.

After later changes, `npm run deploy` rebuilds the web app and updates the backend; then run
`npm run deploy:amplify` to publish the new build. For a web-only change, `npm run build` followed
by `npm run deploy:amplify` is enough.

Amplify's CDN isn't purged by these manual deployments, and an edge location may keep an older
`index.html` that points at an earlier entry script. Pages now get a 60-second CDN lifetime, and the
script re-publishes every earlier entry file name (listed in `scripts/amplify-entries.json`) as a copy
of the current one, so even a stale page starts the newest version. Commit that file when a deploy
changes it.

**Moving to CloudFront later:** once AWS Support has allowed CloudFront, remove `"cdn": false` and
run `npm run deploy`. Keep the Amplify URL in `extraOrigins` if both sites should keep working.

### 14b. Git-based builds

The repository's `amplify.yml` installs dependencies at the root with `npm ci`, runs
`npm run build -w @snowtogether/web` and publishes `apps/web/dist`.

1. **Deploy the backend** ([step 8](#8-deploy)). Add `-c skipWeb=true` if CloudFront shouldn't
   serve the site.
2. **Put the code in a Git repository** on GitHub, GitLab or Bitbucket (a private repository is
   fine). `.gitignore` already keeps out `.env`, `.local-data`, `infra/cdk.context.json`,
   `infra/cdk-outputs.json`, build output and `node_modules`.

   ```powershell
   git init
   ```

   ```powershell
   git add .
   ```

   ```powershell
   git commit -m "SnowTogether"
   ```

   If Git asks who you are, set your name and email once with `git config --global user.name` and
   `git config --global user.email`, then commit again. Next, create an empty repository on your
   Git host, add it as the remote and push. The host shows the exact `git remote add` and
   `git push` commands.
3. **Create the Amplify app:** Amplify console → **Create new app** → your Git provider → authorize
   → choose the repository and branch. Leave **My app is a monorepo** unticked: `amplify.yml` handles
   the workspaces itself.
4. **Environment variables** (Advanced settings, or later under **Hosting** → **Environment
   variables**), with values from `infra/cdk-outputs.json`:

   | Variable | Value |
   |---|---|
   | `VITE_HTTP_URL` | `HttpApiUrl` |
   | `VITE_WS_URL` | `WebSocketUrl` |
   | `VITE_STAGE` | `prod` (optional label) |

5. **Save and deploy.** When the build finishes, note the app's domain, for example
   `https://main.d123abc.amplifyapp.com`.
6. **SPA rewrite:** **Hosting** → **Rewrites and redirects** → add a rule. Source address:
   `</^[^.]+$|\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webmanifest)$)([^.]+$)/>`.
   Target address: `/index.html`. Type: `200 (Rewrite)`.
7. **Allow the Amplify domain on the backend.** Add it to `infra/cdk.context.json`:

   ```json
   {
     "alertEmail": "you@example.com",
     "budgetUsd": 20,
     "extraOrigins": ["https://main.d123abc.amplifyapp.com"]
   }
   ```

   Then run `npm run deploy`. Keep it in the file: a deploy without it removes the origin, and the
   Amplify site stops connecting.
8. Open the Amplify URL and repeat the checks from [step 10](#10-verify-the-deployment).

Differences from the CloudFront site (14b only; 14a sets both): there is no RUM, because Git builds
get no `config.json`, and CloudFront's security headers (CSP, HSTS and so on) aren't applied unless
you add custom headers in Amplify. Amplify bills build minutes and hosting traffic, which stays small at
hackathon scale. If `npm ci` fails on Amplify because of a missing platform-specific optional
package, change the install command in `amplify.yml` to `npm install`.

## 15. Tear down

```powershell
npm run destroy
```

For another stage, add `-- -c stage=dev`. This deletes everything in the stack: the website bucket
(emptied automatically), CloudFront, the APIs, the functions, the tables, the state machine,
schedules, alarms, the dashboard and the RUM monitor. CloudFront is the slowest part, so allow 5–15
minutes.

What remains afterwards:

- **With `retainData=true`**, the DynamoDB tables stay, with deletion protection on. To delete them,
  open the table in the DynamoDB console, turn off deletion protection under **Additional settings**,
  then delete the table.
- **The session secret** is scheduled for deletion and kept for a recovery window, at no charge.
- **The `CDKToolkit` stack** stays, because other CDK apps can share it. Its asset bucket costs
  cents per month. To remove it, delete the `CDKToolkit` stack in the CloudFormation console, then
  empty and delete the retained bucket whose name starts with `cdk-hnb659fds-assets-`.
- **Log groups** that CDK helper functions created on their own (names starting with
  `/aws/lambda/SnowTogether-`) may remain. Delete them in CloudWatch → **Log groups**.
- **The Amplify app**, if you host the site there ([step 14](#14-optional-host-the-frontend-on-aws-amplify)),
  isn't part of the stack. Delete it in the Amplify console, or with
  `aws amplify delete-app --app-id <app id>`.

---

## Troubleshooting

| Symptom | Cause and fix |
|---|---|
| `npm.ps1 cannot be loaded because running scripts is disabled on this system` | PowerShell's execution policy blocks npm's PowerShell shim. Run `Set-ExecutionPolicy -Scope CurrentUser RemoteSigned` once, or type `npm.cmd` instead of `npm`. |
| `Unable to resolve AWS account to use` | The CLI has no credentials. Run `aws login --profile snowtogether` and `$env:AWS_PROFILE = "snowtogether"` in this window ([step 5](#5-sign-the-aws-cli-in)). |
| `ExpiredToken` or `The security token included in the request is expired` | Sign in again with `aws login --profile snowtogether`. |
| `SSM parameter /cdk-bootstrap/hnb659fds/version not found. Has the environment been bootstrapped?` | This account and region haven't been bootstrapped, or the profile points at a different region. Run `npm run bootstrap` and check the region with `aws configure get region --profile snowtogether`. |
| `The web app has not been built` | Run `npm run build`, or deploy with `npm run deploy`, which builds first. |
| `OptInRequired`, `SubscriptionRequiredException` or `NotSignedUp` (*needs a subscription for the service*) from every service, during `npm run bootstrap` or later | The account's registration isn't finished, so AWS hasn't switched its services on yet. In the console, check the notifications (bell icon) for a failed *customer verification*, and **Billing and Cost Management** → **Payment preferences** for a payment method that still needs verifying. Activation usually follows within minutes but can take up to 24 hours. `aws s3api list-buckets` stops failing once it's done. |
| `Your account must be verified before you can add new CloudFront resources` | Some new accounts must be verified before they can create CloudFront distributions. Open **Support Center** → **Create case** → **Account and billing** (free on every plan), paste the error message and ask for the account to be verified for CloudFront. Meanwhile, deploy with `"cdn": false` and host the site on Amplify ([step 14a](#14a-manual-deployment-from-your-machine)). |
| A deploy fails and the stack ends in `ROLLBACK_COMPLETE` | A *first* deploy that fails rolls back everything it created. Read the first failed event in the CloudFormation console and fix the cause. The next `npm run deploy` deletes the empty stack and creates it again. |
| `npm run destroy` ends in `DELETE_FAILED` with *The function could not be updated due to a concurrent update operation* | A brief clash inside AWS while several Lambda permissions are removed at once. Run `npm run destroy` again: it carries on from where it stopped. |
| `… already exists` during a deploy | A resource with a fixed name survived an earlier attempt, for example the log group `/aws/vendedlogs/states/snowtogether-prod-match-timer`, the SSM parameter or the schedule group. Delete the leftover resource and deploy again. AWS Budgets names are account-wide, so the same stage in two regions needs two different stage names. |
| An error that a resource type or service isn't supported in the region | If it mentions RUM, deploy with `-c enableRum=false` (or set `"enableRum": false` in `infra/cdk.context.json`). Otherwise, pick one of the regions in [step 4](#4-choose-a-region). |
| An error that a service isn't available on your account plan | Upgrade to the Paid plan (Billing and Cost Management console → **Upgrade plan**). The remaining credits carry over. |
| The game page shows CORS errors, or the WebSocket closes with 403 | The page's origin isn't allowed. Add it to `extraOrigins` (exact `scheme://host[:port]`, no path or trailing slash) and deploy again. |
| `Rate exceeded`, `TooManyRequestsException` or 429 errors under load | Either the Lambda concurrency quota is too low ([step 11](#11-run-a-live-event)) or the API Gateway throttles were reached (raise them in `infra/lib/backend.ts`). |
| A match never finishes | Open the `snowtogether-<stage>-match-timer` executions in Step Functions, the dead-letter queue (`DeadLetterQueueUrl`) and the `FinalizeFailed` metric. A one-time schedule named `finalize-<matchId>` in the `snowtogether-<stage>` schedule group retries 90 seconds after the match end. |
| The site still shows the old version | Reload the page: `index.html` is never cached. If it persists, check that the deploy finished and that the website upload step didn't fail. |
| No budget emails | The budget only exists when `alertEmail` is set. AWS Budgets updates spend a few times a day, so the first email can lag behind the spend. |
| Your settings vanished after a deploy | You passed them with `-c` once. Put them in `infra/cdk.context.json` ([step 7](#7-choose-your-deploy-settings)). |

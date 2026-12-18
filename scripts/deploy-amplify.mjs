// Publishes the built web client (apps/web/dist) to AWS Amplify Hosting as a manual deployment.
// Use it with stacks deployed with `cdn: false`, for example while a new AWS account is waiting for
// AWS Support to allow CloudFront. No Git connection and no extra npm packages: it writes
// /config.json from the stack outputs, zips the build itself and drives the AWS CLI with the same
// AWS_PROFILE as the CDK deploy.
//
//   npm run deploy:amplify                  # first stack in infra/cdk-outputs.json (written by npm run deploy)
//   npm run deploy:amplify -- --stage dev   # a specific stage's outputs
//
// The Amplify app and branch come from the stack's WebUrl output (https://<branch>.<appId>.amplifyapp.com,
// i.e. the Amplify origin listed in extraOrigins) unless AMPLIFY_APP_ID / AMPLIFY_BRANCH are set.
// Each run also (re)applies the app's security headers and SPA rewrite rule, then waits until the
// deployment is live. Step by step: docs/AWS_DEPLOYMENT.md, step 14.
//
// Amplify's CDN is not purged by manual deployments, so an edge location can keep serving an
// older index.html (it was cached for up to a year before HTML got a short s-maxage) that points
// at an earlier entry script. Every entry file name ever published is therefore recorded in
// scripts/amplify-entries.json and re-published as a copy of the current one: a stale page then
// boots the newest client instead of failing on a 404. Commit that file after deploying.
import { execFileSync } from 'node:child_process';
import { copyFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as zlib from 'node:zlib';

const root = fileURLToPath(new URL('..', import.meta.url));
const dist = join(root, 'apps', 'web', 'dist');
const outputsFile = join(root, 'infra', 'cdk-outputs.json');
const entriesFile = join(root, 'scripts', 'amplify-entries.json');

function fail(message) {
  console.error(`deploy:amplify: ${message}`);
  process.exit(1);
}

/** Runs the AWS CLI and parses its JSON output. AWS CLI errors are shown as they are. */
function aws(args) {
  const out = execFileSync('aws', [...args, '--output', 'json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'inherit'],
    env: { ...process.env, AWS_PAGER: '' },
  });
  return out.trim() ? JSON.parse(out) : {};
}

// ------------------------------------------------------------------ stack outputs -> app, branch, config
if (!existsSync(outputsFile)) fail('infra/cdk-outputs.json not found. Run `npm run deploy` first.');
const outputs = JSON.parse(readFileSync(outputsFile, 'utf8'));
const stageFlag = process.argv.indexOf('--stage');
const stackName = stageFlag > 0 ? `SnowTogether-${process.argv[stageFlag + 1]}` : Object.keys(outputs)[0];
const stack = outputs[stackName];
if (!stack) fail(`infra/cdk-outputs.json has no outputs for ${stackName}.`);
if (!stack.WebConfig) fail(`${stackName} has no WebConfig output. Redeploy it with the current infra code.`);
const config = JSON.parse(stack.WebConfig);
const region = config.region;

const amplifyUrl = /^https:\/\/([^.]+)\.([a-z0-9]+)\.amplifyapp\.com$/.exec(stack.WebUrl ?? '');
const appId = process.env.AMPLIFY_APP_ID || amplifyUrl?.[2];
const branch = process.env.AMPLIFY_BRANCH || amplifyUrl?.[1] || 'main';
if (!appId) {
  fail('cannot tell which Amplify app to use. Set AMPLIFY_APP_ID, or add the Amplify URL to extraOrigins and redeploy.');
}

// ------------------------------------------------------------------ app settings: headers + SPA rewrite
// Same policy as the CloudFront response headers in infra/lib/web.ts: keep the two in sync.
const api = `execute-api.${region}.amazonaws.com`;
const csp = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' data: blob:",
  `connect-src 'self' data: blob: https://*.${api} wss://*.${api} https://dataplane.rum.${region}.amazonaws.com https://cognito-identity.${region}.amazonaws.com https://sts.${region}.amazonaws.com`,
  "worker-src 'self' blob:",
  "manifest-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
const customHeaders = `customHeaders:
  - pattern: '**/*'
    headers:
      - key: Strict-Transport-Security
        value: max-age=31536000; includeSubDomains
      - key: X-Content-Type-Options
        value: nosniff
      - key: X-Frame-Options
        value: DENY
      - key: Referrer-Policy
        value: strict-origin-when-cross-origin
      - key: Content-Security-Policy
        value: "${csp}"
      - key: Cache-Control
        value: public, max-age=0, s-maxage=60
  - pattern: 'assets/**/*'
    headers:
      - key: Cache-Control
        value: public, max-age=31536000, immutable
  - pattern: '*.json'
    headers:
      - key: Cache-Control
        value: no-cache
`;
const spaRewrite = [
  {
    source: '</^[^.]+$|\\.(?!(css|gif|ico|jpg|js|png|txt|svg|woff|woff2|ttf|map|json|webmanifest)$)([^.]+$)/>',
    target: '/index.html',
    status: '200',
  },
];
aws(['amplify', 'update-app', '--region', region, '--app-id', appId, '--custom-headers', customHeaders,
  '--custom-rules', JSON.stringify(spaRewrite)]);

// ------------------------------------------------------------------ build output + runtime config
if (!existsSync(join(dist, 'index.html'))) fail('apps/web/dist is missing. Run `npm run build` first.');
writeFileSync(join(dist, 'config.json'), `${JSON.stringify(config, null, 2)}\n`);

// ------------------------------------------------------------------ keep earlier entry files alive
const html = readFileSync(join(dist, 'index.html'), 'utf8');
const current = {
  js: [...html.matchAll(/\/assets\/(index-[\w-]+\.js)"/g)].map((m) => m[1]),
  css: [...html.matchAll(/\/assets\/(index-[\w-]+\.css)"/g)].map((m) => m[1]),
};
if (current.js.length !== 1 || current.css.length > 1) {
  fail('expected one entry script (and at most one entry stylesheet) in apps/web/dist/index.html.');
}
const published = existsSync(entriesFile) ? JSON.parse(readFileSync(entriesFile, 'utf8')) : {};
let aliases = 0;
for (const kind of ['js', 'css']) {
  const [now] = current[kind];
  if (!now) continue;
  for (const name of published[kind] ?? []) {
    if (!/^index-[\w-]+\.(js|css)$/.test(name) || existsSync(join(dist, 'assets', name))) continue;
    copyFileSync(join(dist, 'assets', now), join(dist, 'assets', name));
    aliases++;
  }
}
if (aliases) console.log(`Re-published ${aliases} earlier entry file(s) as copies of the current ones`);

// ------------------------------------------------------------------ zip apps/web/dist (deflate, no dependencies)
const crcTable = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
const crc32 =
  zlib.crc32 ??
  ((buf) => {
    let crc = 0xffffffff;
    for (const byte of buf) crc = crcTable[(crc ^ byte) & 0xff] ^ (crc >>> 8);
    return (crc ^ 0xffffffff) >>> 0;
  });

function listFiles(dir) {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    return statSync(path).isDirectory() ? listFiles(path) : [path];
  });
}

function zipDirectory(dir) {
  const now = new Date();
  const dosTime = (now.getHours() << 11) | (now.getMinutes() << 5) | (now.getSeconds() >> 1);
  const dosDate = ((now.getFullYear() - 1980) << 9) | ((now.getMonth() + 1) << 5) | now.getDate();
  const locals = [];
  const centrals = [];
  let offset = 0;
  for (const file of listFiles(dir)) {
    const name = Buffer.from(relative(dir, file).split(sep).join('/'), 'utf8');
    const data = readFileSync(file);
    const deflated = zlib.deflateRawSync(data, { level: 9 });
    const stored = deflated.length >= data.length;
    const body = stored ? data : deflated;
    const crc = crc32(data);

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 file names
    local.writeUInt16LE(stored ? 0 : 8, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    locals.push(local, name, body);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(stored ? 0 : 8, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(body.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);
    offset += local.length + name.length + body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(centrals.length / 2, 8);
  end.writeUInt16LE(centrals.length / 2, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return { archive: Buffer.concat([...locals, directory, end]), files: centrals.length / 2 };
}

const { archive, files } = zipDirectory(dist);
console.log(`Packed ${files} files (${(archive.length / 1024 / 1024).toFixed(1)} MB) from apps/web/dist`);

// ------------------------------------------------------------------ upload, start, wait
const deployment = aws(['amplify', 'create-deployment', '--region', region, '--app-id', appId, '--branch-name', branch]);
const upload = await fetch(deployment.zipUploadUrl, {
  method: 'PUT',
  body: archive,
  headers: { 'Content-Type': 'application/zip' },
});
if (!upload.ok) fail(`uploading the zip failed: HTTP ${upload.status} ${await upload.text()}`);
aws(['amplify', 'start-deployment', '--region', region, '--app-id', appId, '--branch-name', branch,
  '--job-id', deployment.jobId]);
console.log(`Amplify job ${deployment.jobId} started for ${appId}/${branch}`);

for (let i = 0; i < 120; i++) {
  await new Promise((resolve) => setTimeout(resolve, 5000));
  const { job } = aws(['amplify', 'get-job', '--region', region, '--app-id', appId, '--branch-name', branch,
    '--job-id', deployment.jobId]);
  const status = job.summary.status;
  if (status === 'SUCCEED') {
    const merged = {};
    for (const kind of ['js', 'css']) merged[kind] = [...new Set([...(published[kind] ?? []), ...current[kind]])].sort();
    if (JSON.stringify(merged) !== JSON.stringify(published)) {
      writeFileSync(entriesFile, `${JSON.stringify(merged, null, 2)}\n`);
      console.log('Recorded the entry file names in scripts/amplify-entries.json: commit it so later deploys keep them.');
    }
    console.log(`Live: https://${branch}.${appId}.amplifyapp.com`);
    process.exit(0);
  }
  if (status === 'FAILED' || status === 'CANCELLED') fail(`Amplify job ${deployment.jobId} ended as ${status}.`);
}
fail(`timed out waiting for Amplify job ${deployment.jobId}.`);

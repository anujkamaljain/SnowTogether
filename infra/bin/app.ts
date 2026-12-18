/**
 * CDK entry point. Usage, from the repository root:
 *
 *   npm run bootstrap                         # once per account/region (no web build needed)
 *   npm run deploy                            # builds apps/web, then deploys SnowTogether-<stage>
 *   npm run deploy -- -c stage=dev            # one-off settings after `--`
 *
 * Settings that every deploy should use belong in infra/cdk.context.json (gitignored).
 * See lib/context.ts for every context key, docs/AWS_DEPLOYMENT.md for the step-by-step guide
 * and docs/AWS.md for the architecture.
 */
import { App } from 'aws-cdk-lib';
import { assertWebBuild, readSettings, repoPaths } from '../lib/context';
import { SnowTogetherStack } from '../lib/stack';

const app = new App();
const settings = readSettings(app);
const paths = repoPaths(app);
assertWebBuild(settings, paths);

new SnowTogetherStack(app, `SnowTogether-${settings.stage}`, {
  env: { account: process.env.CDK_DEFAULT_ACCOUNT, region: process.env.CDK_DEFAULT_REGION },
  description: `SnowTogether (${settings.stage}): real-time multiplayer winter festival on AWS serverless`,
  tags: { Project: 'SnowTogether', Stage: settings.stage },
  settings,
  paths,
});

import { Annotations, CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { Backend } from './backend';
import { LOCAL_ORIGINS, type AppSettings, type RepoPaths } from './context';
import { Data } from './data';
import { Monitoring } from './monitoring';
import { RumMonitor } from './rum';
import { WebHosting, type WebRuntimeConfig } from './web';

export interface SnowTogetherStackProps extends StackProps {
  settings: AppSettings;
  paths: RepoPaths;
}

/** SnowTogether-<stage>: the whole game (web hosting, APIs, functions, data, timers, monitoring). */
export class SnowTogetherStack extends Stack {
  constructor(scope: Construct, id: string, props: SnowTogetherStackProps) {
    super(scope, id, props);
    const { settings, paths } = props;
    const { stage } = settings;

    const data = new Data(this, 'Data', { stage, retainData: settings.retainData });
    // With cdn=false the site is hosted elsewhere (e.g. Amplify) and its origin is listed in extraOrigins.
    const web = settings.cdn ? new WebHosting(this, 'Web', { stage }) : undefined;
    const siteUrl = web?.url ?? settings.extraOrigins.find((origin) => origin.startsWith('https://'));

    const rumDomains = [
      ...new Set([...(web ? [web.domainName] : []), ...settings.extraOrigins.map((origin) => new URL(origin).hostname)]),
    ];
    if (settings.enableRum && rumDomains.length === 0) {
      Annotations.of(this).addWarningV2(
        'snowtogether:rum-without-domain',
        'CloudWatch RUM is skipped: with cdn=false, list the site origin in extraOrigins so the app monitor knows its domain.',
      );
    }
    const rum =
      settings.enableRum && rumDomains.length > 0 ? new RumMonitor(this, 'Rum', { stage, domains: rumDomains }) : undefined;

    const backend = new Backend(this, 'Backend', {
      stage,
      data,
      paths,
      allowedOrigins: [...new Set([...(web ? [web.url] : []), ...LOCAL_ORIGINS, ...settings.extraOrigins])],
      reservedConcurrency: settings.reservedConcurrency,
    });

    /** What the browser reads from /config.json. */
    const webConfig: WebRuntimeConfig = {
      httpUrl: backend.httpApi.apiEndpoint,
      wsUrl: backend.wsStage.url,
      stage,
      region: this.region,
      ...(rum ? { rum: rum.clientConfig } : {}),
    };
    if (web && !settings.skipWeb) web.deploySite(paths.webDist, webConfig);

    const monitoring = new Monitoring(this, 'Monitoring', {
      stage,
      data,
      backend,
      alertEmail: settings.alertEmail,
      budgetUsd: settings.budgetUsd,
    });

    const output = (id: string, value: string, description: string) => new CfnOutput(this, id, { value, description });
    if (siteUrl) output('WebUrl', siteUrl, web ? 'Game URL (CloudFront)' : 'Game URL (hosted outside this stack)');
    output('HttpApiUrl', backend.httpApi.apiEndpoint, 'HTTP API base URL');
    output('WebSocketUrl', backend.wsStage.url, 'WebSocket URL');
    output('DashboardUrl', monitoring.dashboardUrl(), 'CloudWatch dashboard');
    output('StateMachineArn', backend.stateMachine.stateMachineArn, 'Match timer state machine');
    output('WorldTableName', data.world.tableName, 'DynamoDB World table');
    output('PresenceTableName', data.presence.tableName, 'DynamoDB Presence table');
    output('MatchesTableName', data.matches.tableName, 'DynamoDB Matches table');
    if (web) {
      output('SiteBucketName', web.bucket.bucketName, 'S3 bucket with the web build');
      output('DistributionId', web.distribution.distributionId, 'CloudFront distribution id');
    }
    // The same JSON CloudFront serves as /config.json, for publishing the site anywhere else (e.g. Amplify).
    output('WebConfig', this.toJsonString(webConfig), 'Contents of /config.json for a site hosted outside CloudFront');
    output('DeadLetterQueueUrl', backend.dlq.queueUrl, 'SQS DLQ for failed scheduled/async invocations');
    output('AlarmTopicArn', monitoring.topic.topicArn, 'SNS topic for alarms');
    if (rum) output('RumAppMonitorId', rum.appMonitor.attrId, 'CloudWatch RUM app monitor id');
  }
}

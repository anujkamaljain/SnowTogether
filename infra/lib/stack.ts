import { CfnOutput, Stack, type StackProps } from 'aws-cdk-lib';
import type { Construct } from 'constructs';
import { Backend } from './backend';
import { LOCAL_ORIGINS, type AppSettings, type RepoPaths } from './context';
import { Data } from './data';
import { Monitoring } from './monitoring';
import { RumMonitor } from './rum';
import { WebHosting } from './web';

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
    const web = new WebHosting(this, 'Web', { stage });
    const rum = settings.enableRum ? new RumMonitor(this, 'Rum', { stage, domain: web.domainName }) : undefined;

    const backend = new Backend(this, 'Backend', {
      stage,
      data,
      paths,
      allowedOrigins: [...new Set([web.url, ...LOCAL_ORIGINS, ...settings.extraOrigins])],
      reservedConcurrency: settings.reservedConcurrency,
    });

    if (!settings.skipWeb) {
      web.deploySite(paths.webDist, {
        httpUrl: backend.httpApi.apiEndpoint,
        wsUrl: backend.wsStage.url,
        stage,
        region: this.region,
        ...(rum ? { rum: rum.clientConfig } : {}),
      });
    }

    const monitoring = new Monitoring(this, 'Monitoring', {
      stage,
      data,
      backend,
      alertEmail: settings.alertEmail,
      budgetUsd: settings.budgetUsd,
    });

    const output = (id: string, value: string, description: string) => new CfnOutput(this, id, { value, description });
    output('WebUrl', web.url, 'Game URL (CloudFront)');
    output('HttpApiUrl', backend.httpApi.apiEndpoint, 'HTTP API base URL');
    output('WebSocketUrl', backend.wsStage.url, 'WebSocket URL');
    output('DashboardUrl', monitoring.dashboardUrl(), 'CloudWatch dashboard');
    output('StateMachineArn', backend.stateMachine.stateMachineArn, 'Match timer state machine');
    output('WorldTableName', data.world.tableName, 'DynamoDB World table');
    output('PresenceTableName', data.presence.tableName, 'DynamoDB Presence table');
    output('MatchesTableName', data.matches.tableName, 'DynamoDB Matches table');
    output('SiteBucketName', web.bucket.bucketName, 'S3 bucket with the web build');
    output('DistributionId', web.distribution.distributionId, 'CloudFront distribution id');
    output('DeadLetterQueueUrl', backend.dlq.queueUrl, 'SQS DLQ for failed scheduled/async invocations');
    output('AlarmTopicArn', monitoring.topic.topicArn, 'SNS topic for alarms');
    if (rum) output('RumAppMonitorId', rum.appMonitor.attrId, 'CloudWatch RUM app monitor id');
  }
}

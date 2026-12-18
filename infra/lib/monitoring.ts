/**
 * Observability and cost guard-rails: SNS alarm topic (+ optional email), CloudWatch alarms,
 * one dashboard (platform + custom game metrics) and an AWS Budgets monthly cost budget.
 */
import { Duration, Stack } from 'aws-cdk-lib';
import * as budgets from 'aws-cdk-lib/aws-budgets';
import * as cw from 'aws-cdk-lib/aws-cloudwatch';
import * as cwActions from 'aws-cdk-lib/aws-cloudwatch-actions';
import * as sns from 'aws-cdk-lib/aws-sns';
import * as subs from 'aws-cdk-lib/aws-sns-subscriptions';
import { Construct } from 'constructs';
import { METRICS } from '@snowtogether/api/aws/schema';
import { WS_STAGE_NAME, type Backend, type FunctionName } from './backend';
import type { Data } from './data';

export interface MonitoringProps {
  stage: string;
  data: Data;
  backend: Backend;
  alertEmail?: string;
  budgetUsd: number;
}

const FIVE_MINUTES = Duration.minutes(5);

/** Custom metrics emitted by services/game through the Powertools EMF adapter. */
const GAME_METRICS = {
  movement: ['MoveAccepted', 'MoveRejected'],
  gifts: ['GiftClaimed', 'GiftConflict'],
  finalize: ['FinalizeOk', 'FinalizeFailed', 'StaleConnection'],
} as const;

export class Monitoring extends Construct {
  readonly topic: sns.Topic;
  readonly dashboard: cw.Dashboard;
  readonly dashboardName: string;

  constructor(scope: Construct, id: string, props: MonitoringProps) {
    super(scope, id);
    const { stage, data, backend } = props;
    const fns = backend.functions;

    this.topic = new sns.Topic(this, 'AlarmTopic', {
      displayName: `SnowTogether ${stage} alarms`,
      enforceSSL: true,
    });
    if (props.alertEmail) this.topic.addSubscription(new subs.EmailSubscription(props.alertEmail));
    const notify = new cwActions.SnsAction(this.topic);

    // ---------------------------------------------------------------- metrics
    const gameMetric = (metricName: string) =>
      new cw.Metric({
        namespace: METRICS.namespace,
        metricName,
        dimensionsMap: { service: METRICS.service, stage },
        statistic: cw.Stats.SUM,
        period: FIVE_MINUTES,
        label: metricName,
      });
    const wsMetric = (metricName: string) =>
      new cw.Metric({
        namespace: 'AWS/ApiGateway',
        metricName,
        dimensionsMap: { ApiId: backend.wsApi.apiId, Stage: WS_STAGE_NAME },
        statistic: cw.Stats.SUM,
        period: FIVE_MINUTES,
        label: `ws ${metricName}`,
      });
    const perFunction = (fn: (f: FunctionName) => cw.IMetric) => (Object.keys(fns) as FunctionName[]).map(fn);

    // ---------------------------------------------------------------- alarms
    const alarm = (name: string, metric: cw.IMetric, threshold: number, description: string) => {
      const a = new cw.Alarm(this, name, {
        alarmName: `SnowTogether-${stage}-${name}`,
        alarmDescription: description,
        metric,
        threshold,
        evaluationPeriods: 1,
        comparisonOperator: cw.ComparisonOperator.GREATER_THAN_OR_EQUAL_TO_THRESHOLD,
        treatMissingData: cw.TreatMissingData.NOT_BREACHING,
      });
      a.addAlarmAction(notify);
      return a;
    };

    const alarms: cw.Alarm[] = [];
    for (const [name, fn] of Object.entries(fns)) {
      alarms.push(
        alarm(
          `${name}-function-errors`,
          fn.metricErrors({ period: FIVE_MINUTES, statistic: cw.Stats.SUM }),
          1,
          `The ${name} Lambda function failed (unhandled error or timeout) in the last 5 minutes.`,
        ),
      );
    }
    alarms.push(
      alarm(
        'dlq-not-empty',
        backend.dlq.metricApproximateNumberOfMessagesVisible({ period: FIVE_MINUTES, statistic: cw.Stats.MAXIMUM }),
        1,
        'A scheduled finalize/festival invocation or an async Lambda invocation was dead-lettered. Inspect the SQS DLQ.',
      ),
      alarm('finalize-failed', gameMetric('FinalizeFailed'), 1, 'A match could not be finalized (custom metric FinalizeFailed).'),
      alarm(
        'http-api-5xx',
        backend.httpApi.metricServerError({ period: FIVE_MINUTES, statistic: cw.Stats.SUM }),
        5,
        'The HTTP API returned 5 or more 5xx responses in 5 minutes.',
      ),
      alarm(
        'ws-integration-errors',
        wsMetric('IntegrationError'),
        5,
        'The WebSocket API saw 5 or more integration (Lambda) errors in 5 minutes.',
      ),
    );

    // ---------------------------------------------------------------- dashboard
    this.dashboardName = `SnowTogether-${stage}`;
    const graph = (title: string, left: cw.IMetric[], extra: Partial<cw.GraphWidgetProps> = {}) =>
      new cw.GraphWidget({ title, left, width: 8, height: 6, ...extra });
    const fnLabel = (name: string) => ({ label: name, period: FIVE_MINUTES });

    this.dashboard = new cw.Dashboard(this, 'Dashboard', {
      dashboardName: this.dashboardName,
      defaultInterval: Duration.hours(3),
    });
    this.dashboard.addWidgets(
      new cw.TextWidget({
        markdown: `# SnowTogether (${stage})\nReal-time traffic, Lambda health, DynamoDB load, match timers and game metrics.`,
        width: 24,
        height: 2,
      }),
    );
    this.dashboard.addWidgets(new cw.AlarmStatusWidget({ title: 'Alarms', alarms, width: 24, height: 3 }));
    this.dashboard.addWidgets(
      graph('WebSocket messages / connections', [wsMetric('MessageCount'), wsMetric('ConnectCount')], {
        right: [wsMetric('IntegrationError')],
      }),
      graph(
        'HTTP API requests',
        [backend.httpApi.metricCount({ period: FIVE_MINUTES, statistic: cw.Stats.SUM, label: 'requests' })],
        {
          right: [
            backend.httpApi.metricClientError({ period: FIVE_MINUTES, statistic: cw.Stats.SUM, label: '4xx' }),
            backend.httpApi.metricServerError({ period: FIVE_MINUTES, statistic: cw.Stats.SUM, label: '5xx' }),
          ],
        },
      ),
      graph('Match timer executions (Step Functions)', [
        backend.stateMachine.metricStarted({ period: FIVE_MINUTES, label: 'started' }),
        backend.stateMachine.metricSucceeded({ period: FIVE_MINUTES, label: 'succeeded' }),
        backend.stateMachine.metricFailed({ period: FIVE_MINUTES, label: 'failed' }),
        backend.stateMachine.metricTimedOut({ period: FIVE_MINUTES, label: 'timed out' }),
      ]),
    );
    this.dashboard.addWidgets(
      graph('Lambda invocations', perFunction((n) => fns[n].metricInvocations({ ...fnLabel(n), statistic: cw.Stats.SUM }))),
      graph('Lambda errors', perFunction((n) => fns[n].metricErrors({ ...fnLabel(n), statistic: cw.Stats.SUM }))),
      graph('Lambda duration p95 (ms)', perFunction((n) => fns[n].metricDuration({ ...fnLabel(n), statistic: cw.Stats.p(95) }))),
    );
    const tableMetrics = (fn: (t: (typeof data.tables)[number], label: string) => cw.IMetric) =>
      data.tables.map((t, i) => fn(t, ['world', 'presence', 'matches'][i]));
    this.dashboard.addWidgets(
      graph(
        'DynamoDB consumed RCU',
        tableMetrics((t, label) => t.metricConsumedReadCapacityUnits({ period: FIVE_MINUTES, statistic: cw.Stats.SUM, label })),
      ),
      graph(
        'DynamoDB consumed WCU',
        tableMetrics((t, label) => t.metricConsumedWriteCapacityUnits({ period: FIVE_MINUTES, statistic: cw.Stats.SUM, label })),
      ),
      graph('DynamoDB throttled requests', [
        ...tableMetrics((t, label) => t.metric('ReadThrottleEvents', { period: FIVE_MINUTES, statistic: cw.Stats.SUM, label: `${label} read` })),
        ...tableMetrics((t, label) => t.metric('WriteThrottleEvents', { period: FIVE_MINUTES, statistic: cw.Stats.SUM, label: `${label} write` })),
      ]),
    );
    this.dashboard.addWidgets(
      graph('Movement (validated moves)', GAME_METRICS.movement.map(gameMetric)),
      graph('Gift claims', GAME_METRICS.gifts.map(gameMetric)),
      graph('Finalize / stale connections', GAME_METRICS.finalize.map(gameMetric), {
        right: [
          backend.dlq.metricApproximateNumberOfMessagesVisible({ period: FIVE_MINUTES, statistic: cw.Stats.MAXIMUM, label: 'DLQ depth' }),
        ],
      }),
    );

    // ---------------------------------------------------------------- AWS Budgets
    if (props.alertEmail) {
      const subscribers = [{ subscriptionType: 'EMAIL', address: props.alertEmail }];
      const notification = (notificationType: 'ACTUAL' | 'FORECASTED', threshold: number) => ({
        notification: { notificationType, comparisonOperator: 'GREATER_THAN', threshold, thresholdType: 'PERCENTAGE' },
        subscribers,
      });
      new budgets.CfnBudget(this, 'MonthlyBudget', {
        budget: {
          budgetName: `SnowTogether-${stage}-monthly`,
          budgetType: 'COST',
          timeUnit: 'MONTHLY',
          budgetLimit: { amount: props.budgetUsd, unit: 'USD' },
          // Track gross spend: with credits included the budget would stay at $0 until the credit is gone.
          costTypes: { includeCredit: false, includeRefund: false },
        },
        notificationsWithSubscribers: [
          notification('ACTUAL', 50),
          notification('ACTUAL', 80),
          notification('ACTUAL', 100),
          notification('FORECASTED', 100),
        ],
      });
    }
  }

  dashboardUrl(): string {
    const region = Stack.of(this).region;
    return `https://${region}.console.aws.amazon.com/cloudwatch/home?region=${region}#dashboards/dashboard/${this.dashboardName}`;
  }
}

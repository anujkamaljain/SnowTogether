/**
 * Compute and orchestration:
 *   4 Node.js Lambdas (ARM64, X-Ray, bundled locally with esbuild: no Docker)
 *   API Gateway WebSocket API (game channel) + HTTP API (REST-ish lobby/profile/leaderboard)
 *   Step Functions Standard "match timer" (start at startsAt, finalize at endsAt, with retries)
 *   EventBridge Scheduler (one-time recovery finalize per match, created at runtime by the http
 *   function, plus a recurring festival-round closer)
 *   SQS dead-letter queue for scheduler targets and async Lambda failures
 */
import { join } from 'node:path';
import { Duration, RemovalPolicy, Stack } from 'aws-cdk-lib';
import * as apigw from 'aws-cdk-lib/aws-apigatewayv2';
import { HttpLambdaIntegration, WebSocketLambdaIntegration } from 'aws-cdk-lib/aws-apigatewayv2-integrations';
import * as iam from 'aws-cdk-lib/aws-iam';
import * as lambda from 'aws-cdk-lib/aws-lambda';
import { SqsDestination } from 'aws-cdk-lib/aws-lambda-destinations';
import { NodejsFunction, OutputFormat } from 'aws-cdk-lib/aws-lambda-nodejs';
import * as logs from 'aws-cdk-lib/aws-logs';
import * as scheduler from 'aws-cdk-lib/aws-scheduler';
import * as schedulerTargets from 'aws-cdk-lib/aws-scheduler-targets';
import * as sqs from 'aws-cdk-lib/aws-sqs';
import * as sfn from 'aws-cdk-lib/aws-stepfunctions';
import * as tasks from 'aws-cdk-lib/aws-stepfunctions-tasks';
import { Construct } from 'constructs';
import { CLIENT_ACTIONS } from '@snowtogether/shared';
import { HTTP_ROUTE_KEYS } from '@snowtogether/api';
import { ENV, METRICS } from '@snowtogether/api/aws/schema';
import type { RepoPaths } from './context';
import type { Data } from './data';

export type FunctionName = 'ws' | 'http' | 'timer' | 'festival';

const FUNCTIONS: Record<FunctionName, { memorySize: number; timeoutS: number; description: string }> = {
  ws: { memorySize: 1024, timeoutS: 10, description: 'WebSocket connect/disconnect and real-time game actions' },
  http: { memorySize: 512, timeoutS: 10, description: 'HTTP API: sessions, profile, villages, matches, gifts, leaderboard' },
  timer: { memorySize: 512, timeoutS: 30, description: 'Match timer: start and finalize (Step Functions / Scheduler)' },
  festival: { memorySize: 512, timeoutS: 60, description: 'Closes finished festival rounds (every 5 minutes)' },
};

/** The WebSocket stage name is part of the public wss:// URL. */
export const WS_STAGE_NAME = 'prod';

export interface BackendProps {
  stage: string;
  data: Data;
  paths: RepoPaths;
  /** Exact browser origins for CORS and the WebSocket Origin check. */
  allowedOrigins: string[];
  /** Optional reserved concurrency for ws + http (unset by default). */
  reservedConcurrency?: number;
}

export class Backend extends Construct {
  readonly functions: Record<FunctionName, NodejsFunction>;
  readonly dlq: sqs.Queue;
  readonly wsApi: apigw.WebSocketApi;
  readonly wsStage: apigw.WebSocketStage;
  readonly httpApi: apigw.HttpApi;
  readonly stateMachine: sfn.StateMachine;
  readonly scheduleGroup: scheduler.ScheduleGroup;
  readonly schedulerRole: iam.Role;

  constructor(scope: Construct, id: string, props: BackendProps) {
    super(scope, id);
    const stack = Stack.of(this);
    const { stage, data } = props;

    this.dlq = new sqs.Queue(this, 'DeadLetterQueue', {
      retentionPeriod: Duration.days(14),
      encryption: sqs.QueueEncryption.SQS_MANAGED,
      enforceSSL: true,
    });

    // ---------------------------------------------------------------- WebSocket API (shell first:
    // the functions need its management endpoint, the routes need the functions)
    this.wsApi = new apigw.WebSocketApi(this, 'WsApi', {
      apiName: `snowtogether-${stage}-ws`,
      description: `SnowTogether ${stage}: real-time game channel`,
      routeSelectionExpression: '$request.body.action',
    });
    this.wsStage = new apigw.WebSocketStage(this, 'WsStage', {
      webSocketApi: this.wsApi,
      stageName: WS_STAGE_NAME,
      autoDeploy: true,
      throttle: { rateLimit: 200, burstLimit: 400 },
    });

    // ---------------------------------------------------------------- Lambda functions
    const environment: Record<string, string> = {
      [ENV.STAGE]: stage,
      [ENV.WORLD_TABLE]: data.world.tableName,
      [ENV.PRESENCE_TABLE]: data.presence.tableName,
      [ENV.MATCHES_TABLE]: data.matches.tableName,
      [ENV.WS_MANAGEMENT_ENDPOINT]: this.wsStage.callbackUrl,
      [ENV.GAME_CONFIG_PARAM]: data.gameConfig.parameterName,
      POWERTOOLS_SERVICE_NAME: METRICS.service,
      POWERTOOLS_METRICS_NAMESPACE: METRICS.namespace,
      POWERTOOLS_LOG_LEVEL: 'INFO',
    };
    const apiEnvironment: Record<string, string> = {
      [ENV.SESSION_SECRET_ARN]: data.sessionSecret.secretArn,
      [ENV.ALLOWED_ORIGINS]: props.allowedOrigins.join(','),
    };

    const make = (name: FunctionName, extraEnv: Record<string, string>, extra: Partial<lambda.FunctionOptions> = {}) => {
      const spec = FUNCTIONS[name];
      const Name = name[0].toUpperCase() + name.slice(1);
      const logGroup = new logs.LogGroup(this, `${Name}Logs`, {
        retention: logs.RetentionDays.ONE_WEEK,
        removalPolicy: RemovalPolicy.DESTROY,
      });
      return new NodejsFunction(this, `${Name}Fn`, {
        entry: join(props.paths.lambdaDir, `${name}.ts`),
        handler: 'handler',
        projectRoot: props.paths.root,
        depsLockFilePath: join(props.paths.root, 'package-lock.json'),
        runtime: lambda.Runtime.NODEJS_24_X,
        architecture: lambda.Architecture.ARM_64,
        memorySize: spec.memorySize,
        timeout: Duration.seconds(spec.timeoutS),
        description: `SnowTogether ${stage}: ${spec.description}`,
        tracing: lambda.Tracing.ACTIVE,
        logGroup,
        environment: { ...environment, ...extraEnv },
        bundling: {
          // Bundled by the workspace's esbuild (root devDependency), so no Docker is needed.
          forceDockerBundling: false,
          format: OutputFormat.CJS,
          mainFields: ['module', 'main'],
          minify: true,
          keepNames: true,
          sourceMap: false,
          // AWS SDK v3 ships with the nodejs24.x runtime.
          externalModules: ['@aws-sdk/*'],
        },
        ...extra,
      });
    };

    const reserved = props.reservedConcurrency ? { reservedConcurrentExecutions: props.reservedConcurrency } : {};
    const asyncFailures = {
      onFailure: new SqsDestination(this.dlq),
      retryAttempts: 2,
      maxEventAge: Duration.hours(1),
    };
    const ws = make('ws', apiEnvironment, reserved);
    const http = make('http', apiEnvironment, reserved);
    const timer = make('timer', {}, asyncFailures);
    const festival = make('festival', {}, asyncFailures);
    this.functions = { ws, http, timer, festival };

    for (const fn of Object.values(this.functions)) {
      for (const table of data.tables) table.grantReadWriteData(fn);
      data.gameConfig.grantRead(fn);
      this.wsApi.grantManageConnections(fn);
    }
    data.sessionSecret.grantRead(ws);
    data.sessionSecret.grantRead(http);

    // ---------------------------------------------------------------- WebSocket routes
    const wsIntegration = new WebSocketLambdaIntegration('WsIntegration', ws);
    let moveRoute: apigw.WebSocketRoute | undefined;
    for (const routeKey of ['$connect', '$disconnect', '$default', ...CLIENT_ACTIONS]) {
      const route = this.wsApi.addRoute(routeKey, { integration: wsIntegration });
      if (routeKey === 'move') moveRoute = route;
    }
    if (!moveRoute) throw new Error('CLIENT_ACTIONS no longer contains "move": update the WebSocket route throttling.');
    // Movement is the hot path: a higher per-route limit than the stage default (L2 has no per-route settings).
    const cfnWsStage = this.wsStage.node.defaultChild as apigw.CfnStage;
    cfnWsStage.routeSettings = { move: { ThrottlingRateLimit: 1000, ThrottlingBurstLimit: 2000 } };
    cfnWsStage.node.addDependency(moveRoute);

    // ---------------------------------------------------------------- HTTP API
    this.httpApi = new apigw.HttpApi(this, 'HttpApi', {
      apiName: `snowtogether-${stage}-http`,
      description: `SnowTogether ${stage}: HTTP API`,
      createDefaultStage: false,
      corsPreflight: {
        allowOrigins: props.allowedOrigins,
        allowHeaders: ['content-type', 'authorization'],
        allowMethods: [
          apigw.CorsHttpMethod.GET,
          apigw.CorsHttpMethod.POST,
          apigw.CorsHttpMethod.PATCH,
          apigw.CorsHttpMethod.OPTIONS,
        ],
        maxAge: Duration.hours(1),
      },
    });
    new apigw.HttpStage(this, 'HttpStage', {
      httpApi: this.httpApi,
      stageName: '$default',
      autoDeploy: true,
      throttle: { rateLimit: 50, burstLimit: 100 },
    });
    // One API-wide invoke permission instead of one per route.
    const httpIntegration = new HttpLambdaIntegration('HttpIntegration', http, { scopePermissionToRoute: false });
    const methods = new Set<string>(Object.values(apigw.HttpMethod));
    for (const key of HTTP_ROUTE_KEYS) {
      const [method, path, ...rest] = key.split(' ');
      if (!methods.has(method) || !path?.startsWith('/') || rest.length > 0) {
        throw new Error(`Unexpected HTTP route key "${key}" in HTTP_ROUTE_KEYS`);
      }
      this.httpApi.addRoutes({ path, methods: [method as apigw.HttpMethod], integration: httpIntegration });
    }

    // ---------------------------------------------------------------- Step Functions: match timer
    // Input (from services/api/src/aws/timers.ts): { matchId, startsAtIso, endsAtIso }
    const invokeTimer = (stateId: string, kind: 'start' | 'finalize') =>
      new tasks.LambdaInvoke(this, stateId, {
        lambdaFunction: timer,
        payload: sfn.TaskInput.fromObject({ kind, matchId: sfn.JsonPath.stringAt('$.matchId') }),
        resultPath: sfn.JsonPath.DISCARD,
        retryOnServiceExceptions: false,
      });
    const waitForStart = new sfn.Wait(this, 'WaitUntilStartsAt', { time: sfn.WaitTime.timestampPath('$.startsAtIso') });
    const startMatch = invokeTimer('StartMatch', 'start');
    const waitForEnd = new sfn.Wait(this, 'WaitUntilEndsAt', { time: sfn.WaitTime.timestampPath('$.endsAtIso') });
    const finalizeMatch = invokeTimer('FinalizeMatch', 'finalize');
    startMatch.addRetry({ errors: ['States.ALL'], interval: Duration.seconds(1), backoffRate: 2, maxAttempts: 2 });
    // A failed start must not cancel the finalize: play is time-based (claims are accepted once
    // startsAt has passed, even while the record still says COUNTDOWN).
    startMatch.addCatch(waitForEnd, { errors: ['States.ALL'], resultPath: '$.startError' });
    finalizeMatch.addRetry({ errors: ['States.ALL'], interval: Duration.seconds(1), backoffRate: 2, maxAttempts: 5 });

    const stateMachineLogs = new logs.LogGroup(this, 'MatchTimerLogs', {
      logGroupName: `/aws/vendedlogs/states/snowtogether-${stage}-match-timer`,
      retention: logs.RetentionDays.ONE_WEEK,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.stateMachine = new sfn.StateMachine(this, 'MatchTimer', {
      stateMachineName: `snowtogether-${stage}-match-timer`,
      stateMachineType: sfn.StateMachineType.STANDARD,
      comment: 'Starts a match at startsAt and finalizes it at endsAt (execution name = matchId)',
      definitionBody: sfn.DefinitionBody.fromChainable(
        waitForStart.next(startMatch).next(waitForEnd).next(finalizeMatch).next(new sfn.Succeed(this, 'Done')),
      ),
      timeout: Duration.hours(6),
      tracingEnabled: true,
      logs: { destination: stateMachineLogs, level: sfn.LogLevel.ERROR, includeExecutionData: false },
    });

    // ---------------------------------------------------------------- EventBridge Scheduler
    const groupName = `snowtogether-${stage}`;
    this.scheduleGroup = new scheduler.ScheduleGroup(this, 'Schedules', {
      scheduleGroupName: groupName,
      removalPolicy: RemovalPolicy.DESTROY,
    });
    this.schedulerRole = new iam.Role(this, 'SchedulerRole', {
      description: `SnowTogether ${stage}: EventBridge Scheduler invokes the timer/festival functions`,
      assumedBy: new iam.ServicePrincipal('scheduler.amazonaws.com', {
        conditions: {
          StringEquals: { 'aws:SourceAccount': stack.account },
          ArnEquals: { 'aws:SourceArn': this.scheduleGroup.scheduleGroupArn },
        },
      }),
    });
    timer.grantInvoke(this.schedulerRole);
    this.dlq.grantSendMessages(this.schedulerRole);

    new scheduler.Schedule(this, 'FestivalTick', {
      description: 'Close finished festival rounds',
      scheduleGroup: this.scheduleGroup,
      schedule: scheduler.ScheduleExpression.rate(Duration.minutes(5)),
      timeWindow: scheduler.TimeWindow.off(),
      target: new schedulerTargets.LambdaInvoke(festival, {
        role: this.schedulerRole,
        deadLetterQueue: this.dlq,
        retryAttempts: 2,
        maxEventAge: Duration.minutes(10),
        input: scheduler.ScheduleTargetInput.fromObject({ source: 'scheduler' }),
      }),
    });

    // The http function starts matches: Step Functions execution + one-time recovery schedule.
    http.addEnvironment(ENV.STATE_MACHINE_ARN, this.stateMachine.stateMachineArn);
    http.addEnvironment(ENV.SCHEDULE_GROUP, groupName);
    http.addEnvironment(ENV.TIMER_FUNCTION_ARN, timer.functionArn);
    http.addEnvironment(ENV.SCHEDULER_ROLE_ARN, this.schedulerRole.roleArn);
    http.addEnvironment(ENV.DLQ_ARN, this.dlq.queueArn);
    http.node.addDependency(this.scheduleGroup);
    this.stateMachine.grantStartExecution(http);
    http.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['scheduler:CreateSchedule'],
        resources: [stack.formatArn({ service: 'scheduler', resource: 'schedule', resourceName: `${groupName}/*` })],
      }),
    );
    http.addToRolePolicy(
      new iam.PolicyStatement({
        actions: ['iam:PassRole'],
        resources: [this.schedulerRole.roleArn],
        conditions: { StringEquals: { 'iam:PassedToService': 'scheduler.amazonaws.com' } },
      }),
    );
  }
}

import { beforeEach, describe, expect, it } from 'vitest';
import { mockClient } from 'aws-sdk-client-mock';
import {
  ApiGatewayManagementApiClient,
  DeleteConnectionCommand,
  ForbiddenException,
  GoneException,
  PostToConnectionCommand,
} from '@aws-sdk/client-apigatewaymanagementapi';
import { ExecutionAlreadyExists, SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { ConflictException, CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import { GetParameterCommand, SSMClient } from '@aws-sdk/client-ssm';
import { GetSecretValueCommand, SecretsManagerClient } from '@aws-sdk/client-secrets-manager';
import { DEFAULT_GAME_CONFIG, makeEvent } from '@snowtogether/shared';
import { ApiGatewayGateway } from '../src/aws/gateway';
import { AwsMatchTimers, atExpression, isoSeconds } from '../src/aws/timers';
import { loadGameConfig, loadSessionSecret, parseAllowedOrigins, resetConfigCaches } from '../src/aws/config';

const apigw = mockClient(ApiGatewayManagementApiClient);
const sfn = mockClient(SFNClient);
const scheduler = mockClient(SchedulerClient);
const ssm = mockClient(SSMClient);
const secrets = mockClient(SecretsManagerClient);

beforeEach(() => {
  apigw.reset();
  sfn.reset();
  scheduler.reset();
  ssm.reset();
  secrets.reset();
  resetConfigCaches();
});

describe('ApiGatewayGateway', () => {
  const gw = new ApiGatewayGateway(new ApiGatewayManagementApiClient({ region: 'us-east-1', endpoint: 'https://example.com/prod' }));
  const ev = makeEvent('PONG', { t: 1 }, 2);

  it('posts the JSON event and returns true', async () => {
    apigw.on(PostToConnectionCommand).resolves({});
    await expect(gw.send('c1', ev)).resolves.toBe(true);
    const input = apigw.commandCalls(PostToConnectionCommand)[0]!.args[0].input;
    expect(input.ConnectionId).toBe('c1');
    expect(JSON.parse(String(input.Data))).toEqual(ev);
  });

  it('GoneException (410) → false', async () => {
    apigw.on(PostToConnectionCommand).rejects(new GoneException({ message: 'gone', $metadata: { httpStatusCode: 410 } }));
    await expect(gw.send('c1', ev)).resolves.toBe(false);
  });

  it('any 410 response → false', async () => {
    const err = Object.assign(new Error('Gone'), { name: 'UnknownError', $metadata: { httpStatusCode: 410 } });
    apigw.on(PostToConnectionCommand).rejects(err);
    await expect(gw.send('c1', ev)).resolves.toBe(false);
  });

  it('other errors are rethrown', async () => {
    apigw.on(PostToConnectionCommand).rejects(new ForbiddenException({ message: 'no', $metadata: { httpStatusCode: 403 } }));
    await expect(gw.send('c1', ev)).rejects.toThrow('no');
  });

  it('close() deletes the connection and ignores an already-gone one', async () => {
    apigw.on(DeleteConnectionCommand).rejects(new GoneException({ message: 'gone', $metadata: { httpStatusCode: 410 } }));
    await expect(gw.close('c1')).resolves.toBeUndefined();
    expect(apigw.commandCalls(DeleteConnectionCommand)[0]!.args[0].input).toEqual({ ConnectionId: 'c1' });
  });
});

describe('AwsMatchTimers', () => {
  const cfg = {
    stateMachineArn: 'arn:aws:states:us-east-1:111111111111:stateMachine:timer',
    scheduleGroup: 'snowtogether-prod',
    timerFunctionArn: 'arn:aws:lambda:us-east-1:111111111111:function:timer',
    schedulerRoleArn: 'arn:aws:iam::111111111111:role/scheduler',
    dlqArn: 'arn:aws:sqs:us-east-1:111111111111:dlq',
  };
  const timers = () =>
    new AwsMatchTimers(new SFNClient({ region: 'us-east-1' }), new SchedulerClient({ region: 'us-east-1' }), cfg);
  const startsAt = Date.UTC(2026, 11, 18, 10, 0, 4, 250);
  const endsAt = startsAt + 60_000;
  const match = { matchId: 'm_match00001', startsAt, endsAt };

  it('starts the execution named after the match and a one-time recovery schedule at endsAt + 90 s', async () => {
    sfn.on(StartExecutionCommand).resolves({ executionArn: 'x', startDate: new Date() });
    scheduler.on(CreateScheduleCommand).resolves({ ScheduleArn: 'y' });
    await timers().schedule(match);

    const exec = sfn.commandCalls(StartExecutionCommand)[0]!.args[0].input;
    expect(exec.stateMachineArn).toBe(cfg.stateMachineArn);
    expect(exec.name).toBe('m_match00001');
    expect(JSON.parse(exec.input!)).toEqual({
      matchId: 'm_match00001',
      startsAtIso: '2026-12-18T10:00:05.000Z',
      endsAtIso: '2026-12-18T10:01:05.000Z',
    });

    const sched = scheduler.commandCalls(CreateScheduleCommand)[0]!.args[0].input;
    expect(sched).toMatchObject({
      GroupName: 'snowtogether-prod',
      ScheduleExpression: 'at(2026-12-18T10:02:35)',
      ScheduleExpressionTimezone: 'UTC',
      FlexibleTimeWindow: { Mode: 'OFF' },
      ActionAfterCompletion: 'DELETE',
      Target: {
        Arn: cfg.timerFunctionArn,
        RoleArn: cfg.schedulerRoleArn,
        DeadLetterConfig: { Arn: cfg.dlqArn },
      },
    });
    expect(JSON.parse(sched.Target!.Input!)).toEqual({ kind: 'finalize', matchId: 'm_match00001' });
    expect(sched.Target!.RetryPolicy!.MaximumRetryAttempts).toBeGreaterThan(0);
  });

  it('succeeds when only one of the two timers could be arranged', async () => {
    sfn.on(StartExecutionCommand).rejects(new Error('sfn down'));
    scheduler.on(CreateScheduleCommand).resolves({ ScheduleArn: 'y' });
    await expect(timers().schedule(match)).resolves.toBeUndefined();

    sfn.reset();
    scheduler.reset();
    sfn.on(StartExecutionCommand).resolves({ executionArn: 'x', startDate: new Date() });
    scheduler.on(CreateScheduleCommand).rejects(new Error('scheduler down'));
    await expect(timers().schedule(match)).resolves.toBeUndefined();
  });

  it('throws only when both fail', async () => {
    sfn.on(StartExecutionCommand).rejects(new Error('sfn down'));
    scheduler.on(CreateScheduleCommand).rejects(new Error('scheduler down'));
    await expect(timers().schedule(match)).rejects.toThrow(/Could not arrange any timer/);
  });

  it('treats "already exists" as already scheduled (idempotent retries)', async () => {
    sfn.on(StartExecutionCommand).rejects(new ExecutionAlreadyExists({ message: 'exists', $metadata: {} }));
    scheduler.on(CreateScheduleCommand).rejects(new ConflictException({ message: 'exists', Message: 'exists', $metadata: {} }));
    await expect(timers().schedule(match)).resolves.toBeUndefined();
  });

  it('formats times on whole seconds (UTC)', () => {
    expect(isoSeconds(Date.UTC(2026, 0, 2, 3, 4, 5, 1))).toBe('2026-01-02T03:04:06.000Z');
    expect(atExpression(Date.UTC(2026, 0, 2, 3, 4, 5, 0))).toBe('at(2026-01-02T03:04:05)');
  });
});

describe('config', () => {
  it('parses ALLOWED_ORIGINS', () => {
    expect(parseAllowedOrigins('https://d1.cloudfront.net/, http://localhost:5173 ,,')).toEqual([
      'https://d1.cloudfront.net',
      'http://localhost:5173',
    ]);
    expect(parseAllowedOrigins('*')).toBe('*');
    expect(parseAllowedOrigins(undefined)).toEqual([]);
  });

  it('merges the SSM JSON over the defaults and caches it for 60 s', async () => {
    ssm.on(GetParameterCommand).resolves({ Parameter: { Value: JSON.stringify({ giftCount: 12, matchDurationMs: 1 }) } });
    const client = new SSMClient({ region: 'us-east-1' });
    const cfg = await loadGameConfig(client, { name: '/snowtogether/prod/game-config', now: 1_000 });
    expect(cfg.giftCount).toBe(12);
    expect(cfg.matchDurationMs).toBe(15_000); // clamped by mergeGameConfig
    expect(cfg.countdownMs).toBe(DEFAULT_GAME_CONFIG.countdownMs);
    await loadGameConfig(client, { name: '/snowtogether/prod/game-config', now: 30_000 });
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(1);
    await loadGameConfig(client, { name: '/snowtogether/prod/game-config', now: 62_000 });
    expect(ssm.commandCalls(GetParameterCommand)).toHaveLength(2);
  });

  it('falls back to the defaults when SSM fails', async () => {
    ssm.on(GetParameterCommand).rejects(new Error('throttled'));
    const cfg = await loadGameConfig(new SSMClient({ region: 'us-east-1' }), { name: '/p', now: 1 });
    expect(cfg).toEqual(DEFAULT_GAME_CONFIG);
  });

  it('caches the session secret per container and retries after a failure', async () => {
    const client = new SecretsManagerClient({ region: 'us-east-1' });
    secrets.on(GetSecretValueCommand).rejectsOnce(new Error('boom')).resolves({ SecretString: 'x'.repeat(64) });
    await expect(loadSessionSecret(client, 'arn:secret')).rejects.toThrow('boom');
    await expect(loadSessionSecret(client, 'arn:secret')).resolves.toBe('x'.repeat(64));
    await expect(loadSessionSecret(client, 'arn:secret')).resolves.toBe('x'.repeat(64));
    expect(secrets.commandCalls(GetSecretValueCommand)).toHaveLength(2);
  });

  it('rejects a weak secret', async () => {
    secrets.on(GetSecretValueCommand).resolves({ SecretString: 'short' });
    await expect(loadSessionSecret(new SecretsManagerClient({ region: 'us-east-1' }), 'arn:secret')).rejects.toThrow(/too short/);
  });
});

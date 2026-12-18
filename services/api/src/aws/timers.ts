/**
 * MatchTimers on AWS:
 *   1. Step Functions (Standard) "match timer" execution named after the match:
 *      Wait(startsAt) → timer{start} → Wait(endsAt) → timer{finalize} (retried).
 *   2. EventBridge Scheduler one-time schedule at endsAt + 90 s → timer{finalize}
 *      (recovery path in case the execution failed; finalization is idempotent).
 * Both are requested in parallel; schedule() only throws when both fail.
 */
import { SFNClient, StartExecutionCommand } from '@aws-sdk/client-sfn';
import { CreateScheduleCommand, SchedulerClient } from '@aws-sdk/client-scheduler';
import type { Logger, MatchTimers } from '@snowtogether/game';
import { ENV, RECOVERY_FINALIZE_DELAY_MS } from './schema';

export interface MatchTimerConfig {
  /** Step Functions state machine ARN (env STATE_MACHINE_ARN). */
  stateMachineArn?: string;
  /** EventBridge Scheduler group name (env SCHEDULE_GROUP). */
  scheduleGroup?: string;
  /** Timer Lambda ARN, the schedule target (env TIMER_FUNCTION_ARN). */
  timerFunctionArn?: string;
  /** Role EventBridge Scheduler assumes to invoke the target (env SCHEDULER_ROLE_ARN). */
  schedulerRoleArn?: string;
  /** SQS dead-letter queue for failed schedule deliveries (env DLQ_ARN). */
  dlqArn?: string;
  recoveryDelayMs?: number;
}

export function timerConfigFromEnv(env: NodeJS.ProcessEnv = process.env): MatchTimerConfig {
  return {
    stateMachineArn: env[ENV.STATE_MACHINE_ARN],
    scheduleGroup: env[ENV.SCHEDULE_GROUP],
    timerFunctionArn: env[ENV.TIMER_FUNCTION_ARN],
    schedulerRoleArn: env[ENV.SCHEDULER_ROLE_ARN],
    dlqArn: env[ENV.DLQ_ARN],
  };
}

/** Round up to the next whole second: Step Functions waits have 1 s precision (and may truncate ms). */
const ceilSecond = (ms: number) => Math.ceil(ms / 1000) * 1000;
export const isoSeconds = (ms: number) => new Date(ceilSecond(ms)).toISOString();
/** EventBridge Scheduler one-time expression, UTC: at(yyyy-mm-ddThh:mm:ss). */
export const atExpression = (ms: number) => `at(${new Date(ceilSecond(ms)).toISOString().slice(0, 19)})`;

const errName = (err: unknown) => (err as { name?: string } | null)?.name;

export class AwsMatchTimers implements MatchTimers {
  constructor(
    private readonly sfn: SFNClient,
    private readonly scheduler: SchedulerClient,
    private readonly cfg: MatchTimerConfig,
    private readonly log?: Logger,
  ) {}

  async schedule(m: { matchId: string; startsAt: number; endsAt: number }): Promise<void> {
    const results = await Promise.allSettled([this.startExecution(m), this.createRecoverySchedule(m)]);
    const errors = results.flatMap((r) => (r.status === 'rejected' ? [r.reason as unknown] : []));
    if (errors.length === results.length) {
      throw new AggregateError(errors, `Could not arrange any timer for match ${m.matchId}`);
    }
    if (errors.length) {
      this.log?.warn('match timer partially scheduled', { matchId: m.matchId, err: errors.map(String).join('; ') });
    }
  }

  private async startExecution(m: { matchId: string; startsAt: number; endsAt: number }): Promise<void> {
    if (!this.cfg.stateMachineArn) throw new Error(`${ENV.STATE_MACHINE_ARN} is not set`);
    try {
      await this.sfn.send(
        new StartExecutionCommand({
          stateMachineArn: this.cfg.stateMachineArn,
          name: m.matchId,
          input: JSON.stringify({ matchId: m.matchId, startsAtIso: isoSeconds(m.startsAt), endsAtIso: isoSeconds(m.endsAt) }),
        }),
      );
    } catch (err) {
      if (errName(err) !== 'ExecutionAlreadyExists') throw err; // same name = already scheduled
    }
  }

  private async createRecoverySchedule(m: { matchId: string; endsAt: number }): Promise<void> {
    const { scheduleGroup, timerFunctionArn, schedulerRoleArn, dlqArn } = this.cfg;
    if (!scheduleGroup || !timerFunctionArn || !schedulerRoleArn) {
      throw new Error(`${ENV.SCHEDULE_GROUP}/${ENV.TIMER_FUNCTION_ARN}/${ENV.SCHEDULER_ROLE_ARN} are not set`);
    }
    try {
      await this.scheduler.send(
        new CreateScheduleCommand({
          Name: `finalize-${m.matchId}`,
          GroupName: scheduleGroup,
          ScheduleExpression: atExpression(m.endsAt + (this.cfg.recoveryDelayMs ?? RECOVERY_FINALIZE_DELAY_MS)),
          ScheduleExpressionTimezone: 'UTC',
          FlexibleTimeWindow: { Mode: 'OFF' },
          ActionAfterCompletion: 'DELETE',
          Description: `Recovery finalize for match ${m.matchId}`,
          Target: {
            Arn: timerFunctionArn,
            RoleArn: schedulerRoleArn,
            Input: JSON.stringify({ kind: 'finalize', matchId: m.matchId }),
            ...(dlqArn ? { DeadLetterConfig: { Arn: dlqArn } } : {}),
            RetryPolicy: { MaximumEventAgeInSeconds: 3600, MaximumRetryAttempts: 10 },
          },
        }),
      );
    } catch (err) {
      if (errName(err) !== 'ConflictException') throw err; // schedule with this name already exists
    }
  }
}

export function createMatchTimers(log?: Logger, cfg: MatchTimerConfig = timerConfigFromEnv()): AwsMatchTimers {
  return new AwsMatchTimers(new SFNClient({}), new SchedulerClient({}), cfg, log);
}

/**
 * Match timer ticks from Step Functions (LambdaInvoke payload) or EventBridge
 * Scheduler (target Input): { kind: 'start' | 'finalize', matchId }.
 * Errors are rethrown so the orchestrator retries (Step Functions Retry, Lambda
 * async retries → DLQ for Scheduler); finalization itself is exactly-once.
 */
import { ID_PATTERN } from '@snowtogether/shared';
import { onMatchTimer } from '@snowtogether/game';
import type { Context } from 'aws-lambda';
import { buildGameDeps } from '../aws/deps';
import { createObservability, instrument } from '../aws/observability';

const obs = createObservability('timer');

export interface TimerEvent {
  kind?: unknown;
  matchId?: unknown;
}

export interface TimerResult {
  kind: string;
  matchId: string;
  outcome: string;
}

export const handler = async (event: TimerEvent, context: Context): Promise<TimerResult> => {
  const kind = event?.kind;
  const matchId = event?.matchId;
  return instrument(obs, context, { kind: String(kind), matchId: String(matchId) }, async () => {
    if ((kind !== 'start' && kind !== 'finalize') || typeof matchId !== 'string' || !ID_PATTERN.test(matchId)) {
      // Malformed input will never succeed: don't make the orchestrator retry it.
      obs.log.error('invalid timer event', { kind: String(kind), matchId: String(matchId) });
      return { kind: String(kind), matchId: String(matchId), outcome: 'invalid' };
    }
    const deps = await buildGameDeps(obs);
    const outcome = await onMatchTimer(deps, { kind, matchId });
    obs.log.info('timer tick', { kind, matchId, outcome });
    return { kind, matchId, outcome };
  });
};

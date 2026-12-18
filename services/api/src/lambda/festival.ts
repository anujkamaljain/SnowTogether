/**
 * Festival round closer, invoked by an EventBridge Scheduler rate(5 minutes)
 * schedule. closeFestivalRound is idempotent (conditional put on the round
 * record), so overlapping or retried invocations are harmless. Errors are
 * rethrown so Lambda's async retries / the DLQ see them.
 */
import { closeFestivalRound } from '@snowtogether/game';
import type { Context } from 'aws-lambda';
import { buildGameDeps } from '../aws/deps';
import { createObservability, instrument } from '../aws/observability';

const obs = createObservability('festival');

export interface FestivalEvent {
  /** Optional explicit round to close (manual invocation); defaults to the previous round. */
  roundId?: unknown;
}

export const handler = async (event: FestivalEvent | undefined, context: Context): Promise<{ closedRoundId: number | null }> =>
  instrument(obs, context, {}, async () => {
    const roundId = typeof event?.roundId === 'number' && Number.isInteger(event.roundId) ? event.roundId : undefined;
    const deps = await buildGameDeps(obs);
    const ev = await closeFestivalRound(deps, roundId);
    return { closedRoundId: ev?.roundId ?? null };
  });

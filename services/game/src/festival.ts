/** Festival rounds (EventBridge Scheduler) and the season leaderboard. */
import { LEADERBOARD_LIMIT, SEASON_ID, hashString, makeEvent, roundIdAt } from '@snowtogether/shared';
import type { FestivalRoundEvent, LeaderboardEntry, LeaderboardResponse, VillageSummary } from '@snowtogether/shared';
import { sendTo } from './broadcast';
import type { GameDeps } from './ports';
import { toVillageSummary } from './snapshots';
import type { FestivalRoundRecord } from './types';

export function toFestivalEvent(r: FestivalRoundRecord): FestivalRoundEvent {
  return {
    roundId: r.roundId,
    revealAt: r.revealAt,
    winnerIds: r.winnerIds,
    winnerNames: r.winnerNames,
    points: r.points,
    seed: r.seed,
  };
}

/**
 * Close the previous festival round exactly once: crown the village(s) that
 * earned the most festival points during it, then broadcast a synchronized
 * celebration to every connected player. Safe to run as often as you like.
 */
export async function closeFestivalRound(deps: GameDeps, roundId?: number): Promise<FestivalRoundEvent | null> {
  const now = deps.clock.now();
  const rid = roundId ?? roundIdAt(now, deps.config.festivalRoundMs) - 1;
  if (await deps.repo.getFestivalRound(rid)) return null;
  const points = await deps.repo.getRoundPoints(rid);
  const entries = Object.entries(points).filter(([, p]) => p > 0);
  if (entries.length === 0) return null;
  const max = Math.max(...entries.map(([, p]) => p));
  const winnerIds = entries.filter(([, p]) => p === max).map(([v]) => v);
  const names = await Promise.all(winnerIds.map(async (v) => (await deps.repo.getVillage(v))?.name ?? 'A village'));
  const record: FestivalRoundRecord = {
    roundId: rid,
    closedAt: now,
    revealAt: now + 5_000,
    winnerIds,
    winnerNames: names,
    points: Object.fromEntries(entries),
    seed: hashString(`round:${rid}:${winnerIds.join(',')}`),
  };
  if (!(await deps.repo.putFestivalRound(record))) return null;
  deps.metrics.count('FestivalRoundClosed');
  deps.log.info('festival round closed', { route: 'festival', roundId: rid, winners: winnerIds.length });
  const ev = toFestivalEvent(record);
  const ids = await deps.repo.listAllConnectionIds(2000);
  await Promise.all(ids.map((id) => sendTo(deps, id, makeEvent('FESTIVAL_ROUND', ev, deps.clock.now()))));
  return ev;
}

export function rankVillages(villages: VillageSummary[]): LeaderboardEntry[] {
  const sorted = villages.slice().sort((a, b) => b.score - a.score || a.createdAt - b.createdAt);
  let rank = 0;
  let prev = Number.NaN;
  return sorted.map((v, i) => {
    if (v.score !== prev) {
      rank = i + 1;
      prev = v.score;
    }
    return {
      rank,
      villageId: v.villageId,
      name: v.name,
      score: v.score,
      memberCount: v.memberCount,
      ornamentCount: v.ornamentCount,
      isPublic: v.isPublic,
    };
  });
}

export async function getLeaderboard(deps: GameDeps): Promise<LeaderboardResponse> {
  const now = deps.clock.now();
  const roundId = roundIdAt(now, deps.config.festivalRoundMs);
  const [villages, last] = await Promise.all([
    deps.repo.listVillagesByScore(LEADERBOARD_LIMIT),
    deps.repo.getFestivalRound(roundId - 1),
  ]);
  return {
    seasonId: SEASON_ID,
    entries: rankVillages(villages.map(toVillageSummary)),
    roundId,
    roundEndsAt: (roundId + 1) * deps.config.festivalRoundMs,
    lastRound: last ? toFestivalEvent(last) : null,
  };
}

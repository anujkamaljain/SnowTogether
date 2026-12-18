import { useEffect, useState } from 'react';
import type { MatchSnapshot } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { Panel, Spinner, formatClock, useAction, useNow } from './common';

export function ArenaPanel() {
  const profile = useGame((s) => s.profile);
  const room = useGame((s) => s.room);
  const festival = useGame((s) => s.festival);
  const [matches, setMatches] = useState<MatchSnapshot[] | null>(null);
  const [roundEndsAt, setRoundEndsAt] = useState<number | null>(null);
  const { busy, run } = useAction();
  const now = useNow(1000);

  useEffect(() => {
    let alive = true;
    const load = () => {
      controller.api
        .openMatches()
        .then((r) => alive && setMatches(r.matches))
        .catch(() => alive && setMatches([]));
    };
    load();
    controller.api
      .leaderboard()
      .then((r) => alive && setRoundEndsAt(r.roundEndsAt))
      .catch(() => undefined);
    const t = window.setInterval(load, 3000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [festival?.roundId]);

  const myVillage = profile?.villageId;
  const visitor = room?.role === 'visitor' || !myVillage;

  return (
    <Panel title="Festival Arena" icon="🌀" className="arena-panel">
      <div className="howto">
        <div>
          <strong>🎁 Gift Hunt</strong>
          <span>60 seconds · 20 gifts · 10 points each</span>
        </div>
        <div>
          <strong>⚔️ Village vs village</strong>
          <span>Up to 2 per side · ranked needs equal ready teams</span>
        </div>
        <div>
          <strong>🏆 Season points</strong>
          <span>Win 100 · Tie 50 · Loss 25 · one ranked match per village each festival round</span>
        </div>
        {roundEndsAt && (
          <div>
            <strong>⏳ Festival round</strong>
            <span>closes in {formatClock(roundEndsAt - now)}</span>
          </div>
        )}
      </div>
      {visitor ? (
        <p className="hint warn">Join or create a village to compete in the arena.</p>
      ) : (
        <div className="row gap wrap">
          <button className="btn primary" disabled={busy} onClick={() => run(() => controller.createMatch('ranked'))}>
            Host ranked match
          </button>
          <button className="btn" disabled={busy} onClick={() => run(() => controller.createMatch('practice'))}>
            Host practice
          </button>
        </div>
      )}
      <h3>Open lobbies</h3>
      {!matches ? (
        <p className="hint">
          <Spinner /> Looking for rivals…
        </p>
      ) : matches.length === 0 ? (
        <p className="hint">No open lobbies right now — host one and invite a rival village!</p>
      ) : (
        <ul className="match-list">
          {matches.map((m) => {
            const [a, b] = m.sides;
            const mineA = a.villageId === myVillage;
            const mineB = b?.villageId === myVillage;
            const full = !!b && !mineA && !mineB;
            return (
              <li key={m.matchId}>
                <span className={`mode ${m.mode}`}>{m.mode === 'ranked' ? 'Ranked' : 'Practice'}</span>
                <div className="ml-main">
                  <strong>
                    <span className="team a">{a.villageName}</span> <em>vs</em>{' '}
                    {b ? <span className="team b">{b.villageName}</span> : <span className="muted">waiting…</span>}
                  </strong>
                  <small>
                    {a.players.length + (b?.players.length ?? 0)} players · {formatClock(now - m.createdAt)} ago
                  </small>
                </div>
                <button
                  className="btn small primary"
                  disabled={busy || visitor || full}
                  onClick={() => run(() => controller.joinMatch(m.matchId))}
                >
                  {mineA || mineB ? 'Join team' : full ? 'Full' : 'Challenge'}
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </Panel>
  );
}

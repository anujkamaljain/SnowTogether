import { TEAM_COLORS } from '@snowtogether/shared';
import type { MatchSnapshot } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { AvatarBadge, Spinner, formatClock, useAction } from './common';

export function ArenaHud() {
  const match = useGame((s) => s.match);
  const room = useGame((s) => s.room);
  const countdown = useGame((s) => s.countdown);
  const banner = useGame((s) => s.arenaBanner);
  const showResults = useGame((s) => s.showResults);
  if (!room || room.kind !== 'arena') return null;
  if (!match)
    return (
      <div className="arena-hud">
        <div className="center-note glass">
          <Spinner /> Loading the arena…
        </div>
      </div>
    );
  return (
    <div className="arena-hud">
      {match.state === 'WAITING' ? <Lobby m={match} /> : <MatchBar m={match} />}
      {countdown !== null && (
        <div key={countdown} className={`countdown ${countdown === 0 ? 'go' : ''}`}>
          {countdown === 0 ? 'GO!' : countdown}
        </div>
      )}
      {banner && <div className="arena-banner">{banner}</div>}
      {showResults && match.result && <Results m={match} />}
      {match.state !== 'WAITING' && !showResults && (
        <button className="btn small ghost leave-arena glass" onClick={() => controller.leaveMatch()}>
          ← Village
        </button>
      )}
    </div>
  );
}

function Lobby({ m }: { m: MatchSnapshot }) {
  const me = useGame((s) => s.profile?.playerId);
  const { busy, run } = useAction();
  const [a, b] = m.sides;
  const mine = [...a.players, ...(b?.players ?? [])].find((p) => p.playerId === me);
  const readyA = a.players.filter((p) => p.ready).length;
  const readyB = b?.players.filter((p) => p.ready).length ?? 0;
  const host = m.hostPlayerId === me;
  const canStart = m.mode === 'ranked' ? !!b && readyA > 0 && readyA === readyB : readyA + readyB > 0;
  const reason =
    m.mode === 'ranked'
      ? !b
        ? 'Waiting for a rival village to join…'
        : readyA !== readyB || readyA === 0
          ? `Ranked needs equal ready teams (${readyA} vs ${readyB})`
          : 'Both teams are ready!'
      : readyA + readyB === 0
        ? 'At least one player must be ready'
        : 'Ready to play!';
  return (
    <div className="lobby glass">
      <div className="lobby-head">
        <span className={`mode ${m.mode}`}>{m.mode === 'ranked' ? 'Ranked match' : 'Practice match'}</span>
        <small>{reason}</small>
      </div>
      <div className="teams">
        {[a, b].map((side, i) => (
          <div key={i} className="team-col" style={{ ['--team' as string]: TEAM_COLORS[i] }}>
            <h4>{side ? side.villageName : 'Open slot'}</h4>
            {side ? (
              side.players.map((p) => (
                <div key={p.playerId} className={`lp ${p.ready ? 'ready' : ''}`}>
                  <AvatarBadge id={p.avatar} size={30} ring={TEAM_COLORS[i]} />
                  <span>
                    {p.name}
                    {p.playerId === m.hostPlayerId ? ' 👑' : ''}
                  </span>
                  <em>{p.ready ? 'Ready' : '…'}</em>
                </div>
              ))
            ) : (
              <p className="hint">This lobby shows up at every village's portal. Ask a friend from another village to walk through theirs and tap “Challenge”.</p>
            )}
          </div>
        ))}
      </div>
      <div className="row gap center">
        {mine && (
          <button className={`btn ${mine.ready ? 'ghost' : 'primary'}`} disabled={busy} onClick={() => run(() => controller.setReady(!mine.ready))}>
            {mine.ready ? 'Not ready' : "I'm ready!"}
          </button>
        )}
        {host && (
          <button className="btn gold" disabled={busy || !canStart} onClick={() => run(() => controller.startMatch())}>
            Start hunt
          </button>
        )}
        <button className="btn ghost" onClick={() => controller.leaveMatch()}>
          Leave
        </button>
      </div>
      {!host && <p className="hint center">The host starts the hunt when everyone is ready.</p>}
    </div>
  );
}

function MatchBar({ m }: { m: MatchSnapshot }) {
  const timeLeft = useGame((s) => s.timeLeftMs);
  const inRoster = useGame((s) => s.inRoster);
  const [a, b] = m.sides;
  const sa = m.scores[a.villageId] ?? 0;
  const sb = b ? (m.scores[b.villageId] ?? 0) : 0;
  const total = Math.max(1, m.config.giftCount * m.config.giftPoints);
  return (
    <div className="matchbar">
      <div className="mb-side a" style={{ ['--team' as string]: TEAM_COLORS[0] }}>
        <span className="mb-name">{a.villageName}</span>
        <span className="mb-score">{sa}</span>
        <span className="mb-fill" style={{ width: `${(sa / total) * 100}%` }} />
      </div>
      <div className={`mb-timer glass ${timeLeft !== null && timeLeft < 10_000 ? 'hurry' : ''}`}>
        {timeLeft !== null ? formatClock(timeLeft) : '—'}
        {!inRoster && <small>spectating</small>}
      </div>
      {b && (
        <div className="mb-side b" style={{ ['--team' as string]: TEAM_COLORS[1] }}>
          <span className="mb-score">{sb}</span>
          <span className="mb-name">{b.villageName}</span>
          <span className="mb-fill" style={{ width: `${(sb / total) * 100}%` }} />
        </div>
      )}
    </div>
  );
}

function Results({ m }: { m: MatchSnapshot }) {
  const r = m.result!;
  const myVillage = useGame((s) => s.profile?.villageId);
  const tie = r.winnerIds.length > 1;
  const sides = m.sides.filter(Boolean) as NonNullable<MatchSnapshot['sides'][number]>[];
  return (
    <div className="results-wrap">
      <div className="results glass">
        <div className="results-crown">{tie ? '🤝' : '🏆'}</div>
        <h2>{tie ? "It's a tie — everyone celebrates!" : `${r.villageNames[r.winnerIds[0]!] ?? 'Winner'} wins!`}</h2>
        <div className="res-scores">
          {sides.map((s, i) => (
            <div key={s.villageId} className={`res-side ${r.winnerIds.includes(s.villageId) ? 'win' : ''}`} style={{ ['--team' as string]: TEAM_COLORS[i] }}>
              <strong>{s.villageName}</strong>
              <span className="big">{r.scores[s.villageId] ?? 0}</span>
              {m.mode === 'ranked' && r.awards[s.villageId] !== undefined && <em>+{r.awards[s.villageId]} season pts</em>}
              {s.villageId === myVillage && <small>your village</small>}
            </div>
          ))}
        </div>
        {r.topCollector && (
          <p className="top-collector">
            ⭐ Top collector: <strong>{r.topCollector.name}</strong> with {r.topCollector.gifts} gifts
          </p>
        )}
        {m.mode === 'practice' && <p className="hint center">Practice match — no season points.</p>}
        <div className="row gap center">
          <button className="btn primary" onClick={() => controller.leaveMatch()}>
            Back to village
          </button>
          <button className="btn ghost" onClick={() => useGame.getState().set({ showResults: false })}>
            Watch fireworks
          </button>
        </div>
      </div>
    </div>
  );
}

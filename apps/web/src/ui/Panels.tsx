import { useEffect, useState } from 'react';
import { AVATARS, DAILY_GIFT_CAP, EMOTE_IDS, EMOTES, KIOSK_GIFTS, KIOSK_GIFT_IDS, NAME_MAX, PlayerNameSchema } from '@snowtogether/shared';
import type { AvatarId, KioskGiftId, LeaderboardEntry, LeaderboardResponse } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { ExploreList } from './Landing';
import { AvatarBadge, Panel, Spinner, formatClock, useAction, useNow } from './common';

export function KioskPanel() {
  const village = useGame((s) => s.village);
  const room = useGame((s) => s.room);
  const myVillage = useGame((s) => s.profile?.villageId);
  const [targets, setTargets] = useState<LeaderboardEntry[] | null>(null);
  const [to, setTo] = useState<string>('');
  const [item, setItem] = useState<KioskGiftId>('cocoa');
  const [left, setLeft] = useState<number | null>(null);
  const { busy, run } = useAction();
  const visiting = room?.role === 'visitor' && village;

  useEffect(() => {
    if (visiting) return;
    let alive = true;
    controller.api
      .directory()
      .then((r) => {
        if (!alive) return;
        const list = r.villages.filter((v) => v.villageId !== myVillage && v.isPublic);
        setTargets(list);
        setTo((cur) => cur || list[0]?.villageId || '');
      })
      .catch(() => alive && setTargets([]));
    return () => {
      alive = false;
    };
  }, [visiting, myVillage]);

  const target = visiting ? village!.villageId : to;
  return (
    <Panel title="Gift Kiosk" icon="🎁" className="kiosk-panel">
      <p className="lede">
        Spread some cheer! Send a cozy gift to another village — {DAILY_GIFT_CAP} per day, just for fun (no points).
      </p>
      {visiting ? (
        <p className="to-line">
          To: <strong>{village!.name}</strong>
        </p>
      ) : targets === null ? (
        <p className="hint">
          <Spinner /> Loading villages…
        </p>
      ) : targets.length === 0 ? (
        <p className="hint">No other public villages yet.</p>
      ) : (
        <label className="field">
          <span>Send to</span>
          <select value={to} onChange={(e) => setTo(e.target.value)}>
            {targets.map((t) => (
              <option key={t.villageId} value={t.villageId}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {!myVillage ? (
        <p className="hint warn">Join a village to send gifts.</p>
      ) : (
        <>
          <div className="gift-grid">
            {KIOSK_GIFT_IDS.map((g) => (
              <button key={g} className={`gift-card ${item === g ? 'on' : ''}`} style={{ ['--c' as string]: KIOSK_GIFTS[g].color }} onClick={() => setItem(g)}>
                <span className="ge">{KIOSK_GIFTS[g].emoji}</span>
                <span>{KIOSK_GIFTS[g].name}</span>
              </button>
            ))}
          </div>
          <button className="btn primary big" disabled={busy || !target || target === myVillage} onClick={() => run(async () => setLeft(await controller.sendGift(target, item)))}>
            {busy ? <Spinner /> : `Send ${KIOSK_GIFTS[item].emoji}`}
          </button>
          {left !== null && <p className="hint center">{left} gift{left === 1 ? '' : 's'} left today</p>}
        </>
      )}
      {village && room?.role === 'member' && (
        <>
          <h3>Gifts received</h3>
          {village.giftsIn.length === 0 ? (
            <p className="hint">Nothing yet — gifts from other villages pile up next to the kiosk.</p>
          ) : (
            <ul className="gifts-in">
              {village.giftsIn.map((g) => (
                <li key={g.giftInId}>
                  <span className="ge">{KIOSK_GIFTS[g.itemId].emoji}</span>
                  <span>
                    <strong>{g.fromName}</strong>
                    {g.fromVillageName ? ` of ${g.fromVillageName}` : ''} sent {KIOSK_GIFTS[g.itemId].name}
                  </span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
    </Panel>
  );
}

export function LeaderboardPanel() {
  const [data, setData] = useState<LeaderboardResponse | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const myVillage = useGame((s) => s.profile?.villageId);
  const festival = useGame((s) => s.festival);
  const now = useNow(1000);
  useEffect(() => {
    let alive = true;
    const load = () =>
      controller.api
        .leaderboard()
        .then((d) => alive && setData(d))
        .catch((e) => alive && setErr(e instanceof Error ? e.message : 'Could not load'));
    void load();
    const t = window.setInterval(load, 15_000);
    return () => {
      alive = false;
      clearInterval(t);
    };
  }, [festival?.roundId]);
  const last = data?.lastRound ?? null;
  return (
    <Panel title="Festival Leaderboard" icon="🏆" className="lb-panel">
      {err && <p className="hint warn">{err}</p>}
      {!data && !err && (
        <p className="hint">
          <Spinner /> Loading standings…
        </p>
      )}
      {data && (
        <>
          <div className="round-card">
            <div>
              <small>Festival round {data.roundId}</small>
              <strong>closes in {formatClock(data.roundEndsAt - now)}</strong>
            </div>
            {last && last.winnerNames.length > 0 && (
              <div>
                <small>Last round champions</small>
                <strong>🎆 {last.winnerNames.join(' & ')}</strong>
              </div>
            )}
          </div>
          {data.entries.length === 0 ? (
            <p className="hint">No villages yet. Create one and claim the top spot!</p>
          ) : (
            <ol className="lb">
              {data.entries.map((e) => (
                <li key={e.villageId} className={e.villageId === myVillage ? 'me' : ''}>
                  <span className={`rank r${e.rank}`}>{e.rank <= 3 ? ['🥇', '🥈', '🥉'][e.rank - 1] : e.rank}</span>
                  <span className="lb-name">
                    {e.name}
                    <small>
                      {e.memberCount} villagers · 🎄 {e.ornamentCount}/12
                    </small>
                  </span>
                  <span className="lb-score">{e.score}</span>
                </li>
              ))}
            </ol>
          )}
          <p className="fine">Season {data.seasonId} · ranked win 100 · tie 50 · loss 25</p>
        </>
      )}
    </Panel>
  );
}

export function ExplorePanel() {
  return (
    <Panel title="Explore villages" icon="🧭">
      <p className="lede">Drop by public villages, admire their trees and leave a gift at their kiosk.</p>
      <ExploreList compact />
    </Panel>
  );
}

export function InvitePanel() {
  const village = useGame((s) => s.village);
  const toast = useGame((s) => s.toast);
  if (!village) return null;
  const code = village.inviteCode;
  const link = code ? `${location.origin}${location.pathname}?join=${code}` : '';
  const copy = async (text: string, what: string) => {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${what} copied!`, 'good', '📋');
    } catch {
      toast('Copy failed — select and copy manually', 'warn');
    }
  };
  const share = async () => {
    try {
      await navigator.share({ title: 'SnowTogether', text: `Join my village "${village.name}" in SnowTogether! Code: ${code}`, url: link });
    } catch {
      /* cancelled */
    }
  };
  return (
    <Panel title="Invite friends" icon="✉️">
      <p className="lede">Villages hold 2–4 players. Share this code — friends enter it on the start screen.</p>
      {code ? (
        <>
          <div className="invite-code" aria-label="Invite code">
            {code.split('').map((c, i) => (
              <span key={i}>{c}</span>
            ))}
          </div>
          <div className="row gap center wrap">
            <button className="btn primary" onClick={() => copy(code, 'Code')}>
              Copy code
            </button>
            <button className="btn" onClick={() => copy(link, 'Link')}>
              Copy link
            </button>
            {'share' in navigator && (
              <button className="btn ghost" onClick={share}>
                Share…
              </button>
            )}
          </div>
        </>
      ) : (
        <p className="hint">Only villagers can see the invite code.</p>
      )}
      <h3>
        Villagers ({village.members.length}/4)
      </h3>
      <ul className="members">
        {village.members.map((m) => (
          <li key={m.playerId}>
            <AvatarBadge id={m.avatar} size={34} />
            <span>{m.name}</span>
            {m.role === 'owner' && <em>👑 founder</em>}
          </li>
        ))}
      </ul>
    </Panel>
  );
}

export function SettingsPanel() {
  const st = useGame();
  const profile = st.profile;
  const [name, setName] = useState(profile?.name ?? '');
  const [avatar, setAvatar] = useState<AvatarId>(profile?.avatar ?? 'cocoa');
  const { busy, run } = useAction();
  const [confirmLeave, setConfirmLeave] = useState(false);
  const parsed = PlayerNameSchema.safeParse(name);
  const changed = !!profile && (name !== profile.name || avatar !== profile.avatar);
  return (
    <Panel title="Settings" icon="⚙️" className="settings-panel">
      {profile && (
        <>
          <h3>Profile</h3>
          <label className="field">
            <span>Name</span>
            <input value={name} maxLength={NAME_MAX} onChange={(e) => setName(e.target.value)} />
          </label>
          <div className="avatar-grid small">
            {AVATARS.map((a) => (
              <button key={a.id} className={`avatar-choice ${avatar === a.id ? 'on' : ''}`} onClick={() => setAvatar(a.id)} aria-pressed={avatar === a.id}>
                <AvatarBadge id={a.id} size={40} />
              </button>
            ))}
          </div>
          <button className="btn primary" disabled={!changed || !parsed.success || busy} onClick={() => run(() => controller.saveProfile(parsed.success ? parsed.data : name, avatar))}>
            Save profile
          </button>
        </>
      )}
      <h3>Graphics</h3>
      <div className="seg">
        {(['auto', 'low', 'medium', 'high'] as const).map((q) => (
          <button key={q} className={st.quality === q ? 'on' : ''} onClick={() => controller.setQuality(q)}>
            {q === 'auto' ? `Auto (${st.resolvedTier})` : q[0]!.toUpperCase() + q.slice(1)}
          </button>
        ))}
      </div>
      <p className="fine">{st.fps ? `${st.fps} fps` : ''} · Resolution adapts automatically to keep things smooth.</p>
      <h3>Audio</h3>
      <label className="toggle">
        <input type="checkbox" checked={!st.muted} onChange={(e) => controller.setMuted(!e.target.checked)} />
        <span className="toggle-ui" />
        <span>Sound effects</span>
      </label>
      <label className="toggle">
        <input type="checkbox" checked={st.musicOn} onChange={(e) => controller.setMusic(e.target.checked)} />
        <span className="toggle-ui" />
        <span>Music box</span>
      </label>
      <h3>Village</h3>
      <div className="row gap wrap">
        {st.room && (
          <button className="btn ghost" onClick={() => controller.leaveRoom()}>
            Main menu
          </button>
        )}
        {profile?.villageId &&
          (confirmLeave ? (
            <button className="btn danger" disabled={busy} onClick={() => run(() => controller.leaveVillage())}>
              Really leave {profile.village?.name}?
            </button>
          ) : (
            <button className="btn ghost danger" onClick={() => setConfirmLeave(true)}>
              Leave village
            </button>
          ))}
      </div>
    </Panel>
  );
}

export function HelpPanel() {
  const isTouch = useGame((s) => s.isTouch);
  return (
    <Panel title="How to play" icon="❔">
      <ol className="help-steps">
        <li>
          <strong>Build a village</strong> with 2–4 friends using an invite code.
        </li>
        <li>
          <strong>Decorate the tree</strong> together — 12 spots, saved forever, conflict-safe.
        </li>
        <li>
          <strong>Step through the portal</strong> to challenge another village in a 60-second Gift Hunt.
        </li>
        <li>
          <strong>Win season points</strong> and watch the synchronized fireworks finale with everyone.
        </li>
      </ol>
      <h3>Controls</h3>
      {isTouch ? (
        <ul className="keys">
          <li>
            <b>Left thumb</b> drag to walk / run
          </li>
          <li>
            <b>Right thumb</b> drag to look around · pinch to zoom
          </li>
          <li>
            <b>Tap</b> the tree's glowing hooks to decorate
          </li>
          <li>
            <b>😊</b> emotes · action button appears near the tree, portal and kiosk
          </li>
        </ul>
      ) : (
        <ul className="keys">
          <li>
            <kbd>W</kbd>
            <kbd>A</kbd>
            <kbd>S</kbd>
            <kbd>D</kbd> / arrows to move · <kbd>Shift</kbd> walk
          </li>
          <li>Drag mouse to look · wheel to zoom</li>
          <li>
            <kbd>E</kbd> interact · <kbd>Esc</kbd> menu
          </li>
          <li>
            {EMOTE_IDS.map((e) => (
              <span key={e} className="ek">
                <kbd>{EMOTES[e].key}</kbd>
                {EMOTES[e].emoji}
              </span>
            ))}
          </li>
        </ul>
      )}
      <p className="fine">Gift Hunt: walk over glowing presents to collect them. Fair start: mirrored gift spawns, equal team sizes in ranked.</p>
    </Panel>
  );
}

export function PanelHost() {
  const panel = useGame((s) => s.panel);
  switch (panel) {
    case 'kiosk':
      return <KioskPanel />;
    case 'leaderboard':
      return <LeaderboardPanel />;
    case 'explore':
      return <ExplorePanel />;
    case 'invite':
      return <InvitePanel />;
    case 'settings':
      return <SettingsPanel />;
    case 'help':
      return <HelpPanel />;
    default:
      return null;
  }
}

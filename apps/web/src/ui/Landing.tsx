import { useEffect, useMemo, useState } from 'react';
import { AVATARS, NAME_MAX, NAME_MIN, VILLAGE_NAME_MAX, VILLAGE_NAME_MIN, PlayerNameSchema, VillageNameSchema, InviteCodeSchema } from '@snowtogether/shared';
import type { AvatarId, LeaderboardEntry } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { AvatarBadge, Spinner, useAction } from './common';

const SUGGESTED = ['Snowflake', 'Cocoa', 'Frosty', 'Pinecone', 'Sparkle', 'Mittens', 'Aurora', 'Juniper', 'Comet', 'Tinsel'];
const VILLAGE_IDEAS = ['Cocoa Corner', 'Frostvale', 'Pinecone Hollow', 'Starlight Glen', 'Mistletoe Mews', 'Aurora Ridge'];

export function Landing() {
  const profile = useGame((s) => s.profile);
  const [editing, setEditing] = useState(!profile);
  useEffect(() => {
    if (!profile) setEditing(true);
  }, [profile]);

  return (
    <div className="landing">
      <div className="landing-brand">
        <div className="logo">
          <span className="logo-snow">❄</span>
          <h1>
            Snow<span>Together</span>
          </h1>
        </div>
        <p className="tagline">The Global Winter Festival · decorate together, hunt gifts, light up the sky</p>
      </div>
      <div className="landing-card glass">
        {editing || !profile ? <ProfileStep onDone={() => setEditing(false)} /> : <VillageStep onEdit={() => setEditing(true)} />}
      </div>
      <p className="landing-foot">WeMakeDevs Winter Hacks · Festival weekend Dec 17–20 · made with ❤ and snow</p>
    </div>
  );
}

function ProfileStep({ onDone }: { onDone: () => void }) {
  const profile = useGame((s) => s.profile);
  const [name, setName] = useState(profile?.name ?? '');
  const [avatar, setAvatar] = useState<AvatarId>(profile?.avatar ?? AVATARS[Math.floor(Math.random() * AVATARS.length)]!.id);
  const { busy, run } = useAction();
  const parsed = PlayerNameSchema.safeParse(name);
  const placeholder = useMemo(() => SUGGESTED[Math.floor(Math.random() * SUGGESTED.length)]!, []);

  const submit = () =>
    run(async () => {
      const n = parsed.success ? parsed.data : placeholder;
      await controller.saveProfile(n, avatar);
      onDone();
    });

  return (
    <form
      className="step"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h2>Who's joining the festival?</h2>
      <label className="field">
        <span>Your name</span>
        <input
          value={name}
          maxLength={NAME_MAX}
          placeholder={placeholder}
          onChange={(e) => setName(e.target.value)}
          autoComplete="nickname"
          enterKeyHint="go"
        />
        {name.length > 0 && !parsed.success && (
          <small className="hint warn">
            {NAME_MIN}–{NAME_MAX} letters, numbers, spaces or . _ - '
          </small>
        )}
      </label>
      <div className="field">
        <span>Pick your look</span>
        <div className="avatar-grid">
          {AVATARS.map((a) => (
            <button
              type="button"
              key={a.id}
              className={`avatar-choice ${avatar === a.id ? 'on' : ''}`}
              onClick={() => setAvatar(a.id)}
              aria-pressed={avatar === a.id}
            >
              <AvatarBadge id={a.id} size={52} />
              <span>{a.name}</span>
            </button>
          ))}
        </div>
      </div>
      <button className="btn primary big" disabled={busy || (name.length > 0 && !parsed.success)}>
        {busy ? <Spinner /> : 'Continue'}
      </button>
      <p className="fine">No sign-up needed — you play as a guest on this device.</p>
    </form>
  );
}

function VillageStep({ onEdit }: { onEdit: () => void }) {
  const profile = useGame((s) => s.profile)!;
  const params = new URLSearchParams(location.search);
  const [tab, setTab] = useState<'create' | 'join' | 'explore'>(params.get('join') ? 'join' : 'create');

  return (
    <div className="step">
      <div className="hello">
        <AvatarBadge id={profile.avatar} size={56} />
        <div>
          <h2>Hi, {profile.name}!</h2>
          <button className="link" onClick={onEdit}>
            Change name or look
          </button>
        </div>
      </div>

      {profile.villageId && profile.village ? (
        <HomeVillage />
      ) : (
        <>
          <div className="tabs" role="tablist">
            <button role="tab" className={tab === 'create' ? 'on' : ''} onClick={() => setTab('create')}>
              Create village
            </button>
            <button role="tab" className={tab === 'join' ? 'on' : ''} onClick={() => setTab('join')}>
              Join with code
            </button>
            <button role="tab" className={tab === 'explore' ? 'on' : ''} onClick={() => setTab('explore')}>
              Explore
            </button>
          </div>
          {tab === 'create' && <CreateVillage />}
          {tab === 'join' && <JoinVillage initial={params.get('join') ?? ''} />}
          {tab === 'explore' && <ExploreList />}
        </>
      )}
    </div>
  );
}

function HomeVillage() {
  const profile = useGame((s) => s.profile)!;
  const socket = useGame((s) => s.socket);
  const [showExplore, setShowExplore] = useState(false);
  const params = new URLSearchParams(location.search);
  const joinCode = params.get('join');
  const { busy, run } = useAction();
  const v = profile.village!;
  return (
    <>
      <div className="home-card">
        <div className="home-title">
          <span className="home-icon">🏡</span>
          <div>
            <strong>{v.name}</strong>
            <small>
              {v.memberCount}/4 villagers · {v.score} season pts · {v.ornamentCount}/12 ornaments
            </small>
          </div>
        </div>
        <button className="btn primary big" onClick={() => controller.enterRoom(`village:${v.villageId}`)} disabled={socket === 'kicked'}>
          Enter your village
        </button>
      </div>
      {joinCode && (
        <button className="btn ghost" disabled={busy} onClick={() => run(() => controller.joinVillage(joinCode, true))}>
          Switch to the village from your invite ({joinCode})
        </button>
      )}
      <button className="btn ghost" onClick={() => setShowExplore((x) => !x)}>
        {showExplore ? 'Hide public villages' : 'Visit other villages'}
      </button>
      {showExplore && <ExploreList />}
    </>
  );
}

function CreateVillage() {
  const [name, setName] = useState('');
  const [isPublic, setPublic] = useState(true);
  const { busy, run } = useAction();
  const placeholder = useMemo(() => VILLAGE_IDEAS[Math.floor(Math.random() * VILLAGE_IDEAS.length)]!, []);
  const parsed = VillageNameSchema.safeParse(name || placeholder);
  return (
    <form
      className="sub"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success) void run(() => controller.createVillage(parsed.data, isPublic));
      }}
    >
      <label className="field">
        <span>Village name</span>
        <input value={name} maxLength={VILLAGE_NAME_MAX} placeholder={placeholder} onChange={(e) => setName(e.target.value)} enterKeyHint="go" />
        {!parsed.success && name && (
          <small className="hint warn">
            {VILLAGE_NAME_MIN}–{VILLAGE_NAME_MAX} characters
          </small>
        )}
      </label>
      <label className="toggle">
        <input type="checkbox" checked={isPublic} onChange={(e) => setPublic(e.target.checked)} />
        <span className="toggle-ui" />
        <span>Public — others can visit and send gifts</span>
      </label>
      <button className="btn primary big" disabled={busy || !parsed.success}>
        {busy ? <Spinner /> : 'Build my village'}
      </button>
      <p className="fine">Invite 1–3 friends with your code: villages hold 2–4 players.</p>
    </form>
  );
}

function JoinVillage({ initial }: { initial: string }) {
  const [code, setCode] = useState(initial.toUpperCase());
  const { busy, run } = useAction();
  const parsed = InviteCodeSchema.safeParse(code);
  return (
    <form
      className="sub"
      onSubmit={(e) => {
        e.preventDefault();
        if (parsed.success) void run(() => controller.joinVillage(parsed.data));
      }}
    >
      <label className="field">
        <span>Invite code</span>
        <input
          className="code-input"
          value={code}
          maxLength={9}
          placeholder="ABC123"
          autoCapitalize="characters"
          autoComplete="off"
          spellCheck={false}
          onChange={(e) => setCode(e.target.value.toUpperCase())}
          enterKeyHint="go"
        />
      </label>
      <button className="btn primary big" disabled={busy || !parsed.success}>
        {busy ? <Spinner /> : 'Join village'}
      </button>
    </form>
  );
}

export function ExploreList({ compact = false }: { compact?: boolean }) {
  const [list, setList] = useState<LeaderboardEntry[] | null>(null);
  const [err, setErr] = useState<string | null>(null);
  const mine = useGame((s) => s.profile?.villageId);
  const here = useGame((s) => s.room?.roomId);
  useEffect(() => {
    let alive = true;
    controller.api
      .directory()
      .then((r) => alive && setList(r.villages.filter((v) => v.isPublic)))
      .catch((e) => alive && setErr(e instanceof Error ? e.message : 'Could not load villages'));
    return () => {
      alive = false;
    };
  }, []);
  if (err) return <p className="hint warn">{err}</p>;
  if (!list)
    return (
      <p className="hint">
        <Spinner /> Looking for villages…
      </p>
    );
  if (list.length === 0) return <p className="hint">No public villages yet — be the first!</p>;
  return (
    <ul className={`village-list ${compact ? 'compact' : ''}`}>
      {list.map((v) => (
        <li key={v.villageId}>
          <span className="rank">#{v.rank}</span>
          <div className="vl-main">
            <strong>{v.name}</strong>
            <small>
              {v.memberCount} villagers · {v.ornamentCount}/12 ornaments · {v.score} pts
            </small>
          </div>
          {v.villageId === mine ? (
            <span className="chip">Yours</span>
          ) : here === `village:${v.villageId}` ? (
            <span className="chip">Here</span>
          ) : (
            <button className="btn small" onClick={() => controller.visitVillage(v.villageId)}>
              Visit
            </button>
          )}
        </li>
      ))}
    </ul>
  );
}

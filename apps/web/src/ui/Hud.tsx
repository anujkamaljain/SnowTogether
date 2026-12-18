import { useState } from 'react';
import { EMOTE_IDS, EMOTES } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { AvatarBadge } from './common';

const PROMPTS = {
  tree: { icon: '🎄', label: 'Decorate the tree' },
  portal: { icon: '🌀', label: 'Festival Arena' },
  kiosk: { icon: '🎁', label: 'Gift Kiosk' },
} as const;

export function Hud() {
  const room = useGame((s) => s.room);
  const village = useGame((s) => s.village);
  const profile = useGame((s) => s.profile);
  const online = useGame((s) => s.online);
  const prompt = useGame((s) => s.prompt);
  const panel = useGame((s) => s.panel);
  const isTouch = useGame((s) => s.isTouch);
  const socket = useGame((s) => s.socket);
  const [emotesOpen, setEmotesOpen] = useState(false);
  if (!room) return null;
  const visiting = room.kind === 'village' && room.role === 'visitor';
  const onlineIds = Object.keys(online);

  return (
    <div className="hud">
      {room.kind === 'village' && village && (
        <div className="hud-tl glass chip-card">
          <div className="vc-name">
            <span>{visiting ? '🧭' : '🏡'}</span>
            <strong>{village.name}</strong>
          </div>
          <div className="vc-stats">
            <span title="Season points">🏆 {village.score}</span>
            <span title="Ornaments on the tree">🎄 {village.ornamentCount}/12</span>
            <span title="Players here">👥 {onlineIds.length}</span>
          </div>
          <div className="vc-faces">
            {onlineIds.slice(0, 8).map((id) => (
              <span key={id} className="face" title={online[id]!.name}>
                <AvatarBadge id={online[id]!.avatar} size={26} />
              </span>
            ))}
          </div>
          {visiting && (
            <button className="btn small gold" onClick={() => controller.goHome()}>
              {profile?.villageId ? 'Go home' : 'Back to menu'}
            </button>
          )}
        </div>
      )}

      <div className="hud-tr">
        <button className="icon-btn glass" title="Leaderboard" aria-label="Leaderboard" onClick={() => controller.openPanel('leaderboard')}>
          🏆
        </button>
        {room.kind === 'village' && (
          <button className="icon-btn glass" title="Explore villages" aria-label="Explore villages" onClick={() => controller.openPanel('explore')}>
            🧭
          </button>
        )}
        {room.kind === 'village' && !visiting && (
          <button className="icon-btn glass" title="Invite friends" aria-label="Invite friends" onClick={() => controller.openPanel('invite')}>
            ✉️
          </button>
        )}
        <button className="icon-btn glass" title="Help" aria-label="Help" onClick={() => controller.openPanel('help')}>
          ❔
        </button>
        <button className="icon-btn glass" title="Settings" aria-label="Settings" onClick={() => controller.openPanel('settings')}>
          ⚙️
        </button>
      </div>

      {socket !== 'online' && socket !== 'kicked' && (
        <div className="net-pill glass" role="status">
          <span className="dot" /> {socket === 'connecting' ? 'Connecting…' : 'Reconnecting…'}
        </div>
      )}

      {prompt && !panel && room.kind === 'village' && (
        <button className="prompt-btn glass" onClick={() => controller.interact()}>
          <span className="pi">{PROMPTS[prompt].icon}</span>
          <span>{prompt === 'tree' && visiting ? 'Admire the tree' : PROMPTS[prompt].label}</span>
          {!isTouch && <kbd>E</kbd>}
        </button>
      )}

      <div className={`emote-dock ${emotesOpen ? 'open' : ''}`}>
        {emotesOpen && (
          <div className="emote-grid glass">
            {EMOTE_IDS.map((e) => (
              <button
                key={e}
                className="emote-btn"
                title={`${EMOTES[e].label} (${EMOTES[e].key})`}
                onClick={() => {
                  controller.emote(e);
                  if (isTouch) setEmotesOpen(false);
                }}
              >
                <span>{EMOTES[e].emoji}</span>
                {!isTouch && <kbd>{EMOTES[e].key}</kbd>}
              </button>
            ))}
          </div>
        )}
        <button className="icon-btn glass big" aria-label="Emotes" onClick={() => setEmotesOpen((x) => !x)}>
          {emotesOpen ? '✕' : '😊'}
        </button>
      </div>

      {isTouch && <div className="touch-hint">Drag left side to move · right side to look</div>}
    </div>
  );
}

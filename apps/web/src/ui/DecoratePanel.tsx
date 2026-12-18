import { ORNAMENTS, ORNAMENT_BY_ID } from '@snowtogether/shared';
import type { SlotState } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { OrnamentIcon, Panel, Spinner } from './common';

// Slots are laid out bottom→top in 4 levels of 3 (see the tree art module).
const LEVELS = [3, 2, 1, 0];

export function DecoratePanel() {
  const village = useGame((s) => s.village);
  const room = useGame((s) => s.room);
  const selected = useGame((s) => s.selectedSlot);
  const pending = useGame((s) => s.pendingSlot);
  const me = useGame((s) => s.profile?.playerId);
  if (!village || !room) return null;
  const member = room.role === 'member';
  const isOwner = village.ownerId === me;
  const slot: SlotState | null = selected !== null ? (village.slots[selected] ?? null) : null;
  const mine = slot?.ownerId === me;
  const canPlace = member && slot !== null && (slot.itemId === null || mine);

  return (
    <Panel title="Decorate the tree" icon="🎄" className="decorate-panel">
      <p className="lede">
        {member ? (
          <>
            Tap a spot, then pick an ornament. Everyone sees it instantly — and it stays forever.{' '}
            <strong>{village.ornamentCount}/12</strong> hung so far.
          </>
        ) : (
          <>You're visiting — only villagers can decorate. Send them a gift from the kiosk instead! 🎁</>
        )}
      </p>
      <div className="slot-tree">
        {LEVELS.map((lvl) => (
          <div key={lvl} className={`slot-row lvl${lvl}`}>
            {[0, 1, 2].map((k) => {
              const id = lvl * 3 + k;
              const s = village.slots[id]!;
              return (
                <button
                  key={id}
                  className={`slot ${selected === id ? 'on' : ''} ${s.itemId ? 'filled' : ''} ${s.ownerId === me ? 'mine' : ''}`}
                  onClick={() => controller.selectSlot(selected === id ? null : id)}
                  aria-label={`Slot ${id + 1}${s.itemId ? `: ${ORNAMENT_BY_ID[s.itemId].name} by ${s.ownerName ?? 'someone'}` : ': empty'}`}
                >
                  {pending === id ? <Spinner /> : s.itemId ? <OrnamentIcon id={s.itemId} size={40} /> : <span className="plus">+</span>}
                  {s.itemId && <small>{s.ownerId === me ? 'you' : s.ownerName}</small>}
                </button>
              );
            })}
          </div>
        ))}
        <div className="slot-trunk" />
      </div>

      {slot && (
        <div className="slot-detail">
          {slot.itemId ? (
            <p>
              <strong>{ORNAMENT_BY_ID[slot.itemId].name}</strong> hung by {mine ? 'you' : (slot.ownerName ?? 'a villager')}
            </p>
          ) : (
            <p>An empty branch — make it sparkle!</p>
          )}
          {canPlace && (
            <div className="orn-grid">
              {ORNAMENTS.map((o) => (
                <button
                  key={o.id}
                  className={`orn ${slot.itemId === o.id ? 'on' : ''}`}
                  disabled={pending !== null}
                  onClick={() => controller.decorate(slot.slotId, o.id)}
                  title={o.name}
                >
                  <OrnamentIcon id={o.id} size={46} />
                  <span>{o.name}</span>
                </button>
              ))}
            </div>
          )}
          <div className="row gap">
            {member && mine && slot.itemId && (
              <button className="btn ghost" disabled={pending !== null} onClick={() => controller.decorate(slot.slotId, null)}>
                Take mine down
              </button>
            )}
            {isOwner && slot.itemId && !mine && (
              <button className="btn ghost danger" onClick={() => controller.resetSlot(slot.slotId)}>
                Reset this slot (owner)
              </button>
            )}
          </div>
          {member && !canPlace && slot.itemId && !mine && <p className="hint">This spot belongs to {slot.ownerName ?? 'another villager'}.</p>}
        </div>
      )}
      {!slot && member && <p className="hint center">Pick a glowing hook on the tree or a slot above.</p>}
    </Panel>
  );
}

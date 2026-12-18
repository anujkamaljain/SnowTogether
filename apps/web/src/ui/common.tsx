import { useEffect, useState } from 'react';
import type { CSSProperties, ReactNode } from 'react';
import { AVATAR_BY_ID, ORNAMENT_BY_ID } from '@snowtogether/shared';
import type { AvatarId, OrnamentId } from '@snowtogether/shared';
import { controller } from '../game/Controller';
import { useGame } from '../state/store';

export function Panel({
  title,
  icon,
  children,
  onClose,
  className = '',
  footer,
}: {
  title: string;
  icon?: string;
  children: ReactNode;
  onClose?: () => void;
  className?: string;
  footer?: ReactNode;
}) {
  return (
    <section className={`panel glass ${className}`} role="dialog" aria-label={title}>
      <header className="panel-head">
        <h2>
          {icon && <span className="panel-icon">{icon}</span>}
          {title}
        </h2>
        <button className="icon-btn close" aria-label="Close" onClick={onClose ?? (() => controller.closePanel())}>
          ✕
        </button>
      </header>
      <div className="panel-body">{children}</div>
      {footer && <footer className="panel-foot">{footer}</footer>}
    </section>
  );
}

export function AvatarBadge({ id, size = 44, ring }: { id: AvatarId; size?: number; ring?: string }) {
  const a = AVATAR_BY_ID[id] ?? AVATAR_BY_ID.cocoa;
  const style = {
    width: size,
    height: size,
    '--parka': a.parka,
    '--trim': a.trim,
    '--skin': a.skin,
    '--hat': a.hatColor,
    '--scarf': a.scarf,
    '--hair': a.hair,
    '--ring': ring ?? 'transparent',
  } as CSSProperties;
  return (
    <span className="avatar-badge" style={style} aria-hidden>
      <span className="ab-body" />
      <span className="ab-scarf" />
      <span className="ab-head">
        <span className="ab-eyes" />
      </span>
      <span className={`ab-hat ab-${a.hat}`} />
    </span>
  );
}

export function OrnamentIcon({ id, size = 48 }: { id: OrnamentId; size?: number }) {
  const icon = useGame((s) => s.ornamentIcons[id]);
  const def = ORNAMENT_BY_ID[id];
  if (icon) return <img className="orn-icon" src={icon} width={size} height={size} alt={def.name} draggable={false} />;
  return (
    <span className="orn-icon emoji" style={{ fontSize: size * 0.62, width: size, height: size }} aria-label={def.name}>
      {def.emoji}
    </span>
  );
}

export function formatClock(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

export function useNow(intervalMs = 1000): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const t = window.setInterval(() => setNow(Date.now()), intervalMs);
    return () => clearInterval(t);
  }, [intervalMs]);
  return now;
}

/** Wrap an async action: busy flag + error toast. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const run = async (fn: () => Promise<unknown>) => {
    if (busy) return;
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      useGame.getState().toast(e instanceof Error ? e.message : 'Something went wrong', 'error');
    } finally {
      setBusy(false);
    }
  };
  return { busy, run };
}

export function Spinner() {
  return <span className="spinner" aria-hidden>❄</span>;
}

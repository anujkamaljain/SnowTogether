import { controller } from '../game/Controller';
import { useGame } from '../state/store';
import { Spinner } from './common';

export function LoadingScreen() {
  const text = useGame((s) => s.loadingText);
  return (
    <div className="loading">
      <div className="loading-snow" aria-hidden>
        {Array.from({ length: 28 }, (_, i) => (
          <i key={i} style={{ left: `${(i * 37) % 100}%`, animationDelay: `${(i * 0.37) % 6}s`, animationDuration: `${6 + (i % 5)}s` }} />
        ))}
      </div>
      <div className="loading-inner">
        <div className="logo">
          <span className="logo-snow spin">❄</span>
          <h1>
            Snow<span>Together</span>
          </h1>
        </div>
        <p>{text}</p>
      </div>
    </div>
  );
}

export function FatalScreen() {
  const text = useGame((s) => s.loadingText);
  return (
    <div className="loading fatal">
      <div className="loading-inner">
        <div className="logo">
          <span className="logo-snow">☃</span>
          <h1>Oh, snow!</h1>
        </div>
        <p>{text}</p>
        <button className="btn primary" onClick={() => location.reload()}>
          Try again
        </button>
      </div>
    </div>
  );
}

export function Toasts() {
  const toasts = useGame((s) => s.toasts);
  const dismiss = useGame((s) => s.dismissToast);
  return (
    <div className="toasts" aria-live="polite">
      {toasts.map((t) => (
        <button key={t.id} className={`toast glass ${t.tone}`} onClick={() => dismiss(t.id)}>
          {t.icon && <span className="ti">{t.icon}</span>}
          <span>{t.text}</span>
        </button>
      ))}
    </div>
  );
}

export function TravelVeil() {
  const traveling = useGame((s) => s.traveling);
  return (
    <div className={`travel-veil ${traveling ? 'on' : ''}`} aria-hidden={!traveling}>
      {traveling && (
        <div className="travel-note">
          <Spinner /> Trudging through the snow…
        </div>
      )}
    </div>
  );
}

export function KickedOverlay() {
  const socket = useGame((s) => s.socket);
  if (socket !== 'kicked') return null;
  return (
    <div className="modal-wrap">
      <div className="modal glass">
        <h2>☃ Playing somewhere else?</h2>
        <p>You opened SnowTogether in another tab or device, so this one was paused.</p>
        <button
          className="btn primary big"
          onClick={() => {
            void controller.reclaim();
          }}
        >
          Play here instead
        </button>
      </div>
    </div>
  );
}

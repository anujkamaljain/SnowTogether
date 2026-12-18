import { useEffect, useRef } from 'react';
import { controller } from './game/Controller';
import { useGame } from './state/store';
import { ArenaHud } from './ui/ArenaHud';
import { ArenaPanel } from './ui/ArenaPanel';
import { DecoratePanel } from './ui/DecoratePanel';
import { Hud } from './ui/Hud';
import { Landing } from './ui/Landing';
import { FatalScreen, KickedOverlay, LoadingScreen, Toasts, TravelVeil } from './ui/Overlays';
import { PanelHost } from './ui/Panels';

export function App() {
  const stageRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const phase = useGame((s) => s.phase);
  const panel = useGame((s) => s.panel);
  const roomKind = useGame((s) => s.room?.kind);

  useEffect(() => {
    if (stageRef.current && canvasRef.current) void controller.boot(stageRef.current, canvasRef.current);
  }, []);

  return (
    <div className={`app phase-${phase} ${panel ? 'has-panel' : ''}`}>
      <div className="stage" ref={stageRef}>
        <canvas ref={canvasRef} className="gl" />
      </div>
      {phase === 'boot' && <LoadingScreen />}
      {phase === 'fatal' && <FatalScreen />}
      {phase === 'landing' && <Landing />}
      {phase === 'world' && (
        <>
          <Hud />
          {roomKind === 'arena' && <ArenaHud />}
        </>
      )}
      {phase === 'world' && panel === 'decorate' && <DecoratePanel />}
      {phase === 'world' && panel === 'arena' && <ArenaPanel />}
      {(phase === 'world' || phase === 'landing') && <PanelHost />}
      <TravelVeil />
      <KickedOverlay />
      <Toasts />
    </div>
  );
}

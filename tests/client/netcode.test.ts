import { describe, expect, it } from 'vitest';
import {
  MOVE_BUDGET_INITIAL_M,
  MOVE_BUDGET_MAX_M,
  PLAYER_RADIUS,
  PLAYER_RUN_SPEED,
  MOVE_SPEED_TOLERANCE,
  SERVER_COLLISION_MARGIN,
  VILLAGE_MAP,
  distance,
  insidePlay,
  segmentWalkable,
} from '@snowtogether/shared';
import type { MoveAction } from '@snowtogether/shared';
import { InterpBuffer } from '../../apps/web/src/game/Interp';
import type { Pose } from '../../apps/web/src/game/Interp';
import { LocalPlayer } from '../../apps/web/src/game/LocalPlayer';

const pose = (x: number, z: number, dir = 0): Pose => ({ x, z, dir, anim: 'run' });

describe('InterpBuffer', () => {
  it('interpolates between server samples', () => {
    const b = new InterpBuffer();
    b.reset(1000, pose(0, 0));
    b.push(1200, pose(2, 0));
    const out = pose(0, 0);
    b.sample(1100, out);
    expect(out.x).toBeCloseTo(1, 5);
  });

  it('takes the short way round when interpolating headings', () => {
    const b = new InterpBuffer();
    b.reset(0, pose(0, 0, Math.PI - 0.1));
    b.push(100, pose(0, 0, -Math.PI + 0.1));
    const out = pose(0, 0);
    b.sample(50, out);
    expect(Math.abs(Math.abs(out.dir) - Math.PI)).toBeLessThan(0.01);
  });

  it('extrapolates briefly when packets are late, then holds', () => {
    const b = new InterpBuffer();
    b.reset(0, pose(0, 0));
    b.push(200, pose(1, 0));
    const out = pose(0, 0);
    b.sample(300, out);
    expect(out.x).toBeGreaterThan(1);
    b.sample(5000, out);
    expect(out.x).toBeLessThan(1 + (1 / 200) * 160 + 1e-6);
  });

  it('keeps sample times monotonic', () => {
    const b = new InterpBuffer();
    b.reset(500, pose(0, 0));
    b.push(400, pose(1, 0));
    const out = pose(0, 0);
    expect(b.sample(600, out)).toBe(true);
    expect(Number.isFinite(out.x)).toBe(true);
  });

  it('drops an update that arrives after a newer one', () => {
    const b = new InterpBuffer();
    b.reset(0, pose(0, 0));
    b.push(200, pose(1, 0));
    b.push(400, pose(2, 0));
    b.push(300, pose(9, 0)); // overtaken in transit
    const out = pose(0, 0);
    b.sample(350, out);
    expect(out.x).toBeCloseTo(1.75, 5);
  });

  it('renders far enough behind to cover update spacing and lateness, adapting gently', () => {
    const b = new InterpBuffer();
    b.reset(0, pose(0, 0));
    // Updates every 200 ms that arrive 150 ± 30 ms after they were sampled.
    for (let i = 1; i <= 40; i++) b.push(i * 200, pose(i, 0), i * 200 + 150 + (i % 2 ? 30 : -30));
    const target = b.targetDelay();
    expect(target).toBeGreaterThan(200 + 150);
    expect(target).toBeLessThan(200 + 150 + 120);
    const now = 8000;
    const before = now - b.renderTime(now, 16);
    expect(before).toBeCloseTo(target, 6);
    // Updates suddenly arrive much later: the delay grows, but by only 10% of each frame, so the playhead never jumps.
    for (let i = 41; i <= 45; i++) b.push(i * 200, pose(i, 0), i * 200 + 450);
    expect(b.targetDelay()).toBeGreaterThan(before + 20);
    const after = now + 16 - b.renderTime(now + 16, 16);
    expect(after - before).toBeCloseTo(1.6, 6);
  });
});

describe('LocalPlayer prediction', () => {
  const basis = { fx: 0, fz: -1, rx: 1, rz: 0 }; // camera looking north

  it('never outruns the server speed budget and never sends invalid moves', () => {
    const p = new LocalPlayer();
    const spawn = VILLAGE_MAP.spawns[0]!;
    p.place('village:v_test1234', VILLAGE_MAP, spawn.x, spawn.z, spawn.dir);
    const sent: MoveAction[] = [];
    let t = 0;
    // Server-side mirror of checkMove's budget.
    let budget = MOVE_BUDGET_INITIAL_M;
    let last = { x: spawn.x, z: spawn.z, t: 0 };
    for (let frame = 0; frame < 60 * 12; frame++) {
      const dt = 1 / 60;
      t += dt * 1000;
      // Run north, then swerve east/west to slide along obstacles.
      const mx = Math.sin(frame / 90);
      p.update(dt, mx, 1, false, basis);
      p.maybeSend(t + 1e6, (a) => {
        const elapsed = (t - last.t) / 1000;
        budget = Math.min(MOVE_BUDGET_MAX_M, budget + PLAYER_RUN_SPEED * MOVE_SPEED_TOLERANCE * elapsed);
        const d = distance(last.x, last.z, a.x, a.z);
        expect(d).toBeLessThanOrEqual(budget + 0.05);
        const r = PLAYER_RADIUS - SERVER_COLLISION_MARGIN;
        expect(insidePlay(VILLAGE_MAP.play, a.x, a.z, r)).toBe(true);
        expect(segmentWalkable(VILLAGE_MAP, last.x, last.z, a.x, a.z, r)).toBe(true);
        budget -= d;
        last = { x: a.x, z: a.z, t };
        sent.push(a);
      });
    }
    expect(sent.length).toBeGreaterThan(10);
    for (let i = 1; i < sent.length; i++) expect(sent[i]!.seq).toBeGreaterThan(sent[i - 1]!.seq);
  });

  it('rate-limits uploads to 5 Hz and stays quiet when idle', () => {
    const p = new LocalPlayer();
    p.place('village:v_test1234', VILLAGE_MAP, 0, 12, Math.PI);
    let n = 0;
    const now0 = performance.now() + 1000;
    for (let i = 0; i < 60; i++) {
      p.update(1 / 60, 0, 0, false, basis);
      p.maybeSend(now0 + i * (1000 / 60), () => n++);
    }
    expect(n).toBe(0);
    for (let i = 0; i < 60; i++) {
      p.update(1 / 60, 0, 1, false, basis);
      p.maybeSend(now0 + 1000 + i * (1000 / 60), () => n++);
    }
    expect(n).toBeGreaterThanOrEqual(4);
    expect(n).toBeLessThanOrEqual(6);
  });

  it('snaps back to the server position on rejection', () => {
    const p = new LocalPlayer();
    p.place('village:v_test1234', VILLAGE_MAP, 0, 12, 0);
    p.update(0.1, 0, 1, false, basis);
    p.snap(1, 11, 0.5);
    expect([p.x, p.z, p.dir]).toEqual([1, 11, 0.5]);
    expect(p.vx).toBe(0);
  });
});

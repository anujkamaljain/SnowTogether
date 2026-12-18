import { describe, expect, it } from 'vitest';
import { ResolutionGovernor } from '../../apps/web/src/game/ResolutionGovernor';

const VSYNC_MS = 1000 / 60;

/** Frame model: given the current pixel ratio, how long the frame takes and how much of it is CPU. */
type Model = (ratio: number) => { interval: number; cpu: number };

function harness(maxRatio = 2) {
  let changes = 0;
  let overBudget = 0;
  const g = new ResolutionGovernor(
    () => {
      changes++;
    },
    () => {
      overBudget++;
    },
  );
  let now = 0;
  g.reset(maxRatio, now);
  let lowMs = 0;
  return {
    g,
    get changes() {
      return changes;
    },
    get overBudget() {
      return overBudget;
    },
    /** Total simulated time spent below the maximum ratio. */
    get lowMs() {
      return lowMs;
    },
    run(model: Model, seconds: number) {
      const end = now + seconds * 1000;
      while (now < end) {
        const { interval, cpu } = model(g.ratio);
        if (g.ratio < maxRatio - 0.01) lowMs += interval;
        now += interval;
        g.sample(interval, cpu, now);
      }
    },
  };
}

/** GPU cost proportional to pixel count, vsync-limited. */
const fillBound =
  (msAtRatio2: number): Model =>
  (r) => ({ interval: Math.max(VSYNC_MS, msAtRatio2 * (r / 2) ** 2), cpu: 3 });

describe('ResolutionGovernor', () => {
  it('lowers the resolution while the GPU is fill-bound, then settles in budget', () => {
    const h = harness();
    h.run(fillBound(30), 30);
    expect(h.g.ratio).toBeLessThan(1.75);
    expect(h.g.ratio).toBeGreaterThan(1.3);
    expect(h.g.fps).toBeGreaterThanOrEqual(48);
    expect(h.overBudget).toBe(0);
  });

  it('never trades resolution away on a 30 Hz capped display (e.g. iOS Low Power Mode)', () => {
    const h = harness();
    h.run(() => ({ interval: 1000 / 30, cpu: 4 }), 180);
    expect(h.g.ratio).toBe(2);
    expect(h.overBudget).toBe(0);
    // Probes back off exponentially: brief, and rarer over time.
    expect(h.changes).toBeLessThanOrEqual(10);
    expect(h.lowMs).toBeLessThan(180_000 * 0.05);
  });

  it('ignores a throttled (background or occluded) page', () => {
    const h = harness();
    h.run(() => ({ interval: 1000, cpu: 3 }), 240);
    expect(h.g.ratio).toBe(2);
    expect(h.changes).toBe(0);
    expect(h.overBudget).toBe(0);
  });

  it('asks for a lighter tier when the CPU is the bottleneck, keeping full resolution', () => {
    const h = harness();
    h.run(() => ({ interval: 28, cpu: 24 }), 10);
    expect(h.overBudget).toBeGreaterThanOrEqual(1);
    expect(h.g.ratio).toBe(2);
  });

  it('asks for a lighter tier once the GPU is still over budget at the resolution floor', () => {
    const h = harness();
    h.run(fillBound(100), 40);
    expect(h.g.ratio).toBeCloseTo(1, 5);
    expect(h.overBudget).toBeGreaterThanOrEqual(1);
  });

  it('climbs back to full resolution when the load goes away', () => {
    const h = harness();
    h.run(fillBound(30), 12);
    expect(h.g.ratio).toBeLessThan(2);
    h.run(() => ({ interval: VSYNC_MS, cpu: 3 }), 40);
    expect(h.g.ratio).toBe(2);
  });

  it('undoes an unfinished probe when the loop resumes after a pause', () => {
    const h = harness();
    h.run(fillBound(30), 1.6); // first window: probe drops the ratio
    expect(h.g.ratio).toBeLessThan(2);
    h.g.resume(10_000);
    expect(h.g.ratio).toBe(2);
  });
});

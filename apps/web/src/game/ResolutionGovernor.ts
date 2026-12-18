/**
 * Dynamic-resolution governor (pure logic, unit-tested).
 *
 * A long frame interval can mean a GPU that can't keep up, but also a browser
 * that caps or throttles requestAnimationFrame: iOS Low Power Mode runs at
 * 30 Hz, and occluded or background windows drop to ~1 Hz. Lowering the
 * resolution only helps the first case, so every drop is a probe: if the next
 * measurement window isn't clearly faster, the drop is undone and further drops
 * back off exponentially. When fewer pixels can't help any more (the floor was
 * reached through drops that helped, or the CPU is the bottleneck), the
 * governor asks for a lighter quality tier instead.
 */

/** Medians slower than this (ms) are over budget (~48 fps). */
export const SLOW_MS = 1000 / 48;
/** Medians faster than this leave room to raise the resolution (~57 fps). */
export const FAST_MS = 1000 / 57;
/** Medians above this mean the browser is throttling the page. */
export const THROTTLED_MS = 150;
/** A measurement window lasts at least this long (ms) and this many frames. */
export const WINDOW_MS = 1500;
export const WINDOW_FRAMES = 40;

const STEP_DOWN = 0.15;
const STEP_UP = 0.1;
const HOLD_START_MS = 8_000;
const HOLD_MAX_MS = 120_000;
const CALM_MS = 10_000;

export class ResolutionGovernor {
  /** Current pixel ratio. */
  ratio = 1;
  /** Median frame rate of the last window. */
  fps = 60;
  /** Median CPU time per frame (ms) of the last window. */
  cpuMs = 0;
  private max = 1;
  private min = 0.6;
  private intervals: number[] = [];
  private cpuTimes: number[] = [];
  private lastCheck = 0;
  private probe: { from: number; before: number } | null = null;
  private holdUntil = 0;
  private holdMs = HOLD_START_MS;
  private calmUntil = 0;
  private strained = 0;

  constructor(
    private readonly apply: (ratio: number) => void,
    private readonly overBudget: () => void,
  ) {}

  /** New limits (e.g. a quality change): start again at the top. */
  reset(maxRatio: number, now: number): void {
    this.max = maxRatio;
    this.min = Math.min(maxRatio, Math.max(0.6, maxRatio * 0.5));
    this.ratio = maxRatio;
    this.intervals = [];
    this.cpuTimes = [];
    this.probe = null;
    this.holdUntil = 0;
    this.holdMs = HOLD_START_MS;
    this.calmUntil = 0;
    this.strained = 0;
    this.lastCheck = now;
  }

  /** The loop paused (hidden tab etc.): drop partial measurements and any open probe. */
  resume(now: number): void {
    if (this.probe) this.set(this.probe.from);
    this.probe = null;
    this.intervals = [];
    this.cpuTimes = [];
    this.lastCheck = now;
  }

  /** Feed one frame: time since the previous frame, and CPU time spent in it. */
  sample(intervalMs: number, cpuMs: number, now: number): void {
    this.intervals.push(intervalMs);
    this.cpuTimes.push(cpuMs);
    if (now - this.lastCheck < WINDOW_MS || this.intervals.length < WINDOW_FRAMES) return;
    this.lastCheck = now;
    const med = median(this.intervals);
    this.cpuMs = median(this.cpuTimes);
    this.intervals = [];
    this.cpuTimes = [];
    this.fps = Math.round(1000 / Math.max(1, med));

    if (med > THROTTLED_MS) {
      // Throttled or backgrounded: nothing to learn here.
      if (this.probe) this.set(this.probe.from);
      this.probe = null;
      return;
    }

    if (this.probe) {
      const { from, before } = this.probe;
      this.probe = null;
      if (med > before * 0.9) {
        // Fewer pixels didn't help (capped refresh, or not fill-bound): undo, back off.
        this.set(from);
        this.holdUntil = now + this.holdMs;
        this.holdMs = Math.min(this.holdMs * 2, HOLD_MAX_MS);
        return;
      }
      // It helped; don't creep straight back up.
      this.holdMs = HOLD_START_MS;
      this.calmUntil = now + CALM_MS;
    }

    if (med <= SLOW_MS) {
      this.strained = 0;
      if (med < FAST_MS && this.ratio < this.max - 0.01 && now >= this.calmUntil) {
        this.set(Math.min(this.max, this.ratio + STEP_UP));
      }
      return;
    }

    const atFloor = this.ratio <= this.min + 0.01;
    if (!atFloor && now >= this.holdUntil) {
      this.probe = { from: this.ratio, before: med };
      this.set(Math.max(this.min, this.ratio - STEP_DOWN));
      return;
    }
    // Resolution can't help any further. At the floor (reached through drops
    // that helped) we're GPU-bound; with a busy CPU fewer pixels never help.
    // Either way a lighter tier will. A capped refresh with an idle CPU won't.
    if (atFloor || this.cpuMs > med * 0.6) {
      if (++this.strained >= 2) {
        this.strained = 0;
        this.overBudget();
      }
    }
  }

  private set(r: number): void {
    if (Math.abs(r - this.ratio) < 0.01) return;
    this.ratio = r;
    this.apply(r);
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  return s[s.length >> 1] ?? 0;
}

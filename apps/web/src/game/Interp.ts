import { MOVE_SEND_INTERVAL_MS } from '@snowtogether/shared';
import type { Anim } from '@snowtogether/shared';

export interface Pose {
  x: number;
  z: number;
  dir: number;
  anim: Anim;
}

interface Sample extends Pose {
  t: number;
}

/** Bounds for a remote player's render delay (ms). */
const MIN_DELAY_MS = 150;
const MAX_DELAY_MS = 700;
/** While the delay adapts, playback runs at most this much faster or slower than real time. */
const MAX_RATE_CHANGE = 0.1;
/** Past the newest sample, keep moving for at most this long, then hold. */
const MAX_EXTRAPOLATE_MS = 160;
/** Starting guesses until a player's own updates have been measured. */
const INITIAL_LATENESS_MS = 120;
const INITIAL_LATENESS_DEV_MS = 40;

export function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));

/**
 * Remote players are rendered slightly in the past and interpolated between
 * their updates, stamped with the sender's sample time. The delay adapts per
 * player: just long enough that the next update has usually arrived (their
 * update spacing + how late updates arrive + a margin for jitter), so motion
 * stays smooth without guessing ahead. If an update is late anyway, the
 * player keeps moving briefly, then holds.
 */
export class InterpBuffer {
  private samples: Sample[] = [];
  /** Smoothed spacing between this player's updates (ms). */
  private gap = MOVE_SEND_INTERVAL_MS;
  /** Smoothed lateness of updates on arrival, and its mean deviation (ms). */
  private lateMean = INITIAL_LATENESS_MS;
  private lateDev = INITIAL_LATENESS_DEV_MS;
  private measured = false;
  /** Current render delay (ms); negative until first used. */
  private delay = -1;

  /**
   * Adds an update. `t` is its sample time; `arrivedAt` is the receiver's
   * server-synced clock when it arrived (used to measure lateness).
   */
  push(t: number, pose: Pose, arrivedAt?: number): void {
    const s = this.samples;
    const last = s[s.length - 1];
    if (last) {
      if (t < last.t) {
        // Overtaken by a newer update: drop it. A lone join snapshot just moves back.
        if (s.length > 1) return;
        last.t = t - this.gap;
      }
      if (t === last.t) t += 1;
      const gap = t - last.t;
      if (s.length > 1 && gap < 1000) this.gap += (gap - this.gap) * 0.125;
    }
    if (arrivedAt !== undefined && Number.isFinite(arrivedAt)) {
      const late = Math.max(0, arrivedAt - t);
      if (!this.measured) {
        this.measured = true;
        this.lateMean = late;
        this.lateDev = Math.max(INITIAL_LATENESS_DEV_MS / 2, late / 4);
      } else {
        this.lateDev += (Math.abs(late - this.lateMean) - this.lateDev) * 0.125;
        this.lateMean += (late - this.lateMean) * 0.125;
      }
    }
    s.push({ t, ...pose });
    if (s.length > 24) s.shift();
  }

  reset(t: number, pose: Pose): void {
    this.samples = [{ t, ...pose }];
  }

  /** The delay this player needs: one update gap, plus lateness, plus a jitter margin. */
  targetDelay(): number {
    return clamp(this.gap + this.lateMean + 2 * this.lateDev + 20, MIN_DELAY_MS, MAX_DELAY_MS);
  }

  /**
   * The time to render this player at, given the server-synced `now`. The
   * delay eases toward targetDelay() so playback speed never visibly changes.
   */
  renderTime(now: number, dtMs: number): number {
    const target = this.targetDelay();
    if (this.delay < 0) this.delay = target;
    else {
      const step = Math.max(0, dtMs) * MAX_RATE_CHANGE;
      this.delay += clamp(target - this.delay, -step, step);
    }
    return now - this.delay;
  }

  sample(renderT: number, out: Pose): boolean {
    const s = this.samples;
    if (s.length === 0) return false;
    while (s.length > 2 && s[1]!.t < renderT - 1000) s.shift();
    if (renderT <= s[0]!.t || s.length === 1) {
      Object.assign(out, { x: s[0]!.x, z: s[0]!.z, dir: s[0]!.dir, anim: s[0]!.anim });
      return true;
    }
    for (let i = 0; i < s.length - 1; i++) {
      const a = s[i]!;
      const b = s[i + 1]!;
      if (renderT >= a.t && renderT <= b.t) {
        const k = (renderT - a.t) / Math.max(1, b.t - a.t);
        out.x = a.x + (b.x - a.x) * k;
        out.z = a.z + (b.z - a.z) * k;
        out.dir = lerpAngle(a.dir, b.dir, k);
        out.anim = k < 0.5 ? a.anim : b.anim;
        return true;
      }
    }
    // Past the newest sample: extrapolate briefly, then hold.
    const b = s[s.length - 1]!;
    const a = s[s.length - 2]!;
    const over = Math.min(renderT - b.t, MAX_EXTRAPOLATE_MS);
    const span = Math.max(1, b.t - a.t);
    const moving = b.anim !== 'idle';
    out.x = b.x + (moving ? ((b.x - a.x) / span) * over : 0);
    out.z = b.z + (moving ? ((b.z - a.z) / span) * over : 0);
    out.dir = b.dir;
    out.anim = b.anim;
    return true;
  }
}

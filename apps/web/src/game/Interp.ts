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

function lerpAngle(a: number, b: number, t: number): number {
  let d = (b - a) % (Math.PI * 2);
  if (d > Math.PI) d -= Math.PI * 2;
  if (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}

/**
 * Remote players are rendered INTERP_DELAY_MS in the past and interpolated
 * between accepted server samples (server timestamps), with a short
 * extrapolation window if packets are late.
 */
export class InterpBuffer {
  private samples: Sample[] = [];

  push(t: number, pose: Pose): void {
    const last = this.samples[this.samples.length - 1];
    if (last && t <= last.t) t = last.t + 1;
    this.samples.push({ t, ...pose });
    if (this.samples.length > 24) this.samples.shift();
  }

  reset(t: number, pose: Pose): void {
    this.samples = [{ t, ...pose }];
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
    const over = Math.min(renderT - b.t, 160);
    const span = Math.max(1, b.t - a.t);
    const moving = b.anim !== 'idle';
    out.x = b.x + (moving ? ((b.x - a.x) / span) * over : 0);
    out.z = b.z + (moving ? ((b.z - a.z) / span) * over : 0);
    out.dir = b.dir;
    out.anim = b.anim;
    return true;
  }
}

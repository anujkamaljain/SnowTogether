/**
 * Analytic 2D collision on the ground plane, shared by client (sliding
 * movement) and server (authoritative validation). The server validates with a
 * slightly smaller radius (SERVER_COLLISION_MARGIN) so a legal client move is
 * never rejected because of floating point differences.
 */
import type { BoxObstacle, CircleObstacle, MapBase, Obstacle, PlayArea } from './maps';

export interface Push {
  nx: number;
  nz: number;
  depth: number;
}

function circlePush(o: CircleObstacle, x: number, z: number, r: number): Push | null {
  const dx = x - o.x;
  const dz = z - o.z;
  const min = o.r + r;
  const d2 = dx * dx + dz * dz;
  if (d2 >= min * min) return null;
  const d = Math.sqrt(d2);
  if (d < 1e-6) return { nx: 0, nz: 1, depth: min };
  return { nx: dx / d, nz: dz / d, depth: min - d };
}

function boxPush(o: BoxObstacle, x: number, z: number, r: number): Push | null {
  const c = Math.cos(o.rot);
  const s = Math.sin(o.rot);
  const dx = x - o.x;
  const dz = z - o.z;
  // world → local (inverse of Three.js Y rotation)
  const lx = dx * c - dz * s;
  const lz = dx * s + dz * c;
  const cx = Math.max(-o.hw, Math.min(o.hw, lx));
  const cz = Math.max(-o.hd, Math.min(o.hd, lz));
  const ex = lx - cx;
  const ez = lz - cz;
  const d2 = ex * ex + ez * ez;
  let nlx: number;
  let nlz: number;
  let depth: number;
  if (d2 > 1e-12) {
    if (d2 >= r * r) return null;
    const d = Math.sqrt(d2);
    nlx = ex / d;
    nlz = ez / d;
    depth = r - d;
  } else {
    // centre inside the box: push out along the axis of least penetration
    const px = o.hw - Math.abs(lx);
    const pz = o.hd - Math.abs(lz);
    if (px < pz) {
      nlx = lx >= 0 ? 1 : -1;
      nlz = 0;
      depth = px + r;
    } else {
      nlx = 0;
      nlz = lz >= 0 ? 1 : -1;
      depth = pz + r;
    }
  }
  // local → world
  return { nx: nlx * c + nlz * s, nz: -nlx * s + nlz * c, depth };
}

export function obstaclePush(o: Obstacle, x: number, z: number, r: number): Push | null {
  return o.kind === 'circle' ? circlePush(o, x, z, r) : boxPush(o, x, z, r);
}

export function insidePlay(play: PlayArea, x: number, z: number, r: number): boolean {
  if (play.kind === 'circle') {
    const dx = x - play.x;
    const dz = z - play.z;
    const lim = play.r - r;
    return dx * dx + dz * dz <= lim * lim;
  }
  return x >= play.minX + r && x <= play.maxX - r && z >= play.minZ + r && z <= play.maxZ - r;
}

export function clampToPlay(play: PlayArea, x: number, z: number, r: number): { x: number; z: number } {
  if (play.kind === 'circle') {
    const dx = x - play.x;
    const dz = z - play.z;
    const lim = play.r - r;
    const d = Math.sqrt(dx * dx + dz * dz);
    if (d <= lim || d < 1e-6) return { x, z };
    return { x: play.x + (dx / d) * lim, z: play.z + (dz / d) * lim };
  }
  return {
    x: Math.max(play.minX + r, Math.min(play.maxX - r, x)),
    z: Math.max(play.minZ + r, Math.min(play.maxZ - r, z)),
  };
}

export function overlapsAny(map: MapBase, x: number, z: number, r: number): boolean {
  for (const o of map.obstacles) if (obstaclePush(o, x, z, r)) return true;
  return false;
}

export function isWalkable(map: MapBase, x: number, z: number, r: number): boolean {
  if (!Number.isFinite(x) || !Number.isFinite(z)) return false;
  return insidePlay(map.play, x, z, r) && !overlapsAny(map, x, z, r);
}

/** Samples the straight segment so nobody tunnels through a thin obstacle. */
export function segmentWalkable(map: MapBase, x0: number, z0: number, x1: number, z1: number, r: number, step = 0.35): boolean {
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.sqrt(dx * dx + dz * dz);
  const n = Math.max(1, Math.ceil(len / step));
  for (let i = 1; i <= n; i++) {
    const t = i / n;
    if (!isWalkable(map, x0 + dx * t, z0 + dz * t, r)) return false;
  }
  return true;
}

/**
 * Client-side movement resolution: move toward the target and slide along
 * obstacles by iteratively pushing the circle out of anything it overlaps.
 */
export function slideMove(map: MapBase, x0: number, z0: number, x1: number, z1: number, r: number): { x: number; z: number } {
  // Sub-step long moves so we never skip through thin colliders.
  const dx = x1 - x0;
  const dz = z1 - z0;
  const len = Math.sqrt(dx * dx + dz * dz);
  const steps = Math.max(1, Math.ceil(len / (r * 0.8)));
  let x = x0;
  let z = z0;
  for (let s = 1; s <= steps; s++) {
    x += dx / steps;
    z += dz / steps;
    for (let iter = 0; iter < 4; iter++) {
      let moved = false;
      for (const o of map.obstacles) {
        const p = obstaclePush(o, x, z, r);
        if (p) {
          x += p.nx * (p.depth + 1e-4);
          z += p.nz * (p.depth + 1e-4);
          moved = true;
        }
      }
      const c = clampToPlay(map.play, x, z, r);
      if (c.x !== x || c.z !== z) moved = true;
      x = c.x;
      z = c.z;
      if (!moved) break;
    }
  }
  return { x, z };
}

export function distance(ax: number, az: number, bx: number, bz: number): number {
  const dx = ax - bx;
  const dz = az - bz;
  return Math.sqrt(dx * dx + dz * dz);
}

/** Wrap an angle into (−π, π]. */
export function wrapAngle(a: number): number {
  let x = a % (Math.PI * 2);
  if (x <= -Math.PI) x += Math.PI * 2;
  else if (x > Math.PI) x -= Math.PI * 2;
  return x;
}

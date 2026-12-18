/**
 * Local player: client-side prediction with the same collision rules the
 * server validates against, 5 Hz position uploads with strictly increasing
 * sequence numbers, and reconciliation on MOVE_REJECTED.
 */
import {
  MOVE_SEND_INTERVAL_MS,
  PLAYER_RADIUS,
  PLAYER_RUN_SPEED,
  PLAYER_WALK_SPEED,
  VILLAGE_MAP,
  slideMove,
  wrapAngle,
} from '@snowtogether/shared';
import type { Anim, MapBase, MoveAction } from '@snowtogether/shared';

export class LocalPlayer {
  x = 0;
  z = 0;
  dir = 0;
  vx = 0;
  vz = 0;
  speed = 0;
  anim: Anim = 'idle';
  roomId: string | null = null;
  map: MapBase = VILLAGE_MAP;
  /** Movement disabled (countdown, panels, spectating). */
  frozen = false;
  private seq = 0;
  private lastSendAt = 0;
  private sent = { x: 0, z: 0, dir: 0, anim: 'idle' as Anim };

  place(roomId: string, map: MapBase, x: number, z: number, dir: number): void {
    this.roomId = roomId;
    this.map = map;
    this.x = x;
    this.z = z;
    this.dir = dir;
    this.vx = 0;
    this.vz = 0;
    this.speed = 0;
    this.anim = 'idle';
    this.sent = { x, z, dir, anim: 'idle' };
    this.lastSendAt = performance.now();
  }

  /** Server rejected a move: snap back to its authoritative position. */
  snap(x: number, z: number, dir: number): void {
    this.x = x;
    this.z = z;
    this.dir = dir;
    this.vx = 0;
    this.vz = 0;
    this.sent = { x, z, dir, anim: this.anim };
  }

  nextSeq(): number {
    this.seq += 1;
    return this.seq;
  }

  /**
   * @param mx strafe input (-1..1), my forward input (-1..1)
   * @param basis camera ground basis (forward fx/fz, right rx/rz)
   */
  update(dt: number, mx: number, my: number, walk: boolean, basis: { fx: number; fz: number; rx: number; rz: number }): void {
    let tx = 0;
    let tz = 0;
    const mag = Math.min(1, Math.hypot(mx, my));
    if (!this.frozen && mag > 0.01) {
      const wx = basis.rx * mx + basis.fx * my;
      const wz = basis.rz * mx + basis.fz * my;
      const wl = Math.hypot(wx, wz) || 1;
      const top = walk ? PLAYER_WALK_SPEED : PLAYER_RUN_SPEED;
      const sp = Math.min(PLAYER_RUN_SPEED, top * mag);
      tx = (wx / wl) * sp;
      tz = (wz / wl) * sp;
    }
    const k = 1 - Math.exp(-dt * (mag > 0.01 ? 11 : 14));
    this.vx += (tx - this.vx) * k;
    this.vz += (tz - this.vz) * k;
    if (Math.abs(this.vx) < 0.01 && Math.abs(this.vz) < 0.01 && tx === 0 && tz === 0) {
      this.vx = 0;
      this.vz = 0;
    }
    const ox = this.x;
    const oz = this.z;
    if (this.vx !== 0 || this.vz !== 0) {
      const r = slideMove(this.map, ox, oz, ox + this.vx * dt, oz + this.vz * dt, PLAYER_RADIUS);
      this.x = r.x;
      this.z = r.z;
    }
    const moved = Math.hypot(this.x - ox, this.z - oz);
    const inst = dt > 0 ? moved / dt : 0;
    this.speed += (inst - this.speed) * Math.min(1, dt * 12);
    if (inst < 0.05 && tx === 0 && tz === 0) this.speed *= Math.exp(-dt * 10);
    const want = Math.hypot(tx, tz);
    if (want > 0.2) {
      const target = Math.atan2(tx, tz);
      const d = wrapAngle(target - this.dir);
      this.dir = wrapAngle(this.dir + d * Math.min(1, dt * 14));
    }
    this.anim = this.speed < 0.35 ? 'idle' : this.speed < 3.6 ? 'walk' : 'run';
  }

  /** Upload position at ≤ 5 Hz when something meaningful changed. */
  maybeSend(now: number, send: (a: MoveAction) => void): void {
    if (!this.roomId || now - this.lastSendAt < MOVE_SEND_INTERVAL_MS) return;
    const moved = Math.hypot(this.x - this.sent.x, this.z - this.sent.z);
    const turned = Math.abs(wrapAngle(this.dir - this.sent.dir));
    if (moved < 0.03 && turned < 0.25 && this.anim === this.sent.anim) return;
    this.lastSendAt = now;
    const a: MoveAction = {
      action: 'move',
      roomId: this.roomId,
      x: Math.round(this.x * 100) / 100,
      z: Math.round(this.z * 100) / 100,
      dir: Math.round(wrapAngle(this.dir) * 1000) / 1000,
      seq: this.nextSeq(),
      anim: this.anim,
    };
    this.sent = { x: a.x, z: a.z, dir: a.dir, anim: this.anim };
    send(a);
  }

  /** Current position stamped with a fresh seq (gift claims carry it). */
  stampPosition(): { x: number; z: number; dir: number; seq: number } {
    const p = {
      x: Math.round(this.x * 100) / 100,
      z: Math.round(this.z * 100) / 100,
      dir: Math.round(wrapAngle(this.dir) * 1000) / 1000,
      seq: this.nextSeq(),
    };
    this.sent = { x: p.x, z: p.z, dir: p.dir, anim: this.anim };
    this.lastSendAt = performance.now();
    return p;
  }
}

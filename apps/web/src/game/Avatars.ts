/** Avatar entities: 3D handles + name tags + remote interpolation. */
import * as THREE from 'three';
import { AVATAR_BY_ID, EMOTES } from '@snowtogether/shared';
import type { Anim, AvatarId, EmoteId } from '@snowtogether/shared';
import { createAvatar } from './art/actors';
import type { AvatarHandle } from './art/actors';
import type { QualitySettings } from './art/common';
import { InterpBuffer, lerpAngle } from './Interp';
import type { Pose } from './Interp';
import type { NameTags } from './NameTags';

/** Remote avatars ease toward their interpolated pose at these rates (1/s), hiding small corrections. */
const POSE_SMOOTHING = 16;
const TURN_SMOOTHING = 14;
/** A remote avatar this far from its interpolated pose jumps straight there (respawn, teleport). */
const SNAP_DISTANCE_M = 4;

export interface AvatarInit {
  playerId: string;
  name: string;
  avatar: AvatarId;
  x: number;
  z: number;
  dir: number;
  anim: Anim;
}

export interface AvatarEntity {
  id: string;
  name: string;
  avatarId: AvatarId;
  self: boolean;
  handle: AvatarHandle;
  interp: InterpBuffer;
  pose: Pose;
  speed: number;
  color: string | null;
  badge: string | undefined;
  spawnT: number;
}

export type FootstepFn = (e: AvatarEntity, side: 'L' | 'R', pos: THREE.Vector3) => void;

export class Avatars {
  private readonly list = new Map<string, AvatarEntity>();
  private readonly target: Pose = { x: 0, z: 0, dir: 0, anim: 'idle' };

  constructor(
    private readonly group: THREE.Group,
    private readonly tags: NameTags,
    private q: QualitySettings,
    private readonly onStep: FootstepFn,
  ) {}

  get size(): number {
    return this.list.size;
  }

  all(): IterableIterator<AvatarEntity> {
    return this.list.values();
  }

  get(id: string): AvatarEntity | undefined {
    return this.list.get(id);
  }

  private makeHandle(e: Pick<AvatarEntity, 'avatarId'>): AvatarHandle {
    const h = createAvatar(AVATAR_BY_ID[e.avatarId] ?? AVATAR_BY_ID.cocoa, this.q);
    return h;
  }

  add(p: AvatarInit, self: boolean, t: number, opts?: { color?: string | null; badge?: string }): AvatarEntity {
    this.remove(p.playerId, false);
    const handle = this.makeHandle({ avatarId: p.avatar });
    const pose: Pose = { x: p.x, z: p.z, dir: p.dir, anim: p.anim };
    const e: AvatarEntity = {
      id: p.playerId,
      name: p.name,
      avatarId: p.avatar,
      self,
      handle,
      interp: new InterpBuffer(),
      pose,
      speed: 0,
      color: opts?.color ?? null,
      badge: opts?.badge,
      spawnT: performance.now(),
    };
    e.interp.reset(t, pose);
    this.attach(e);
    this.list.set(e.id, e);
    return e;
  }

  private attach(e: AvatarEntity): void {
    const h = e.handle;
    h.object.position.set(e.pose.x, 0, e.pose.z);
    h.object.rotation.y = e.pose.dir;
    h.setTeamColor(e.color);
    h.onFootstep = (side, pos) => this.onStep(e, side, pos);
    this.group.add(h.object);
    this.tags.add(e.id, h.headAnchor, e.name, { color: e.color ?? undefined, badge: e.badge, self: e.self });
  }

  remove(id: string, _animate = true): void {
    const e = this.list.get(id);
    if (!e) return;
    this.group.remove(e.handle.object);
    e.handle.dispose?.();
    this.tags.remove(id);
    this.list.delete(id);
  }

  clear(): void {
    for (const id of [...this.list.keys()]) this.remove(id, false);
  }

  /** Rebuild every avatar mesh (quality change). */
  setQuality(q: QualitySettings): void {
    this.q = q;
    for (const e of this.list.values()) {
      this.group.remove(e.handle.object);
      e.handle.dispose?.();
      e.handle = this.makeHandle(e);
      this.attach(e);
    }
  }

  setIdentity(id: string, name: string, avatar: AvatarId): void {
    const e = this.list.get(id);
    if (!e) return;
    e.name = name;
    if (avatar !== e.avatarId) {
      e.avatarId = avatar;
      e.handle.setPreset(AVATAR_BY_ID[avatar] ?? AVATAR_BY_ID.cocoa);
    }
    this.tags.update(id, name, { color: e.color ?? undefined, badge: e.badge });
  }

  setTeam(id: string, color: string | null, badge?: string): void {
    const e = this.list.get(id);
    if (!e) return;
    e.color = color;
    e.badge = badge;
    e.handle.setTeamColor(color);
    this.tags.update(id, e.name, { color: color ?? undefined, badge });
  }

  /** A remote update: `t` is its sample time, `arrivedAt` the server-synced clock on arrival. */
  push(id: string, t: number, pose: Pose, arrivedAt?: number): void {
    this.list.get(id)?.interp.push(t, pose, arrivedAt);
  }

  emote(id: string, emote: EmoteId): void {
    const e = this.list.get(id);
    if (!e) return;
    e.handle.playEmote(emote);
    this.tags.bubble(id, EMOTES[emote].emoji);
  }

  celebrate(ids: Set<string> | null): void {
    for (const e of this.list.values()) e.handle.setCelebrating(ids ? ids.has(e.id) : false);
  }

  /** The local player is driven directly by the controller. */
  setLocal(id: string, x: number, z: number, dir: number, speed: number): void {
    const e = this.list.get(id);
    if (!e) return;
    e.pose.x = x;
    e.pose.z = z;
    e.pose.dir = dir;
    e.speed = speed;
  }

  /** `serverNow`: the server-synced clock; each remote avatar picks its own render delay. */
  update(dt: number, elapsed: number, serverNow: number): void {
    const now = performance.now();
    const target = this.target;
    for (const e of this.list.values()) {
      const o = e.handle.object;
      if (!e.self) {
        const px = e.pose.x;
        const pz = e.pose.z;
        e.interp.sample(e.interp.renderTime(serverNow, dt * 1000), target);
        if (Math.hypot(target.x - px, target.z - pz) > SNAP_DISTANCE_M) {
          e.pose.x = target.x;
          e.pose.z = target.z;
          e.pose.dir = target.dir;
        } else {
          const k = 1 - Math.exp(-dt * POSE_SMOOTHING);
          e.pose.x += (target.x - px) * k;
          e.pose.z += (target.z - pz) * k;
          e.pose.dir = lerpAngle(e.pose.dir, target.dir, 1 - Math.exp(-dt * TURN_SMOOTHING));
        }
        e.pose.anim = target.anim;
        const d = Math.hypot(e.pose.x - px, e.pose.z - pz);
        const inst = dt > 0 ? Math.min(9, d / dt) : 0;
        e.speed += (inst - e.speed) * Math.min(1, dt * 10);
        if (e.pose.anim === 'idle' && d < 0.002) e.speed *= Math.exp(-dt * 8);
      }
      o.position.x = e.pose.x;
      o.position.z = e.pose.z;
      o.rotation.y = e.pose.dir;
      const age = (now - e.spawnT) / 1000;
      const s = age < 0.45 ? 0.6 + 0.4 * easeOutBack(age / 0.45) : 1;
      o.scale.setScalar(s);
      e.handle.setMotion(e.speed);
      e.handle.update?.(dt, elapsed);
    }
  }
}

function easeOutBack(t: number): number {
  const c1 = 1.70158;
  const c3 = c1 + 1;
  return 1 + c3 * (t - 1) ** 3 + c1 * (t - 1) ** 2;
}

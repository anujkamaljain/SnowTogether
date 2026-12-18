import * as THREE from 'three';

const damp = (k: number, dt: number) => 1 - Math.exp(-k * dt);

/**
 * Third-person orbit camera. yaw = 0 places the camera south (+Z) of the
 * target looking north. Supports a "focus" override for cinematic framing
 * (decorating the tree, the festival finale, the landing screen).
 */
export class FollowCamera {
  yaw = 0;
  pitch = 0.42;
  distance = 9.5;
  minDistance = 4.5;
  maxDistance = 18;
  readonly target = new THREE.Vector3();
  private readonly look = new THREE.Vector3();
  private readonly desired = new THREE.Vector3();
  private focus: { point: THREE.Vector3; distance: number; pitch: number; yaw: number | null; spin: number } | null = null;
  private initialized = false;
  private effDist = 9.5;
  /** Returns true when the camera would sit inside solid scenery at (x, z). */
  collide: ((x: number, z: number) => boolean) | null = null;

  constructor(readonly camera: THREE.PerspectiveCamera) {}

  orbit(dx: number, dy: number): void {
    this.yaw -= dx * 0.0055;
    this.pitch = THREE.MathUtils.clamp(this.pitch + dy * 0.0042, 0.08, 1.25);
    if (this.focus && this.focus.yaw !== null) this.focus.yaw -= dx * 0.0055;
  }

  zoom(delta: number): void {
    this.distance = THREE.MathUtils.clamp(this.distance * (1 + delta), this.minDistance, this.maxDistance);
  }

  /** Ground-plane forward/right vectors for camera-relative movement. */
  basis(): { fx: number; fz: number; rx: number; rz: number } {
    const s = Math.sin(this.yaw);
    const c = Math.cos(this.yaw);
    return { fx: -s, fz: -c, rx: c, rz: -s };
  }

  setFocus(point: THREE.Vector3 | null, opts?: { distance?: number; pitch?: number; yaw?: number; spin?: number }): void {
    if (!point) {
      this.focus = null;
      return;
    }
    this.focus = {
      point: point.clone(),
      distance: opts?.distance ?? 14,
      pitch: opts?.pitch ?? 0.32,
      yaw: opts?.yaw ?? null,
      spin: opts?.spin ?? 0,
    };
  }

  get hasFocus(): boolean {
    return this.focus !== null;
  }

  /** Snap behind a heading (used after spawning). */
  snapBehind(x: number, z: number, dir: number): void {
    this.yaw = dir + Math.PI;
    this.target.set(x, 0, z);
    this.initialized = false;
  }

  update(dt: number, follow: THREE.Vector3): void {
    let yaw = this.yaw;
    let pitch = this.pitch;
    let dist = this.distance;
    let lookAt: THREE.Vector3 = follow;
    let lookHeight = 1.35;
    let k = 9;
    if (this.focus) {
      if (this.focus.spin) {
        if (this.focus.yaw === null) this.focus.yaw = this.yaw;
        this.focus.yaw += this.focus.spin * dt;
      }
      yaw = this.focus.yaw ?? this.yaw;
      pitch = this.focus.pitch;
      dist = this.focus.distance;
      lookAt = this.focus.point;
      lookHeight = 0;
      k = 3.2;
    }
    if (!this.initialized) {
      this.target.copy(lookAt);
      this.initialized = true;
    } else {
      this.target.lerp(lookAt, damp(k, dt));
    }
    if (!this.focus && this.collide) {
      // Pull the camera in when a cabin/tree would block the view.
      let d = dist;
      const cp0 = Math.cos(pitch);
      while (d > this.minDistance && this.collide(this.target.x + Math.sin(yaw) * cp0 * d, this.target.z + Math.cos(yaw) * cp0 * d)) d -= 0.5;
      this.effDist += (d - this.effDist) * (d < this.effDist ? 1 - Math.exp(-dt * 14) : 1 - Math.exp(-dt * 3));
      dist = this.effDist;
    } else {
      this.effDist = dist;
    }
    const cp = Math.cos(pitch);
    this.desired.set(
      this.target.x + Math.sin(yaw) * cp * dist,
      this.target.y + lookHeight + Math.sin(pitch) * dist,
      this.target.z + Math.cos(yaw) * cp * dist,
    );
    if (this.desired.y < 0.6) this.desired.y = 0.6;
    if (this.focus) this.camera.position.lerp(this.desired, damp(4, dt));
    else this.camera.position.copy(this.desired);
    this.look.set(this.target.x, this.target.y + lookHeight, this.target.z);
    this.camera.lookAt(this.look);
    // Refresh matrices now so DOM name tags project with this frame's camera.
    this.camera.updateMatrixWorld();
  }
}

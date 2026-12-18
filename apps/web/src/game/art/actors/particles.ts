/**
 * GPU particle pool (internal). Every particle is spawned once with an initial
 * position/velocity/time and its motion (gravity + linear drag), fade, twinkle and
 * flash are evaluated analytically in the vertex shader — the CPU never touches a
 * live particle again. A ring buffer of preallocated attributes; only the ranges
 * written since the last frame are uploaded. One draw call per pool.
 *
 * Blending is premultiplied-alpha: `alpha = 0` particles are purely additive (HDR
 * glow for bloom), `alpha = 1` particles occlude like normal alpha blending (snow
 * puffs). Both kinds can live in the same pool / draw call.
 */
import * as THREE from 'three';

export const SHAPE_GLOW = 0;
export const SHAPE_SPARKLE = 1;
export const SHAPE_PUFF = 2;

export interface ParticleSpawn {
  x: number;
  y: number;
  z: number;
  vx: number;
  vy: number;
  vz: number;
  /** birth time in the pool's timebase (seconds, same as update()'s elapsed) */
  t0: number;
  life: number;
  /** linear drag coefficient (1/s) */
  drag: number;
  /** downward acceleration (m/s²), negative floats upward */
  gravity: number;
  /** linear HDR colour */
  r: number;
  g: number;
  b: number;
  /** 0 = additive glow, 1 = occluding (alpha blended) */
  alpha: number;
  /** world-space diameter (m) */
  size: number;
  /** size multiplier at end of life */
  sizeEnd: number;
  /** 0..1 flicker amount */
  twinkle: number;
  seed: number;
  /** fraction of life used to fade in */
  fadeIn: number;
  /** fraction of life where fade-out starts */
  fadeOut: number;
  /** extra brightness at birth (decays quickly) */
  flash: number;
  shape: number;
}

const VERT = /* glsl */ `
uniform float uTime;
uniform float uScale;
uniform float uStop;
uniform float uEpoch;
attribute vec4 aVel;
attribute vec4 aTime;
attribute vec4 aColor;
attribute vec4 aSize;
attribute vec4 aShape;
varying vec4 vColor;
varying float vShape;
varying float vSpin;

void main() {
  float age = uTime - aTime.x;
  float life = aTime.y;
  vColor = vec4( 0.0 );
  vShape = 0.0;
  vSpin = 0.0;
  if ( age < 0.0 || age >= life ) {
    gl_Position = vec4( 0.0, 0.0, 2.0, 1.0 );
    gl_PointSize = 0.0;
    return;
  }
  float k = aTime.z;
  vec3 g = vec3( 0.0, - aTime.w, 0.0 );
  vec3 p;
  if ( k > 0.0001 ) {
    vec3 vt = g / k;
    p = position + vt * age + ( aVel.xyz - vt ) * ( 1.0 - exp( - k * age ) ) / k;
  } else {
    p = position + aVel.xyz * age + 0.5 * g * age * age;
  }
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  gl_Position = projectionMatrix * mv;
  float x = age / life;
  float fade = smoothstep( 0.0, max( aShape.x, 0.0001 ), x ) * ( 1.0 - smoothstep( aShape.y, 1.0, x ) );
  // committed before the last stop() -> quick fade (aVel.w = commit epoch)
  if ( aVel.w < uEpoch ) fade *= 1.0 - clamp( ( uTime - uStop ) / 0.35, 0.0, 1.0 );
  float seed = aSize.w;
  float tw = 1.0 - aSize.z * ( 0.5 + 0.5 * sin( uTime * ( 21.0 + 19.0 * seed ) + seed * 71.0 ) );
  float flash = 1.0 + aShape.z * exp( - age * 9.0 );
  vColor = vec4( aColor.rgb * ( fade * tw * flash ), aColor.a * fade );
  vShape = aShape.w;
  vSpin = seed * 6.2831 + age * ( seed - 0.5 ) * 4.0;
  float size = aSize.x * mix( 1.0, aSize.y, x );
  gl_PointSize = clamp( size * uScale / max( - mv.z, 0.05 ), 0.0, 220.0 );
}
`;

const FRAG = /* glsl */ `
varying vec4 vColor;
varying float vShape;
varying float vSpin;

void main() {
  vec2 c = gl_PointCoord * 2.0 - 1.0;
  float r2 = dot( c, c );
  if ( r2 >= 1.0 ) discard;
  float m;
  if ( vShape < 0.5 ) {
    m = ( exp( - r2 * 10.0 ) + 0.32 * exp( - r2 * 3.2 ) ) * ( 1.0 - r2 );
  } else if ( vShape < 1.5 ) {
    float cs = cos( vSpin );
    float sn = sin( vSpin );
    vec2 q = vec2( cs * c.x - sn * c.y, sn * c.x + cs * c.y );
    float rays = exp( - abs( q.x ) * 22.0 ) * exp( - abs( q.y ) * 2.6 ) + exp( - abs( q.y ) * 22.0 ) * exp( - abs( q.x ) * 2.6 );
    m = ( exp( - r2 * 16.0 ) * 1.2 + rays * 0.85 + 0.12 * exp( - r2 * 4.0 ) ) * ( 1.0 - r2 );
  } else {
    m = 1.0 - r2;
    m = m * m * ( 0.75 + 0.25 * sin( vSpin * 3.0 + c.x * 4.0 ) );
  }
  gl_FragColor = vColor * m;
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const _vp = new THREE.Vector4();

export class ParticlePool {
  readonly points: THREE.Points;
  readonly capacity: number;
  /** Scratch spawn record — fill after begin(), then commit(). */
  readonly s: ParticleSpawn;
  /** Last update time (pool timebase, seconds). */
  now = 0;
  /** Camera position captured at render time (valid when hasCamera). */
  readonly cameraPosition = new THREE.Vector3();
  hasCamera = false;
  /** Debug: live particles that had to be overwritten (pool too small). */
  overwrites = 0;

  private cursor = 0;
  private lo = Number.POSITIVE_INFINITY;
  private hi = -1;
  private full = false;
  private epoch = 0;
  private aliveUntil = Number.NEGATIVE_INFINITY;
  private readonly geometry: THREE.BufferGeometry;
  private readonly material: THREE.ShaderMaterial;
  private readonly aPos: Float32Array;
  private readonly aVel: Float32Array;
  private readonly aTime: Float32Array;
  private readonly aColor: Float32Array;
  private readonly aSize: Float32Array;
  private readonly aShape: Float32Array;
  private readonly attrs: THREE.BufferAttribute[];
  private readonly uniforms: {
    uTime: { value: number };
    uScale: { value: number };
    uStop: { value: number };
    uEpoch: { value: number };
  };

  constructor(capacity: number, name = 'particles') {
    this.capacity = Math.max(16, Math.floor(capacity));
    const n = this.capacity;
    this.aPos = new Float32Array(n * 3);
    this.aVel = new Float32Array(n * 4);
    this.aTime = new Float32Array(n * 4);
    this.aColor = new Float32Array(n * 4);
    this.aSize = new Float32Array(n * 4);
    this.aShape = new Float32Array(n * 4);
    this.geometry = new THREE.BufferGeometry();
    const mk = (arr: Float32Array, size: number) => {
      const a = new THREE.BufferAttribute(arr, size);
      a.setUsage(THREE.DynamicDrawUsage);
      return a;
    };
    this.attrs = [
      mk(this.aPos, 3),
      mk(this.aVel, 4),
      mk(this.aTime, 4),
      mk(this.aColor, 4),
      mk(this.aSize, 4),
      mk(this.aShape, 4),
    ];
    this.geometry.setAttribute('position', this.attrs[0]);
    this.geometry.setAttribute('aVel', this.attrs[1]);
    this.geometry.setAttribute('aTime', this.attrs[2]);
    this.geometry.setAttribute('aColor', this.attrs[3]);
    this.geometry.setAttribute('aSize', this.attrs[4]);
    this.geometry.setAttribute('aShape', this.attrs[5]);
    this.geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e5);
    this.uniforms = {
      uTime: { value: 0 },
      uScale: { value: 500 },
      uStop: { value: -1e9 },
      uEpoch: { value: 0 },
    };
    this.material = new THREE.ShaderMaterial({
      uniforms: this.uniforms,
      vertexShader: VERT,
      fragmentShader: FRAG,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      fog: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.points = new THREE.Points(this.geometry, this.material);
    this.points.name = name;
    this.points.frustumCulled = false;
    this.points.renderOrder = 5;
    this.points.visible = false;
    this.points.onBeforeRender = (renderer, _scene, camera) => {
      renderer.getCurrentViewport(_vp);
      const proj = camera.projectionMatrix.elements[5];
      this.uniforms.uScale.value = _vp.w * 0.5 * proj;
      this.cameraPosition.setFromMatrixPosition(camera.matrixWorld);
      this.hasCamera = true;
    };
    this.s = {
      x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0,
      t0: 0, life: 1, drag: 0, gravity: 0,
      r: 1, g: 1, b: 1, alpha: 0,
      size: 0.2, sizeEnd: 1, twinkle: 0, seed: 0,
      fadeIn: 0.02, fadeOut: 0.6, flash: 0, shape: SHAPE_GLOW,
    };
  }

  /** Resets the scratch record to defaults (birth = now) and returns it. */
  begin(): ParticleSpawn {
    const s = this.s;
    s.x = s.y = s.z = 0;
    s.vx = s.vy = s.vz = 0;
    s.t0 = this.now;
    s.life = 1;
    s.drag = 0;
    s.gravity = 0;
    s.r = s.g = s.b = 1;
    s.alpha = 0;
    s.size = 0.2;
    s.sizeEnd = 1;
    s.twinkle = 0;
    s.seed = Math.random();
    s.fadeIn = 0.02;
    s.fadeOut = 0.6;
    s.flash = 0;
    s.shape = SHAPE_GLOW;
    return s;
  }

  /** Writes the scratch record into the ring buffer. */
  commit(): void {
    const s = this.s;
    // Ring order is commit order, not death order: skip a few slots that are still
    // alive (long-lived / future-scheduled particles) before overwriting anything.
    let i = this.cursor;
    for (let probe = 0; probe < 64; probe++) {
      const end = this.aTime[i * 4] + this.aTime[i * 4 + 1];
      if (this.aTime[i * 4 + 1] <= 0 || end <= this.now) break;
      if (probe === 63) {
        this.overwrites++;
        break;
      }
      i = i + 1 >= this.capacity ? 0 : i + 1;
      if (i === 0) this.full = true;
    }
    const i3 = i * 3;
    const i4 = i * 4;
    this.aPos[i3] = s.x;
    this.aPos[i3 + 1] = s.y;
    this.aPos[i3 + 2] = s.z;
    this.aVel[i4] = s.vx;
    this.aVel[i4 + 1] = s.vy;
    this.aVel[i4 + 2] = s.vz;
    this.aVel[i4 + 3] = this.epoch;
    this.aTime[i4] = s.t0;
    this.aTime[i4 + 1] = s.life;
    this.aTime[i4 + 2] = s.drag;
    this.aTime[i4 + 3] = s.gravity;
    this.aColor[i4] = s.r;
    this.aColor[i4 + 1] = s.g;
    this.aColor[i4 + 2] = s.b;
    this.aColor[i4 + 3] = s.alpha;
    this.aSize[i4] = s.size;
    this.aSize[i4 + 1] = s.sizeEnd;
    this.aSize[i4 + 2] = s.twinkle;
    this.aSize[i4 + 3] = s.seed;
    this.aShape[i4] = s.fadeIn;
    this.aShape[i4 + 1] = s.fadeOut;
    this.aShape[i4 + 2] = s.flash;
    this.aShape[i4 + 3] = s.shape;
    if (i < this.lo) this.lo = i;
    if (i > this.hi) this.hi = i;
    this.cursor = i + 1;
    if (this.cursor >= this.capacity) {
      this.cursor = 0;
      this.full = true;
    }
    const end = s.t0 + s.life;
    if (end > this.aliveUntil) this.aliveUntil = end;
    this.points.visible = true;
  }

  /** Advance the shared clock and upload what changed. */
  update(elapsed: number): void {
    this.now = elapsed;
    this.uniforms.uTime.value = elapsed;
    if (this.hi >= 0) {
      for (let k = 0; k < this.attrs.length; k++) {
        const a = this.attrs[k];
        if (this.full) {
          a.clearUpdateRanges();
        } else {
          a.addUpdateRange(this.lo * a.itemSize, (this.hi - this.lo + 1) * a.itemSize);
        }
        a.needsUpdate = true;
      }
      this.lo = Number.POSITIVE_INFINITY;
      this.hi = -1;
      this.full = false;
    }
    this.points.visible = elapsed < this.aliveUntil + 0.1;
  }

  /**
   * Quickly fades every particle committed so far; scheduled (future) ones never
   * appear. Particles committed after the call are unaffected, even if their birth
   * time lies in the past (fast-forwarded shows).
   */
  stop(): void {
    for (let i = 0; i < this.capacity; i++) {
      const i4 = i * 4;
      // future births, or leftovers already fading from an earlier stop(): kill
      if (this.aTime[i4] > this.now || this.aVel[i4 + 3] < this.epoch) this.aTime[i4 + 1] = 0;
    }
    this.epoch += 1;
    this.uniforms.uEpoch.value = this.epoch;
    this.uniforms.uStop.value = this.now;
    this.full = true;
    this.hi = Math.max(this.hi, 0);
    this.aliveUntil = Math.min(this.aliveUntil, this.now + 0.4);
  }

  /** Kills everything immediately. */
  clear(): void {
    for (let i = 0; i < this.capacity; i++) this.aTime[i * 4 + 1] = 0;
    this.full = true;
    this.hi = Math.max(this.hi, 0);
    this.aliveUntil = Number.NEGATIVE_INFINITY;
    this.points.visible = false;
  }

  dispose(): void {
    this.geometry.dispose();
    this.material.dispose();
  }
}

/**
 * Arena gift pickups: up to 24 hovering wrapped presents with a soft vertical light
 * beam and a glowing ground ring, plus drop-in / claim / pulse animations.
 *
 * Draw calls (whole field): gifts (InstancedMesh) + beams + rings (instanced
 * shaders) + one particle pool = 4.
 */
import * as THREE from 'three';
import { hashString } from '@snowtogether/shared';
import type { ArtHandle, QualitySettings } from '../common';
import {
  GeoBuilder,
  addGiftParts,
  clamp,
  createKitMaterial,
  getGiftPatternAtlas,
  getPropMaterial,
  getRingTexture,
  giftPatternCell,
  giftStyleFromSeed,
  lerp,
  mat,
  smoothstep,
  type GiftStyle,
} from './kit';
import { ParticlePool, SHAPE_GLOW, SHAPE_PUFF, SHAPE_SPARKLE } from './particles';

export interface GiftFieldHandle extends ArtHandle<THREE.Group> {
  /** Rebuild the field. dropIn = presents fall from the sky with a snowy poof. */
  setGifts(gifts: { giftId: string; x: number; z: number; claimed: boolean }[], dropIn?: boolean): void;
  /** Pop, spin up, fly to the collector, sparkle burst, hide. `toward` is a world position. */
  claim(giftId: string, toward?: THREE.Vector3, color?: string): void;
  /** "Claim pending" feedback. */
  pulse(giftId: string): void;
  clear(): void;
  /** Live world position of the gift centre (do not mutate), or null. */
  getPosition(giftId: string): THREE.Vector3 | null;
}


const MAX_GIFTS = 24;
const GIFT_SIZE = 0.62;
const HOVER_Y = 0.62;
const BEAM_H = 7.5;

// ── standalone wrapped gift ─────────────────────────────────────────────────

/**
 * A single wrapped present (box + satin ribbon cross + bow) for props/UI scenes.
 * Origin at the bottom centre. `size` ≈ overall height incl. bow.
 */
export function createWrappedGift(seed: number, size = 0.75): THREE.Object3D {
  const r = (n: number) => {
    const x = Math.sin(seed * 91.7 + n * 47.3) * 43758.5453;
    return x - Math.floor(x);
  };
  const s = size / 0.75;
  const w = (0.48 + 0.16 * r(1)) * s;
  const d = (0.46 + 0.16 * r(2)) * s;
  const h = (0.42 + 0.18 * r(3)) * s;
  const b = new GeoBuilder();
  addGiftParts(b, w, h, d, giftStyleFromSeed(seed), new THREE.Matrix4(), 1);
  const mesh = new THREE.Mesh(b.build(), getPropMaterial());
  mesh.name = 'wrapped-gift';
  mesh.userData.sharedMaterial = true;
  return mesh;
}

// ── field shaders ───────────────────────────────────────────────────────────

const BEAM_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iColor;
attribute vec2 iAmp;
uniform float uTime;
uniform float uHeight;
varying vec3 vColor;
varying float vH;
varying float vFacing;
varying float vI;
varying float vPhase;
void main() {
  vec3 p = position + iPos;
  vec4 mv = modelViewMatrix * vec4( p, 1.0 );
  vec3 n = normalize( normalMatrix * normal );
  vFacing = abs( dot( n, normalize( - mv.xyz ) ) );
  vH = position.y / uHeight;
  vColor = iColor;
  vPhase = iAmp.y;
  vI = iAmp.x * ( 0.86 + 0.14 * sin( uTime * 2.3 + iAmp.y * 6.0 ) );
  gl_Position = projectionMatrix * mv;
}
`;

const BEAM_FRAG = /* glsl */ `
uniform float uTime;
varying vec3 vColor;
varying float vH;
varying float vFacing;
varying float vI;
varying float vPhase;
void main() {
  if ( vI <= 0.001 ) discard;
  float fall = pow( 1.0 - clamp( vH, 0.0, 1.0 ), 2.2 ) * smoothstep( 0.0, 0.05, vH );
  float core = vFacing * vFacing;
  float shimmer = 0.75 + 0.25 * sin( vH * 34.0 - uTime * 4.0 + vPhase * 9.0 );
  gl_FragColor = vec4( vColor * ( vI * fall * core * shimmer ), 0.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

const RING_VERT = /* glsl */ `
attribute vec3 iPos;
attribute vec3 iColor;
attribute vec4 iAmp;
uniform float uTime;
varying vec2 vUv;
varying vec3 vColor;
varying float vI;
void main() {
  float pulse = 1.0 + 0.06 * sin( uTime * 3.0 + iAmp.w * 6.0 ) + iAmp.z * 0.35;
  vec3 p = vec3( position.x, 0.0, position.y ) * iAmp.y * pulse + iPos;
  vUv = uv;
  vColor = iColor;
  vI = iAmp.x * ( 1.0 + iAmp.z * 1.5 );
  gl_Position = projectionMatrix * modelViewMatrix * vec4( p, 1.0 );
}
`;

const RING_FRAG = /* glsl */ `
uniform sampler2D uMap;
varying vec2 vUv;
varying vec3 vColor;
varying float vI;
void main() {
  if ( vI <= 0.001 ) discard;
  float a = texture2D( uMap, vUv ).a;
  vec2 c = vUv * 2.0 - 1.0;
  float fill = exp( - dot( c, c ) * 3.0 ) * 0.25;
  gl_FragColor = vec4( vColor * ( vI * ( a + fill ) ), 0.0 );
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}
`;

type Mode = 'idle' | 'drop' | 'claim' | 'hidden';

interface GiftSlot {
  id: string;
  mode: Mode;
  t: number;
  delay: number;
  x: number;
  z: number;
  phase: number;
  style: GiftStyle;
  pulse: number;
  landed: boolean;
  fade: number;
  from: THREE.Vector3;
  to: THREE.Vector3;
  ctrl: THREE.Vector3;
  claimColor: THREE.Color;
  pos: THREE.Vector3;
  world: THREE.Vector3;
  scale: number;
  spin: number;
  lastTrail: number;
}

let giftGeoCache: THREE.BufferGeometry | null = null;
function giftGeometry(): THREE.BufferGeometry {
  if (giftGeoCache) return giftGeoCache;
  const b = new GeoBuilder();
  const neutral: GiftStyle = {
    wrap: new THREE.Color(1, 1, 1),
    motif: new THREE.Color(1, 1, 1),
    ribbon: new THREE.Color(0, 0, 0),
    pattern: 0,
    foil: false,
  };
  addGiftParts(b, GIFT_SIZE, GIFT_SIZE * 0.86, GIFT_SIZE, neutral, mat(0, -GIFT_SIZE * 0.43, 0), 1, true);
  giftGeoCache = b.build();
  return giftGeoCache;
}

export function createGiftField(q: QualitySettings): GiftFieldHandle {
  const object = new THREE.Group();
  object.name = 'gift-field';

  // gifts
  const baseGeo = giftGeometry();
  const geo = new THREE.BufferGeometry();
  for (const name of Object.keys(baseGeo.attributes)) geo.setAttribute(name, baseGeo.getAttribute(name));
  geo.setIndex(baseGeo.getIndex());
  const iWrap = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const iRibbon = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const iMotif = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const iCell = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 4), 4);
  iCell.setUsage(THREE.DynamicDrawUsage);
  geo.setAttribute('iWrap', iWrap);
  geo.setAttribute('iRibbon', iRibbon);
  geo.setAttribute('iMotif', iMotif);
  geo.setAttribute('iCell', iCell);
  const giftMat = createKitMaterial({ mask: getGiftPatternAtlas(), giftInstanced: true, rim: 1.2 });
  const gifts = new THREE.InstancedMesh(geo, giftMat, MAX_GIFTS);
  gifts.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  gifts.castShadow = q.shadows;
  gifts.frustumCulled = false;
  gifts.name = 'gifts';
  object.add(gifts);

  // beams
  const beamBase = new THREE.CylinderGeometry(0.46, 0.3, BEAM_H, 18, 1, true);
  beamBase.translate(0, BEAM_H / 2, 0);
  const beamGeo = new THREE.InstancedBufferGeometry();
  beamGeo.setAttribute('position', beamBase.getAttribute('position'));
  beamGeo.setAttribute('normal', beamBase.getAttribute('normal'));
  beamGeo.setIndex(beamBase.getIndex());
  const bPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const bCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const bAmp = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 2), 2);
  bPos.setUsage(THREE.DynamicDrawUsage);
  bAmp.setUsage(THREE.DynamicDrawUsage);
  beamGeo.setAttribute('iPos', bPos);
  beamGeo.setAttribute('iColor', bCol);
  beamGeo.setAttribute('iAmp', bAmp);
  beamGeo.instanceCount = MAX_GIFTS;
  const shared = { uTime: { value: 0 } };
  const beamMat = new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uHeight: { value: BEAM_H } },
    vertexShader: BEAM_VERT,
    fragmentShader: BEAM_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    fog: false,
  });
  const beams = new THREE.Mesh(beamGeo, beamMat);
  beams.frustumCulled = false;
  beams.renderOrder = 3;
  beams.name = 'gift-beams';
  object.add(beams);

  // ground rings
  const ringBase = new THREE.PlaneGeometry(2.3, 2.3);
  const ringGeo = new THREE.InstancedBufferGeometry();
  ringGeo.setAttribute('position', ringBase.getAttribute('position'));
  ringGeo.setAttribute('uv', ringBase.getAttribute('uv'));
  ringGeo.setIndex(ringBase.getIndex());
  const rPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const rCol = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 3), 3);
  const rAmp = new THREE.InstancedBufferAttribute(new Float32Array(MAX_GIFTS * 4), 4);
  rAmp.setUsage(THREE.DynamicDrawUsage);
  ringGeo.setAttribute('iPos', rPos);
  ringGeo.setAttribute('iColor', rCol);
  ringGeo.setAttribute('iAmp', rAmp);
  ringGeo.instanceCount = MAX_GIFTS;
  const ringMat = new THREE.ShaderMaterial({
    uniforms: { uTime: shared.uTime, uMap: { value: getRingTexture() } },
    vertexShader: RING_VERT,
    fragmentShader: RING_FRAG,
    transparent: true,
    depthWrite: false,
    blending: THREE.CustomBlending,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    fog: false,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2,
  });
  const rings = new THREE.Mesh(ringGeo, ringMat);
  rings.frustumCulled = false;
  rings.renderOrder = 2;
  rings.name = 'gift-rings';
  object.add(rings);

  const fx = new ParticlePool(Math.max(300, Math.round(900 * q.particles)), 'gift-fx');
  object.add(fx.points);

  // state
  const slots: GiftSlot[] = [];
  for (let i = 0; i < MAX_GIFTS; i++) {
    slots.push({
      id: '',
      mode: 'hidden',
      t: 0,
      delay: 0,
      x: 0,
      z: 0,
      phase: 0,
      style: giftStyleFromSeed(i),
      pulse: 0,
      landed: true,
      fade: 0,
      from: new THREE.Vector3(),
      to: new THREE.Vector3(),
      ctrl: new THREE.Vector3(),
      claimColor: new THREE.Color(),
      pos: new THREE.Vector3(),
      world: new THREE.Vector3(),
      scale: 0,
      spin: 0,
      lastTrail: 0,
    });
  }
  const byId = new Map<string, number>();
  let now = 0;

  const m4 = new THREE.Matrix4();
  const quat = new THREE.Quaternion();
  const eul = new THREE.Euler();
  const scl = new THREE.Vector3();
  const tmpV = new THREE.Vector3();
  const tmpC = new THREE.Color();
  const warm = new THREE.Color('#fff1c9');
  const zero = new THREE.Matrix4().makeScale(0, 0, 0);

  function writeColors(i: number): void {
    const s = slots[i];
    iWrap.setXYZ(i, s.style.wrap.r, s.style.wrap.g, s.style.wrap.b);
    iRibbon.setXYZ(i, s.style.ribbon.r, s.style.ribbon.g, s.style.ribbon.b);
    iMotif.setXYZ(i, s.style.motif.r, s.style.motif.g, s.style.motif.b);
    const cell = giftPatternCell(s.style.pattern);
    iCell.setXYZW(i, cell[0], cell[1], cell[2], 0);
    tmpC.copy(s.style.wrap).lerp(warm, 0.55);
    bCol.setXYZ(i, tmpC.r * 1.55, tmpC.g * 1.55, tmpC.b * 1.55);
    rCol.setXYZ(i, tmpC.r * 1.25, tmpC.g * 1.25, tmpC.b * 1.25);
    bPos.setXYZ(i, s.x, 0, s.z);
    rPos.setXYZ(i, s.x, 0.035, s.z);
  }

  function puff(x: number, y: number, z: number, col: THREE.Color | null, n: number): void {
    const count = Math.max(4, Math.round(n * q.particles));
    for (let k = 0; k < count; k++) {
      const a = (k / count) * Math.PI * 2 + Math.random() * 0.4;
      const sp = 1.2 + Math.random() * 1.6;
      const p = fx.begin();
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(a) * sp;
      p.vz = Math.sin(a) * sp;
      p.vy = 0.6 + Math.random() * 1.2;
      p.drag = 3.2;
      p.gravity = 1.6;
      p.life = 0.7 + Math.random() * 0.5;
      p.r = 0.85;
      p.g = 0.9;
      p.b = 1.0;
      p.alpha = 0.8;
      p.size = 0.25;
      p.sizeEnd = 2.4;
      p.fadeOut = 0.3;
      p.shape = SHAPE_PUFF;
      fx.commit();
    }
    if (col) sparkleBurst(x, y + 0.2, z, col, Math.round(n * 0.9), 2.6);
  }

  function sparkleBurst(x: number, y: number, z: number, col: THREE.Color, n: number, speed: number): void {
    const count = Math.max(6, Math.round(n * q.particles));
    for (let k = 0; k < count; k++) {
      const u = Math.random() * 2 - 1;
      const a = Math.random() * Math.PI * 2;
      const rr = Math.sqrt(1 - u * u);
      const sp = speed * (0.5 + Math.random() * 0.7);
      const p = fx.begin();
      p.x = x;
      p.y = y;
      p.z = z;
      p.vx = Math.cos(a) * rr * sp;
      p.vy = u * sp + 0.8;
      p.vz = Math.sin(a) * rr * sp;
      p.drag = 2.6;
      p.gravity = 1.2;
      p.life = 0.6 + Math.random() * 0.6;
      const white = Math.random() < 0.3;
      p.r = (white ? 1 : col.r) * 4.2;
      p.g = (white ? 0.95 : col.g) * 4.2;
      p.b = (white ? 0.85 : col.b) * 4.2;
      p.size = 0.2 + Math.random() * 0.12;
      p.sizeEnd = 0.25;
      p.twinkle = 0.6;
      p.flash = 1.5;
      p.shape = SHAPE_SPARKLE;
      fx.commit();
    }
    const c = fx.begin();
    c.x = x;
    c.y = y;
    c.z = z;
    c.life = 0.28;
    c.r = col.r * 5 + 1;
    c.g = col.g * 5 + 1;
    c.b = col.b * 5 + 1;
    c.size = 1.6;
    c.sizeEnd = 0.4;
    c.fadeOut = 0.2;
    c.shape = SHAPE_GLOW;
    fx.commit();
  }

  function setGifts(list: { giftId: string; x: number; z: number; claimed: boolean }[], dropIn = false): void {
    byId.clear();
    for (let i = 0; i < MAX_GIFTS; i++) {
      const s = slots[i];
      const g = list[i];
      if (!g) {
        s.id = '';
        s.mode = 'hidden';
        s.fade = 0;
        continue;
      }
      const h = hashString(g.giftId);
      s.id = g.giftId;
      s.x = g.x;
      s.z = g.z;
      s.phase = ((h % 1000) / 1000) * Math.PI * 2;
      s.style = giftStyleFromSeed(h);
      s.pulse = 0;
      s.t = 0;
      s.spin = 0;
      s.scale = 1;
      s.lastTrail = 0;
      s.delay = dropIn ? (i % 8) * 0.07 + ((h >>> 8) % 100) / 100 * 0.45 : 0;
      s.mode = g.claimed ? 'hidden' : dropIn ? 'drop' : 'idle';
      s.landed = !dropIn;
      s.fade = g.claimed ? 0 : dropIn ? 0 : 1;
      s.pos.set(g.x, dropIn ? 14 : HOVER_Y, g.z);
      byId.set(g.giftId, i);
      writeColors(i);
    }
    iWrap.needsUpdate = true;
    iRibbon.needsUpdate = true;
    iMotif.needsUpdate = true;
    iCell.needsUpdate = true;
    bCol.needsUpdate = true;
    rCol.needsUpdate = true;
    bPos.needsUpdate = true;
    rPos.needsUpdate = true;
  }

  function claim(giftId: string, toward?: THREE.Vector3, color?: string): void {
    const i = byId.get(giftId);
    if (i === undefined) return;
    const s = slots[i];
    if (s.mode === 'hidden' || s.mode === 'claim') return;
    s.mode = 'claim';
    s.t = 0;
    s.from.copy(s.pos);
    if (toward) {
      s.to.copy(toward);
      object.updateWorldMatrix(true, false);
      object.worldToLocal(s.to);
    } else {
      s.to.copy(s.pos).add(tmpV.set(0, 2.6, 0));
    }
    s.ctrl.copy(s.from).lerp(s.to, 0.5);
    s.ctrl.y = Math.max(s.from.y, s.to.y) + 1.8;
    s.claimColor.set(color ?? '#ffd76a');
    sparkleBurst(s.pos.x, s.pos.y, s.pos.z, s.style.wrap, 10, 2.2);
  }

  function pulse(giftId: string): void {
    const i = byId.get(giftId);
    if (i === undefined) return;
    const s = slots[i];
    if (s.mode === 'hidden' || s.mode === 'claim') return;
    s.pulse = 0.6;
  }

  function clear(): void {
    byId.clear();
    for (let i = 0; i < MAX_GIFTS; i++) {
      slots[i].id = '';
      slots[i].mode = 'hidden';
      slots[i].fade = 0;
    }
  }

  function getPosition(giftId: string): THREE.Vector3 | null {
    const i = byId.get(giftId);
    if (i === undefined) return null;
    const s = slots[i];
    s.world.copy(s.pos);
    object.updateWorldMatrix(true, false);
    return object.localToWorld(s.world);
  }

  function update(dt: number, elapsed: number): void {
    now = elapsed;
    shared.uTime.value = elapsed;
    fx.update(elapsed);
    for (let i = 0; i < MAX_GIFTS; i++) {
      const s = slots[i];
      let glow = 0;
      let beam = 0;
      let ring = 0;
      let ringPulse = 0;
      if (s.mode === 'hidden') {
        s.fade = Math.max(0, s.fade - dt * 3.5);
        gifts.setMatrixAt(i, zero);
        beam = s.fade;
        ring = s.fade;
      } else {
        s.t += dt;
        const hover = HOVER_Y + 0.09 * Math.sin(elapsed * 2.1 + s.phase);
        let sc = 1;
        let squash = 1;
        let rotY = elapsed * 0.85 + s.phase;
        let tiltX = 0.07 * Math.sin(elapsed * 1.3 + s.phase * 2.0);
        let tiltZ = 0.06 * Math.sin(elapsed * 1.7 + s.phase);
        if (s.mode === 'drop') {
          const t = s.t - s.delay;
          if (t < 0) {
            s.pos.set(s.x, 30, s.z);
            sc = 0;
          } else {
            const fallT = 1.25;
            if (t < fallT) {
              const k = t / fallT;
              s.pos.set(s.x, lerp(14, hover, k * k), s.z);
              rotY += (1 - k) * 6;
              sc = 0.7 + 0.3 * smoothstep(0, 0.3, k);
            } else {
              if (!s.landed) {
                s.landed = true;
                puff(s.x, 0.12, s.z, s.style.wrap, 16);
              }
              const tb = t - fallT;
              squash = 1 - 0.22 * Math.exp(-tb * 7) * Math.cos(tb * 16);
              s.pos.set(s.x, hover - 0.12 * Math.exp(-tb * 6) * Math.abs(Math.cos(tb * 9)), s.z);
              if (tb > 1.2) s.mode = 'idle';
            }
            s.fade = Math.min(1, s.fade + dt * 1.2);
          }
        } else if (s.mode === 'idle') {
          s.pos.set(s.x, hover, s.z);
          s.fade = Math.min(1, s.fade + dt * 2.5);
        } else if (s.mode === 'claim') {
          const t = s.t;
          const popT = 0.14;
          const flyT = 0.62;
          s.spin += dt * (8 + t * 20);
          rotY += s.spin;
          tiltX *= 3;
          tiltZ *= 3;
          if (t < popT) {
            sc = 1 + 0.4 * Math.sin((t / popT) * Math.PI * 0.5);
            glow = 1.6;
          } else {
            const k = clamp((t - popT) / flyT, 0, 1);
            const e = k * k * (3 - 2 * k);
            const a = 1 - e;
            s.pos.set(
              a * a * s.from.x + 2 * a * e * s.ctrl.x + e * e * s.to.x,
              a * a * s.from.y + 2 * a * e * s.ctrl.y + e * e * s.to.y,
              a * a * s.from.z + 2 * a * e * s.ctrl.z + e * e * s.to.z,
            );
            sc = lerp(1.4, 0.18, e);
            glow = 1.6 * (1 - e) + 0.6;
            if (now - s.lastTrail > 0.03) {
              s.lastTrail = now;
              const p = fx.begin();
              p.x = s.pos.x;
              p.y = s.pos.y;
              p.z = s.pos.z;
              p.vy = 0.4;
              p.life = 0.5;
              p.r = s.claimColor.r * 3.5 + 0.4;
              p.g = s.claimColor.g * 3.5 + 0.4;
              p.b = s.claimColor.b * 3.5 + 0.4;
              p.size = 0.32;
              p.sizeEnd = 0.1;
              p.twinkle = 0.5;
              p.shape = SHAPE_SPARKLE;
              fx.commit();
            }
            if (k >= 1) {
              sparkleBurst(s.pos.x, s.pos.y, s.pos.z, s.claimColor, 26, 3.4);
              s.mode = 'hidden';
              sc = 0;
            }
          }
          s.fade = Math.max(0, s.fade - dt * 3.2);
        }
        if (s.pulse > 0) {
          s.pulse = Math.max(0, s.pulse - dt);
          const k = Math.sin((1 - s.pulse / 0.6) * Math.PI);
          sc *= 1 + 0.16 * k;
          glow += 0.9 * k;
          ringPulse = k;
        }
        if (s.mode !== 'hidden') {
          eul.set(tiltX, rotY, tiltZ);
          quat.setFromEuler(eul);
          scl.set(sc / Math.sqrt(squash), sc * squash, sc / Math.sqrt(squash));
          m4.compose(s.pos, quat, scl);
          gifts.setMatrixAt(i, m4);
        } else {
          gifts.setMatrixAt(i, zero);
        }
        beam = s.fade;
        ring = s.fade;
      }
      iCell.setW(i, glow);
      bAmp.setXY(i, beam, s.phase);
      rAmp.setXYZW(i, ring * 1.0, 1.0, ringPulse, s.phase);
    }
    gifts.instanceMatrix.needsUpdate = true;
    iCell.needsUpdate = true;
    bAmp.needsUpdate = true;
    rAmp.needsUpdate = true;
  }

  function dispose(): void {
    geo.dispose();
    giftMat.dispose();
    beamBase.dispose();
    beamGeo.dispose();
    beamMat.dispose();
    ringBase.dispose();
    ringGeo.dispose();
    ringMat.dispose();
    fx.dispose();
  }

  // start hidden
  for (let i = 0; i < MAX_GIFTS; i++) gifts.setMatrixAt(i, zero);

  return { object, update, dispose, setGifts, claim, pulse, clear, getPosition };
}

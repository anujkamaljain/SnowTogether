/**
 * Arena portal: ice arch on two crystal pillars (local x = ±2.1, r ≈ 0.5),
 * apex ≈ 4.6 m, opening faces ±Z. Swirling vortex shader (teal/violet HDR,
 * additive), orbiting ice shards, rising sparkles, "FESTIVAL ARENA" sign, cyan
 * light pool and (medium/high only) one small cyan PointLight.
 */
import * as THREE from 'three';
import { type ArtHandle, type QualitySettings, PALETTE } from '../common';
import { GLSL_NOISE, GLSL_OUTPUT } from './glsl';
import { createIceMaterial, createPoolMaterial, getSharedUberMaterial } from './materials';
import { createEmitter } from './particles';
import { SNOW, SNOW_SHADE } from './props';
import {
  FONT_FAMILY,
  GeoBuilder,
  PoolBatch,
  TAU,
  blobGeometry,
  canvasTexture,
  crystalGeometry,
  disposeOwned,
  drawSnowflake,
  envTime,
  fitText,
  makeCanvas,
  mergePlain,
  moundGeometry,
  pillowGeometry,
  plank,
  rngFrom,
  setEnvTime,
  tm,
  whenFontReady,
} from './util';

export interface PortalHandle extends ArtHandle<THREE.Group> {
  setHighlight(on: boolean): void;
}

const PILLAR_X = 2.1;
const ARCH_Y0 = 2.9;
const ARCH_B = 1.5;
const TUBE_R = 0.22;
/** inner half width of the opening (pillar faces) */
const OPEN_HW = 1.72;
const _up = new THREE.Vector3(0, 1, 0);

/** Point on the arch centreline, θ ∈ [0, π] from the right pillar to the left. */
function archPoint(theta: number, out = new THREE.Vector3()): THREE.Vector3 {
  return out.set(Math.cos(theta) * PILLAR_X, ARCH_Y0 + Math.sin(theta) * ARCH_B, 0);
}

function crystalAt(base: THREE.Vector3, dir: THREE.Vector3, r: number, h: number, tip: number, sides = 6): THREE.BufferGeometry {
  const g = crystalGeometry(r, h, tip, sides, 0.86);
  const q = new THREE.Quaternion().setFromUnitVectors(_up, dir.clone().normalize());
  g.applyMatrix4(new THREE.Matrix4().compose(base, q, new THREE.Vector3(1, 1, 1)));
  return g;
}

function iceStructure(q: QualitySettings): THREE.BufferGeometry {
  const rnd = rngFrom(2024);
  const parts: THREE.BufferGeometry[] = [];
  const sides = q.tier === 'low' ? 5 : 6;
  for (const xs of [-1, 1]) {
    const base = new THREE.Vector3(xs * PILLAR_X, -0.05, 0);
    parts.push(crystalAt(base, new THREE.Vector3(xs * 0.04, 1, 0), 0.36, 3.05, 0.55, sides));
    const n = 4;
    for (let i = 0; i < n; i++) {
      const a = (i / n) * TAU + rnd() * 0.8 + (xs > 0 ? 0.4 : 0);
      const off = new THREE.Vector3(Math.cos(a) * 0.3, 0, Math.sin(a) * 0.3);
      const dir = new THREE.Vector3(Math.cos(a) * (0.22 + rnd() * 0.15), 1, Math.sin(a) * (0.22 + rnd() * 0.15));
      parts.push(crystalAt(base.clone().add(off), dir, 0.12 + rnd() * 0.08, 0.6 + rnd() * 1.1, 0.25 + rnd() * 0.15, sides));
    }
  }
  // arch tube
  const pts: THREE.Vector3[] = [];
  for (let i = 0; i <= 16; i++) pts.push(archPoint((i / 16) * Math.PI));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  parts.push(new THREE.TubeGeometry(curve, q.tier === 'low' ? 28 : 44, TUBE_R, q.tier === 'low' ? 6 : 8, false));
  // crystal crown on the arch shoulders, pointing outward (the apex carries the sign,
  // which spans |x| ≤ 1.42 — crystals there would pierce the lettering)
  const perSide = q.tier === 'low' ? 4 : 6;
  const p = new THREE.Vector3();
  for (const side of [0, 1]) {
    for (let i = 0; i < perSide; i++) {
      const u = 0.06 + (i / (perSide - 1)) * 0.2;
      const theta = (side === 0 ? u : 1 - u) * Math.PI;
      archPoint(theta, p);
      const normal = new THREE.Vector3(Math.cos(theta) / PILLAR_X, Math.sin(theta) / ARCH_B, 0).normalize();
      normal.z = (rnd() - 0.5) * 0.5;
      const len = 0.35 + rnd() * 0.4 + (u / 0.26) * 0.35;
      parts.push(crystalAt(p.clone(), normal, 0.07 + rnd() * 0.06, len, 0.18 + rnd() * 0.1, 5));
    }
  }
  // a second, thinner twisted band hugging the arch
  const band: THREE.Vector3[] = [];
  for (let i = 0; i <= 48; i++) {
    const theta = (i / 48) * Math.PI;
    const c = archPoint(theta);
    const nrm = new THREE.Vector3(Math.cos(theta) / PILLAR_X, Math.sin(theta) / ARCH_B, 0).normalize();
    const tw = theta * 5;
    c.addScaledVector(nrm, Math.cos(tw) * TUBE_R * 1.05);
    c.z += Math.sin(tw) * TUBE_R * 1.05;
    band.push(c);
  }
  parts.push(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(band), q.tier === 'low' ? 40 : 72, 0.05, 4, false));
  const g = mergePlain(parts.map((x) => x.toNonIndexed()));
  if (!g) throw new Error('portal ice');
  g.computeVertexNormals();
  return g;
}

function baseGeometry(): THREE.BufferGeometry {
  const rnd = rngFrom(77);
  const b = new GeoBuilder();
  for (const xs of [-1, 1]) {
    for (let i = 0; i < 7; i++) {
      const a = (i / 7) * TAU + rnd() * 0.3;
      const g = blobGeometry(300 + i + (xs > 0 ? 20 : 0), 1, 0.25);
      b.add(g, { color: new THREE.Color(PALETTE.stone).multiplyScalar(0.55 + rnd() * 0.3), rough: 0.85 }, tm(xs * PILLAR_X + Math.cos(a) * 0.5, 0.06, Math.sin(a) * 0.5, 0, rnd() * 3, 0, 0.17, 0.12, 0.14));
    }
    b.add(moundGeometry(0.75, 0.28, 31 + (xs > 0 ? 1 : 0), 12, 0.35), SNOW, tm(xs * PILLAR_X, 0, 0));
    b.add(moundGeometry(1.1, 0.12, 41 + (xs > 0 ? 1 : 0), 12, 0.35), SNOW_SHADE, tm(xs * PILLAR_X * 1.05, 0, 0, 0, 0, 0, 1, 1, 0.8));
  }
  // sign board + brackets on the apex
  const wood = { color: '#5b3a24', rough: 0.8, grain: 1 };
  const top = ARCH_Y0 + ARCH_B + TUBE_R;
  b.add(plank(2.84, 0.7, 0.07, 'x'), wood, tm(0, top + 0.42, 0));
  for (const xs of [-1, 1]) b.add(plank(0.07, 0.34, 0.12, 'y'), { color: '#3f2918', rough: 0.8, grain: 1 }, tm(xs * 0.9, top + 0.05, 0));
  b.add(pillowGeometry(2.86, 0.14, 0.07, { round: 0.06, step: 0.2, seed: 5 }), SNOW, tm(0, top + 0.77, 0));
  const g = b.build();
  if (!g) throw new Error('portal base');
  return g;
}

// ── vortex ──────────────────────────────────────────────────────────────────

const VORTEX_VS = /* glsl */ `
varying vec2 vLocal;
void main() {
  vLocal = position.xy;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0);
}
`;

const VORTEX_FS = /* glsl */ `
uniform float uTime;
uniform float uIntensity;
uniform float uSpeed;
uniform vec3 uColA;
uniform vec3 uColB;
uniform vec3 uColC;
varying vec2 vLocal;
${GLSL_NOISE}
void main() {
  vec2 lp = vLocal;
  float ax = ${OPEN_HW.toFixed(3)};
  float m = 1.0 - smoothstep(ax - 0.3, ax, abs(lp.x));
  float yy = max(lp.y - ${ARCH_Y0.toFixed(3)}, 0.0);
  float e = (lp.x * lp.x) / (ax * ax) + (yy * yy) / ${((ARCH_B - 0.16) * (ARCH_B - 0.16)).toFixed(4)};
  m *= 1.0 - smoothstep(0.72, 1.0, e);
  m *= smoothstep(0.0, 0.35, lp.y);
  if (m < 0.002) discard;
  vec2 p = lp - vec2(0.0, 2.25);
  p.y *= 0.78;
  float r = length(p);
  float ang = atan(p.y, p.x);
  float t = uTime * uSpeed;
  float sw = ang * 2.0 + r * 2.4 - t * 1.3;
#ifdef ST_LOW
  float n = st_fbm2(vec2(cos(sw), sin(sw)) * 1.4 + vec2(r * 1.6 - t * 0.35, t * 0.11));
#else
  float n = st_fbm(vec2(cos(sw), sin(sw)) * 1.4 + vec2(r * 1.6 - t * 0.35, t * 0.11));
#endif
  float arms = 0.5 + 0.5 * sin(sw * 2.0 + n * 5.0);
  vec3 col = mix(uColA, uColB, smoothstep(0.2, 0.9, arms));
  col = mix(col, uColC, smoothstep(0.55, 0.95, n) * 0.8);
  float core = exp(-r * r * 1.1);
  float edge = smoothstep(0.55, 1.0, e) * 0.9;
  float a = m * (0.22 + 0.78 * arms * (0.35 + n)) + edge * m;
  vec3 c = col * a * (0.9 + core * 1.4) + vec3(0.75, 0.95, 1.0) * core * core * 1.6 * m;
  gl_FragColor = vec4(c * uIntensity, 1.0);
  ${GLSL_OUTPUT}
}
`;

function drawSign(ctx: CanvasRenderingContext2D): void {
  const W = ctx.canvas.width;
  const H = ctx.canvas.height;
  ctx.clearRect(0, 0, W, H);
  const g = ctx.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, '#1d4f8f');
  g.addColorStop(1, '#14285c');
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.roundRect(4, 4, W - 8, H - 8, 22);
  ctx.fill();
  ctx.strokeStyle = '#bff3ff';
  ctx.lineWidth = 7;
  ctx.beginPath();
  ctx.roundRect(12, 12, W - 24, H - 24, 16);
  ctx.stroke();
  ctx.strokeStyle = 'rgba(191,243,255,0.8)';
  drawSnowflake(ctx, 46, H / 2, 20, 4);
  drawSnowflake(ctx, W - 46, H / 2, 20, 4);
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.font = `700 66px ${FONT_FAMILY}`;
  ctx.save();
  ctx.shadowColor = 'rgba(80, 230, 255, 0.95)';
  ctx.shadowBlur = 16;
  ctx.fillStyle = '#ffffff';
  ctx.strokeStyle = '#0b1838';
  ctx.lineWidth = 8;
  fitText(ctx, 'FESTIVAL ARENA', W / 2, H / 2 + 4, W - 130, 66, 700, 'both');
  ctx.restore();
}

export function createPortal(q: QualitySettings): PortalHandle {
  const group = new THREE.Group();
  group.name = 'portal';

  const iceMat = createIceMaterial(q, { color: '#c6ecff', emissive: '#2f86e0', emissiveIntensity: 0.55, rim: 1.25 });
  const ice = new THREE.Mesh(iceStructure(q), iceMat);
  ice.castShadow = q.shadows;
  ice.receiveShadow = q.shadows;
  ice.name = 'portal-ice';
  group.add(ice);

  const base = new THREE.Mesh(baseGeometry(), getSharedUberMaterial());
  base.castShadow = q.shadows;
  base.receiveShadow = q.shadows;
  base.name = 'portal-base';
  group.add(base);

  // vortex
  const vUniforms = {
    uTime: envTime,
    uIntensity: { value: 1 },
    uSpeed: { value: 1 },
    uColA: { value: new THREE.Color(PALETTE.auroraTeal).multiplyScalar(1.6) },
    uColB: { value: new THREE.Color(PALETTE.auroraViolet).multiplyScalar(1.7) },
    uColC: { value: new THREE.Color('#e8fbff').multiplyScalar(1.8) },
  };
  const vGeo = new THREE.PlaneGeometry(OPEN_HW * 2, ARCH_Y0 + ARCH_B, 1, 1);
  vGeo.translate(0, (ARCH_Y0 + ARCH_B) / 2, 0);
  const vMat = new THREE.ShaderMaterial({
    uniforms: vUniforms,
    vertexShader: VORTEX_VS,
    fragmentShader: VORTEX_FS,
    defines: q.tier === 'low' ? { ST_LOW: 1 } : {},
    transparent: true,
    depthWrite: false,
    blending: THREE.AdditiveBlending,
    side: THREE.DoubleSide,
    fog: false,
  });
  const vortex = new THREE.Mesh(vGeo, vMat);
  vortex.renderOrder = 2;
  vortex.name = 'portal-vortex';
  group.add(vortex);

  // orbiting ice shards (instanced)
  const nShards = q.tier === 'low' ? 8 : 14;
  const shardMat = createIceMaterial(q, { color: '#d9f6ff', emissive: '#5fd9ff', emissiveIntensity: 1.1, rim: 0.8, physical: false });
  const shardGeo = crystalGeometry(0.075, 0.26, 0.12, 5, 0.8);
  const shardTip = crystalGeometry(0.075, 0.12, 0.08, 5, 0.8);
  shardTip.rotateX(Math.PI);
  const shardMerged = mergePlain([shardGeo.toNonIndexed(), shardTip.toNonIndexed()]);
  if (!shardMerged) throw new Error('shard');
  shardMerged.computeVertexNormals();
  const shards = new THREE.InstancedMesh(shardMerged, shardMat, nShards);
  shards.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
  shards.frustumCulled = false;
  shards.name = 'portal-shards';
  group.add(shards);
  const srnd = rngFrom(99);
  const sh = Array.from({ length: nShards }, (_, i) => ({
    a: (i / nShards) * TAU + srnd() * 0.3,
    r: 2.65 + srnd() * 0.55,
    y: 3.5 + srnd() * 1.3,
    bob: srnd() * TAU,
    spin: 0.6 + srnd() * 1.2,
    s: 0.8 + srnd() * 0.7,
  }));
  const sm = new THREE.Matrix4();
  const sq = new THREE.Quaternion();
  const se = new THREE.Euler();
  const sp = new THREE.Vector3();
  const ss = new THREE.Vector3();
  let orbit = 0;

  // sparkles
  const sparkles = createEmitter({
    count: Math.max(14, Math.round(46 * q.particles)),
    seed: rngFrom(808),
    origin: new THREE.Vector3(0, 0.25, 0),
    spawnRadius: 1.7,
    life: [2.4, 4.6],
    rise: [0.25, 0.75],
    spread: 0.1,
    wind: [0, 0],
    swirl: 0.45,
    size: [0.09, 0.03],
    color0: new THREE.Color(0.45, 1.0, 1.0),
    color1: new THREE.Color(0.72, 0.48, 1.0),
    intensity: 3.2,
    opacity: 1,
    additive: true,
    shape: 'soft',
    fadeIn: 0.15,
    fadeOut: 0.55,
  });
  sparkles.points.name = 'portal-sparkles';
  group.add(sparkles.points);

  // sign (front + back quads sharing one texture)
  const { canvas, ctx } = makeCanvas(512, 128);
  drawSign(ctx);
  const signTex = canvasTexture(canvas, true, 8);
  whenFontReady(() => {
    drawSign(ctx);
    signTex.needsUpdate = true;
  });
  const signMat = new THREE.MeshStandardMaterial({
    map: signTex,
    emissiveMap: signTex,
    emissive: new THREE.Color(1, 1, 1),
    emissiveIntensity: 0.7,
    roughness: 0.5,
    alphaTest: 0.5,
  });
  const top = ARCH_Y0 + ARCH_B + TUBE_R;
  const front = new THREE.PlaneGeometry(2.7, 0.675);
  front.translate(0, 0, 0.04);
  const back = new THREE.PlaneGeometry(2.7, 0.675);
  back.rotateY(Math.PI);
  back.translate(0, 0, -0.04);
  const signGeo = mergePlain([front, back]);
  if (!signGeo) throw new Error('sign');
  const sign = new THREE.Mesh(signGeo, signMat);
  sign.position.set(0, top + 0.42, 0);
  sign.name = 'portal-sign';
  group.add(sign);

  // cyan light pools
  const pools = new PoolBatch();
  pools.add(0, 0, 3.8, 3.0, PALETTE.auroraTeal, 0.55);
  pools.add(0, 0, 1.8, 1.4, '#b28bff', 0.3);
  for (const xs of [-1, 1]) pools.add(xs * PILLAR_X, 0, 1.7, 1.7, '#7fe9ff', 0.4);
  const poolMat = createPoolMaterial();
  const pool = pools.build(poolMat);
  if (pool) group.add(pool);

  let light: THREE.PointLight | null = null;
  if (q.tier !== 'low') {
    light = new THREE.PointLight(new THREE.Color('#5fe6ff'), 7, 10, 2);
    light.position.set(0, 2.2, 0.8);
    light.castShadow = false;
    light.name = 'portal-light';
    group.add(light);
  }
  const baseLight = light ? light.intensity : 0;

  let highlight = false;
  let hl = 0;

  return {
    object: group,
    setHighlight(on: boolean) {
      highlight = on;
    },
    update(dt: number, elapsed: number) {
      setEnvTime(elapsed);
      hl += ((highlight ? 1 : 0) - hl) * Math.min(1, dt * 4);
      const pulse = 0.5 + 0.5 * Math.sin(elapsed * 4.0);
      vUniforms.uIntensity.value = (0.95 + 0.08 * Math.sin(elapsed * 1.7)) * (1 + hl * (0.5 + 0.3 * pulse));
      vUniforms.uSpeed.value = 1 + hl * 0.8;
      iceMat.emissiveIntensity = 0.55 + hl * 0.5 * pulse;
      signMat.emissiveIntensity = 0.7 + hl * (0.6 + 0.6 * pulse);
      sparkles.uniforms.uIntensity.value = 3.2 * (1 + hl * 0.8);
      poolMat.opacity = Math.min(1, 0.78 + 0.1 * Math.sin(elapsed * 1.7) + hl * 0.22);
      if (light) light.intensity = baseLight * (0.92 + 0.08 * Math.sin(elapsed * 1.7) + hl * 0.7);
      orbit += dt * (0.22 + hl * 0.35);
      for (let i = 0; i < nShards; i++) {
        const s = sh[i];
        const a = s.a + orbit;
        sp.set(Math.cos(a) * s.r, s.y + Math.sin(elapsed * 0.9 + s.bob) * 0.18, Math.sin(a) * s.r);
        sq.setFromEuler(se.set(elapsed * s.spin * 0.7 + s.bob, -a, 0.4 + Math.sin(elapsed * 0.6 + s.bob) * 0.5));
        ss.setScalar(s.s);
        shards.setMatrixAt(i, sm.compose(sp, sq, ss));
      }
      shards.instanceMatrix.needsUpdate = true;
    },
    dispose() {
      disposeOwned(group);
    },
  };
}

/**
 * Tree ornaments — 14 catalogue items, each ONE mesh (one draw call) built from merged
 * procedural parts with per-vertex PBR. Local origin = the top of the hook; the body
 * hangs below (y ≤ 0). ~0.55–0.75 m tall so they read on a 10 m tree from 10 m away.
 * Geometries and materials are cached and shared between every instance.
 */
import * as THREE from 'three';
import { toCreasedNormals } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { ORNAMENTS, ORNAMENT_BY_ID, type OrnamentDef, type OrnamentId } from '@snowtogether/shared';
import type { QualitySettings } from '../common';
import {
  FABRIC,
  GeoBuilder,
  TAU,
  createKitMaterial,
  curveOf,
  ellipsoid,
  fabricUV,
  fabricV,
  getFabricAtlas,
  hash1,
  heartShape,
  lathe,
  lerp,
  lin,
  mat,
  seg,
  smoothstep,
  starShape,
  tube,
  type PartSpec,
} from './kit';

const GOLD = '#e9b949';
const SILVER = '#d9dfe8';
const flatUV = (_u: number, _v: number, out: THREE.Vector2) => out.set(0.5, fabricV(FABRIC.flat, 0.5));

// ── shared small parts ──────────────────────────────────────────────────────

/** Wire hook from the origin (apex) down to y = endY. */
function addHook(b: GeoBuilder, endY: number, metal: string, d: number): void {
  const c = curveOf([
    [0, -0.05, 0.026],
    [0, -0.018, 0.031],
    [0, 0, 0.01],
    [0, -0.005, -0.015],
    [0, -0.028, -0.02],
    [0, endY * 0.65, -0.008],
    [0, endY, 0],
  ]);
  b.add(tube(c, { radius: 0.0048, radial: 5, segments: seg(26, d, 10), capStart: true, capEnd: true }), {
    color: metal,
    rough: 0.28,
    metal: 1,
    rim: 0.1,
    uv: flatUV,
  });
}

function addRing(b: GeoBuilder, y: number, r: number, metal: string, d: number): void {
  b.add(new THREE.TorusGeometry(r, r * 0.26, 6, seg(14, d, 8)), { color: metal, rough: 0.3, metal: 1, rim: 0.1, uv: flatUV }, mat(0, y, 0, 0, Math.PI / 2, 0));
}

/** Crown cap of a bauble: fluted metal cylinder with a flared skirt. */
function addCap(b: GeoBuilder, topY: number, r: number, metal: string, d: number): void {
  const h = r * 1.05;
  // lathe profiles run bottom → top so the faces point outward
  const geo = lathe(
    [
      [r * 0.6, topY - h * 1.05],
      [r * 1.08, topY - h],
      [r * 1.0, topY - h * 0.85],
      [r * 0.7, topY - h * 0.55],
      [r * 0.62, topY - h * 0.08],
      [r * 0.55, topY],
    ],
    seg(20, d, 10),
  );
  // flutes
  const pos = geo.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const a = Math.atan2(x, z);
    const k = 1 + 0.06 * Math.cos(a * 10);
    pos.setXYZ(i, x * k, pos.getY(i), z * k);
  }
  geo.computeVertexNormals();
  b.add(geo, { color: metal, rough: 0.25, metal: 1, rim: 0.1, uv: flatUV });
}

// ── mask textures (painted accents) ─────────────────────────────────────────

const maskCache = new Map<string, THREE.CanvasTexture>();

function maskTexture(key: string, w: number, h: number, paint: (g: CanvasRenderingContext2D, w: number, h: number) => void): THREE.CanvasTexture {
  const hit = maskCache.get(key);
  if (hit) return hit;
  const c = document.createElement('canvas');
  c.width = w;
  c.height = h;
  const g = c.getContext('2d')!;
  g.fillStyle = '#000';
  g.fillRect(0, 0, w, h);
  g.fillStyle = '#fff';
  g.strokeStyle = '#fff';
  paint(g, w, h);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.NoColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  t.anisotropy = 4;
  maskCache.set(key, t);
  return t;
}

function paintBaubleBand(id: OrnamentId, g: CanvasRenderingContext2D, w: number, h: number): void {
  const line = (y: number, lw: number) => {
    g.fillRect(0, y - lw / 2, w, lw);
  };
  let s = 1;
  const rnd = () => {
    s = (s * 16807) % 2147483647;
    return s / 2147483647;
  };
  if (id === 'bauble-red') {
    line(h * 0.4, 5);
    line(h * 0.6, 5);
    g.lineWidth = 5;
    g.lineJoin = 'round';
    g.beginPath();
    for (let i = 0; i <= 24; i++) g.lineTo((i / 24) * w, i % 2 ? h * 0.445 : h * 0.555);
    g.stroke();
    for (let i = 0; i < 24; i++) {
      g.beginPath();
      g.arc(((i + 0.5) / 24) * w, h * 0.34, 4, 0, TAU);
      g.arc(((i + 0.5) / 24) * w, h * 0.66, 4, 0, TAU);
      g.fill();
    }
  } else if (id === 'bauble-gold') {
    line(h * 0.39, 3);
    line(h * 0.61, 3);
    g.lineWidth = 3;
    g.lineCap = 'round';
    for (let i = 0; i < 8; i++) {
      const cx = ((i + 0.5) / 8) * w;
      const cy = h * 0.5;
      const r = h * 0.075;
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * TAU;
        g.beginPath();
        g.moveTo(cx, cy);
        g.lineTo(cx + Math.cos(a) * r * 1.6, cy + Math.sin(a) * r);
        g.stroke();
      }
      g.beginPath();
      g.arc(((i + 1) / 8) * w, h * 0.5, 3, 0, TAU);
      g.fill();
    }
    g.globalAlpha = 0.6;
    for (let i = 0; i < 700; i++) {
      const y = h * (0.37 + rnd() * 0.26);
      g.fillRect(rnd() * w, y, 1.5, 1.5);
    }
    g.globalAlpha = 1;
  } else {
    // frost: wavy vine with buds + frosted poles
    line(h * 0.4, 2);
    line(h * 0.6, 2);
    g.lineWidth = 3;
    g.beginPath();
    for (let x = 0; x <= w; x += 4) g.lineTo(x, h * 0.5 + Math.sin((x / w) * TAU * 6) * h * 0.06);
    g.stroke();
    for (let i = 0; i < 12; i++) {
      const x = ((i + 0.25) / 12) * w;
      g.beginPath();
      g.arc(x, h * 0.5 + Math.sin((x / w) * TAU * 6) * h * 0.06 + (i % 2 ? 9 : -9), 4, 0, TAU);
      g.fill();
    }
    for (let i = 0; i < 2600; i++) {
      const t = Math.pow(rnd(), 2.2) * 0.3;
      const y = rnd() < 0.5 ? t * h : h - t * h;
      g.globalAlpha = 0.35 + 0.5 * (1 - t / 0.3);
      g.fillRect(rnd() * w, y, 2, 2);
    }
    g.globalAlpha = 1;
  }
}

// ── ornament builders ───────────────────────────────────────────────────────

interface Built {
  geometry: THREE.BufferGeometry;
  material: THREE.Material;
}

function buildBauble(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const R = 0.27;
  const cy = -0.42;
  const isGold = def.id === 'bauble-gold';
  const isIce = def.id === 'bauble-ice';
  b.add(new THREE.SphereGeometry(R, seg(40, d, 16), seg(28, d, 12)), {
    color: def.color,
    color2: def.accent,
    rough: isGold ? 0.2 : isIce ? 0.1 : 0.28,
    metal: isGold ? 0.92 : isIce ? 0.15 : 0.35,
    rim: 0.15,
  }, mat(0, cy, 0));
  const metal = isIce ? SILVER : GOLD;
  addCap(b, cy + R + 0.035, 0.058, metal, d);
  addRing(b, cy + R + 0.052, 0.02, metal, d);
  addHook(b, cy + R + 0.06, metal, d);
  const mask = maskTexture(def.id, 512, 256, (g, w, h) => paintBaubleBand(def.id, g, w, h));
  return {
    geometry: b.build(),
    material: createKitMaterial({
      physical: true,
      mask,
      clearcoat: 1,
      clearcoatRoughness: 0.04,
      iridescence: isIce ? 0.65 : 0,
      rim: 1,
    }),
  };
}

function extrudeCentered(shape: THREE.Shape, opts: THREE.ExtrudeGeometryOptions, crease = 0.7): THREE.BufferGeometry {
  const g = new THREE.ExtrudeGeometry(shape, opts);
  const depth = opts.depth ?? 0;
  g.translate(0, 0, -depth / 2);
  const out = toCreasedNormals(g, crease);
  g.dispose();
  return out;
}

function buildStar(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const R = 0.3;
  const cy = -0.1 - R - 0.02;
  const body = extrudeCentered(starShape(R, R * 0.44), {
    depth: 0.05,
    bevelEnabled: true,
    bevelThickness: 0.028,
    bevelSize: 0.024,
    bevelSegments: seg(3, d, 2),
    curveSegments: 1,
  });
  b.add(body, { color: def.color, rough: 0.3, metal: 0.45, emis: 3.2, rim: 0.2, uv: flatUV }, mat(0, cy, 0));
  const core = extrudeCentered(starShape(R * 0.42, R * 0.19), {
    depth: 0.1,
    bevelEnabled: true,
    bevelThickness: 0.02,
    bevelSize: 0.012,
    bevelSegments: 2,
    curveSegments: 1,
  });
  b.add(core, { color: def.accent, rough: 0.25, metal: 0.2, emis: 4.5, rim: 0.1, uv: flatUV }, mat(0, cy, 0));
  addRing(b, -0.092, 0.018, GOLD, d);
  addHook(b, -0.085, GOLD, d);
  return { geometry: b.build(), material: createKitMaterial({ physical: true, clearcoat: 0.6, rim: 1 }) };
}

function buildCane(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  // crook arc centred at (cr, -cr): its apex becomes the hook point (origin) after
  // shifting by -cr; the short end hangs at x = -cr, the shaft at x = +cr.
  const pts: THREE.Vector3[] = [];
  const cr = 0.095;
  pts.push(new THREE.Vector3(0, -0.16, 0));
  for (let i = 0; i <= 14; i++) {
    const a = Math.PI - (i / 14) * Math.PI; // from left (π) over the top to right (0)
    pts.push(new THREE.Vector3(cr + Math.cos(a) * cr, -cr + Math.sin(a) * cr, 0));
  }
  pts.push(new THREE.Vector3(cr * 2, -0.3, 0));
  pts.push(new THREE.Vector3(cr * 2, -0.72, 0));
  const curve = new THREE.CatmullRomCurve3(pts, false, 'centripetal');
  b.add(
    tube(curve, { radius: 0.042, radial: seg(16, d, 8), segments: seg(80, d, 30), capStart: true, capEnd: true, up: new THREE.Vector3(0, 0, 1) }),
    { color: def.accent, color2: def.color, rough: 0.3, metal: 0, rim: 0.2 },
    mat(-cr, 0, 0),
  );
  const mask = maskTexture('cane', 512, 64, (g, w, h) => {
    const img = g.getImageData(0, 0, w, h);
    const N = 10;
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const f = ((x / w) * N + y / h) % 1;
        const main = smoothstep(0.0, 0.03, f) * (1 - smoothstep(0.34, 0.37, f));
        const thin = smoothstep(0.52, 0.54, f) * (1 - smoothstep(0.6, 0.62, f));
        const v = Math.max(main, thin * 0.95);
        const o = (y * w + x) * 4;
        img.data[o] = img.data[o + 1] = img.data[o + 2] = Math.round(v * 255);
        img.data[o + 3] = 255;
      }
    }
    g.putImageData(img, 0, 0);
  });
  return { geometry: b.build(), material: createKitMaterial({ physical: true, mask, clearcoat: 1, clearcoatRoughness: 0.06, rim: 1 }) };
}

function buildSnowflake(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const R = 0.31;
  const cy = -0.1 - R;
  const arm = (len: number, w: number) => {
    const g = new THREE.CylinderGeometry(w, w, len, 4, 1);
    g.rotateY(Math.PI / 4);
    g.scale(1, 1, 0.55);
    g.translate(0, len / 2, 0);
    return g;
  };
  const spec = (c: string, e: number): PartSpec => ({ color: c, rough: 0.14, metal: 0.1, emis: e, rim: 0.3, uv: flatUV });
  for (let k = 0; k < 6; k++) {
    const a = (k / 6) * TAU;
    const base = new THREE.Matrix4().makeTranslation(0, cy, 0).multiply(new THREE.Matrix4().makeRotationZ(a));
    b.add(arm(R, 0.022), spec(def.color, 1.7), base.clone());
    for (const [at, len] of [
      [0.11, 0.1],
      [0.19, 0.075],
      [0.25, 0.045],
    ] as [number, number][]) {
      for (const side of [-1, 1]) {
        const m = base.clone().multiply(mat(0, at, 0, 0, 0, side * 1.05));
        b.add(arm(len, 0.014), spec(def.accent, 2.6), m);
      }
    }
    b.add(new THREE.OctahedronGeometry(0.03, 0), spec(def.accent, 3.0), base.clone().multiply(mat(0, R, 0, 0, 0, 0, 1, 1.4, 0.6)));
  }
  b.add(new THREE.CylinderGeometry(0.07, 0.07, 0.03, 6), spec(def.accent, 2.4), mat(0, cy, 0, Math.PI / 2, 0, 0));
  b.add(new THREE.CylinderGeometry(0.035, 0.035, 0.05, 6), spec(def.color, 3.2), mat(0, cy, 0, Math.PI / 2, Math.PI / 6, 0));
  addRing(b, -0.088, 0.018, SILVER, d);
  addHook(b, -0.08, SILVER, d);
  return { geometry: b.build(), material: createKitMaterial({ physical: true, clearcoat: 0.5, rim: 1 }) };
}

function buildBell(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const k = 1.3;
  const top = -0.12;
  const prof: [number, number][] = [
    [0.0, 0.0],
    [0.045, -0.003],
    [0.075, -0.018],
    [0.09, -0.05],
    [0.097, -0.1],
    [0.108, -0.155],
    [0.13, -0.2],
    [0.16, -0.232],
    [0.178, -0.248],
    [0.176, -0.262],
    [0.16, -0.255],
    [0.13, -0.225],
    [0.09, -0.15],
    [0.06, -0.06],
    [0.0, -0.04],
  ]
    .map(([r, y]) => [r * k, top + y * k] as [number, number])
    .reverse(); // inner cavity first, then up the outside → outward-facing
  b.add(lathe(prof, seg(36, d, 14)), { color: def.color, rough: 0.16, metal: 1, rim: 0.15, uv: flatUV });
  // clapper
  b.add(new THREE.SphereGeometry(0.045, 12, 10), { color: '#a9b2bf', rough: 0.3, metal: 1, uv: flatUV }, mat(0, top - 0.3, 0));
  // crown loop
  b.add(new THREE.TorusGeometry(0.026, 0.008, 6, 14), { color: def.color, rough: 0.2, metal: 1, uv: flatUV }, mat(0, top + 0.02, 0, 0, Math.PI / 2, 0));
  // bow (accent)
  const bow: PartSpec = { color: def.accent, rough: 0.45, metal: 0, rim: 0.7, uv: fabricUV(FABRIC.grain, 2, 1) };
  const by = top - 0.035;
  const bz = 0.075;
  b.add(new THREE.TorusGeometry(0.048, 0.014, 6, 16), bow, mat(-0.05, by + 0.012, bz, 0, 0.25, 0.5, 1, 0.75, 0.45));
  b.add(new THREE.TorusGeometry(0.048, 0.014, 6, 16), bow, mat(0.05, by + 0.012, bz, 0, -0.25, -0.5, 1, 0.75, 0.45));
  b.add(ellipsoid(0.024, 0.02, 0.018, 10, 8), bow, mat(0, by, bz + 0.004));
  b.add(new THREE.BoxGeometry(0.03, 0.12, 0.008), bow, mat(-0.025, by - 0.06, bz + 0.012, -0.12, 0, -0.32));
  b.add(new THREE.BoxGeometry(0.03, 0.12, 0.008), bow, mat(0.025, by - 0.06, bz + 0.012, -0.12, 0, 0.32));
  addHook(b, top + 0.03, SILVER, d);
  return {
    geometry: b.build(),
    material: createKitMaterial({ physical: true, clearcoat: 0.35, normalMap: getFabricAtlas(), normalScale: 0.5, rim: 1 }),
  };
}

function gingerbreadShape(): THREE.Shape {
  const s = new THREE.Shape();
  const headA0 = Math.atan2(0.08 - 0.17, 0.045);
  s.moveTo(0.045, 0.08);
  s.absarc(0, 0.17, 0.105, headA0, Math.PI - headA0, false);
  s.lineTo(-0.13, 0.068);
  s.absarc(-0.172, 0.024, 0.048, Math.PI / 2, (3 * Math.PI) / 2, false);
  s.lineTo(-0.098, -0.02);
  s.lineTo(-0.108, -0.11);
  s.lineTo(-0.165, -0.235);
  s.absarc(-0.105, -0.24, 0.06, Math.PI + 0.08, TAU, false);
  s.lineTo(-0.02, -0.145);
  s.quadraticCurveTo(0, -0.125, 0.02, -0.145);
  s.lineTo(0.045, -0.24);
  s.absarc(0.105, -0.24, 0.06, Math.PI, TAU - 0.08, false);
  s.lineTo(0.108, -0.11);
  s.lineTo(0.098, -0.02);
  s.lineTo(0.172, -0.024);
  s.absarc(0.172, 0.024, 0.048, -Math.PI / 2, Math.PI / 2, false);
  s.lineTo(0.13, 0.068);
  s.lineTo(0.045, 0.08);
  return s;
}

function buildGingerbread(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const k = 1.08;
  const depth = 0.05;
  const bevel = 0.02;
  const oy = -0.1 - 0.275 * k - 0.03;
  const root = mat(0, oy, 0, 0, 0, 0, k, k, k);
  const cookie = extrudeCentered(gingerbreadShape(), {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: 0.016,
    bevelSegments: seg(2, d, 1),
    curveSegments: seg(6, d, 4),
  }, 0.9);
  b.add(cookie, {
    color: (p, _n, out) => {
      // toasted edges
      out.set(def.color);
      const edge = smoothstep(0.02, 0.045, Math.abs(p.z));
      out.multiplyScalar(1 - 0.25 * edge);
    },
    rough: 0.82,
    rim: 0.3,
    uv: fabricUV(FABRIC.grain, 4, 3),
  }, root);
  const front = depth / 2 + bevel + 0.002;
  const icing: PartSpec = { color: def.accent, rough: 0.38, rim: 0.4, uv: flatUV };
  const line = (pts: [number, number][]) => {
    const c = curveOf(pts.map(([x, y]) => [x, y, front] as [number, number, number]), 0.3);
    b.add(tube(c, { radius: 0.0085, radial: 6, segments: seg(pts.length * 6, d, 8), capStart: true, capEnd: true }), icing, root);
  };
  // smile
  const smile: [number, number][] = [];
  for (let i = 0; i <= 6; i++) {
    const a = Math.PI + 0.55 + (i / 6) * (Math.PI - 1.1);
    smile.push([Math.cos(a) * 0.045, 0.158 + Math.sin(a) * 0.045]);
  }
  line(smile);
  // wrists and ankles
  line([[-0.15, 0.065], [-0.135, 0.04], [-0.15, 0.02], [-0.135, 0.0], [-0.15, -0.018]]);
  line([[0.15, 0.065], [0.135, 0.04], [0.15, 0.02], [0.135, 0.0], [0.15, -0.018]]);
  line([[-0.155, -0.2], [-0.13, -0.215], [-0.11, -0.195], [-0.09, -0.215], [-0.065, -0.2]]);
  line([[0.155, -0.2], [0.13, -0.215], [0.11, -0.195], [0.09, -0.215], [0.065, -0.2]]);
  // eyes
  for (const x of [-0.036, 0.036]) b.add(ellipsoid(0.014, 0.016, 0.008, 10, 8), icing, root.clone().multiply(mat(x, 0.19, front)));
  // gumdrop buttons
  const gum = ['#e63950', '#2ecc71', '#e63950'];
  [0.035, -0.025, -0.085].forEach((y, i) =>
    b.add(ellipsoid(0.02, 0.018, 0.012, 12, 8), { color: gum[i], rough: 0.25, rim: 0.3, emis: 0.05, uv: flatUV }, root.clone().multiply(mat(0, y, front + 0.002))),
  );
  // ribbon loop
  const loop = curveOf([
    [0.02, -0.1, 0],
    [0.03, -0.04, 0],
    [0, 0, 0],
    [-0.03, -0.04, 0],
    [-0.02, -0.1, 0],
  ]);
  b.add(tube(loop, { radius: 0.006, radial: 5, segments: 16 }), { color: '#d7263d', rough: 0.5, rim: 0.4, uv: flatUV });
  return {
    geometry: b.build(),
    material: createKitMaterial({ physical: true, normalMap: getFabricAtlas(), normalScale: 1.0, ao: 0.6, rim: 1 }),
  };
}

function buildHeart(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const size = 0.48;
  const depth = 0.06;
  const bevel = 0.05;
  const oy = -0.1 - 0.55 * (size / 2) - 0.03;
  const root = mat(0, oy, 0);
  const shape = heartShape(size);
  const body = extrudeCentered(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness: bevel,
    bevelSize: 0.04,
    bevelSegments: seg(3, d, 2),
    curveSegments: seg(14, d, 8),
  }, 1.2);
  b.add(body, { color: def.color, rough: 0.95, rim: 0.9, uv: fabricUV(FABRIC.fur, 3, 2) }, root);
  // stitches along an inset outline on both faces
  const inset = heartShape(size * 0.8);
  const pts = inset.getSpacedPoints(seg(30, d, 18));
  const face = depth / 2 + bevel * 0.92;
  const stitch: PartSpec = { color: def.accent, rough: 0.8, rim: 0.6, uv: fabricUV(FABRIC.grain, 1, 1) };
  for (let i = 0; i < pts.length - 1; i += 1) {
    const p = pts[i];
    const q = pts[i + 1];
    const ang = Math.atan2(q.y - p.y, q.x - p.x);
    const mx = (p.x + q.x) / 2;
    const my = (p.y + q.y) / 2 - size * 0.02;
    for (const z of [face, -face]) {
      const g = new THREE.CapsuleGeometry(0.0055, 0.012, 1, 4);
      b.add(g, stitch, root.clone().multiply(mat(mx, my, z, 0, 0, ang - Math.PI / 2)));
    }
  }
  // twine loop from the notch
  const ny = oy + 0.55 * (size / 2);
  const loop = curveOf([
    [0.018, ny - 0.01, 0],
    [0.03, ny + 0.04, 0],
    [0, -0.002, 0],
    [-0.03, ny + 0.04, 0],
    [-0.018, ny - 0.01, 0],
  ]);
  b.add(tube(loop, { radius: 0.0055, radial: 5, segments: 18 }), { color: '#c9a66b', rough: 0.9, rim: 0.3, uv: flatUV });
  return {
    geometry: b.build(),
    material: createKitMaterial({
      physical: true,
      normalMap: getFabricAtlas(),
      normalScale: 0.7,
      ao: 0.5,
      sheen: 1,
      sheenColor: new THREE.Color(def.color).lerp(new THREE.Color('#ffffff'), 0.55),
      sheenRoughness: 0.55,
      rim: 1,
    }),
  };
}

function buildPinecone(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const topY = -0.13;
  const L = 0.46;
  const body = lin(def.color);
  const tip = lin(def.color).lerp(lin('#c08a55'), 0.55);
  const snow = lin(def.accent);
  // core
  b.add(ellipsoid(0.085, L * 0.5, 0.085, 14, 12), { color: lin(def.color).multiplyScalar(0.55), rough: 0.9, uv: flatUV }, mat(0, topY - L * 0.48, 0));
  const n = seg(78, d, 40);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const prof = (f: number) => 0.155 * Math.pow(Math.sin(Math.PI * Math.min(1, 0.14 + f * 0.92)), 0.72);
  const center = new THREE.Vector3();
  const out = new THREE.Vector3();
  for (let i = 0; i < n; i++) {
    const f = (i + 0.5) / n;
    const y = topY - 0.03 - f * L;
    const rc = prof(f);
    const a = i * golden;
    const sc = 0.45 + 1.15 * (rc / 0.155);
    out.set(Math.sin(a), 0, Math.cos(a));
    center.set(out.x * rc * 0.62, y, out.z * rc * 0.62);
    const len = 0.055 * sc;
    const geo = ellipsoid(0.045 * sc, 0.013 * sc, len, 9, 6);
    // cup the scale (tips curl up) and make it wedge shaped
    const pa = geo.getAttribute('position');
    for (let v = 0; v < pa.count; v++) {
      const x = pa.getX(v);
      const yy = pa.getY(v);
      const z = pa.getZ(v);
      const t = (z / len) * 0.5 + 0.5;
      pa.setXYZ(v, x * (0.55 + 0.6 * t), yy + t * t * 0.018 * sc, z);
    }
    geo.computeVertexNormals();
    const tilt = -0.55; // tips point down/outward
    const m = mat(center.x, center.y, center.z, 0, a, 0).multiply(mat(0, 0, len * 0.55, tilt, 0, 0));
    const cx = center.x;
    const cz = center.z;
    const ox = out.x;
    const oz = out.z;
    b.add(geo, {
      color: (p, nn, c) => {
        const radial = (p.x - cx) * ox + (p.z - cz) * oz;
        const t = smoothstep(len * 0.6, len * 1.45, radial);
        c.copy(body).lerp(tip, t);
        const snowy = smoothstep(0.25, 0.6, nn.y) * smoothstep(len * 0.9, len * 1.4, radial) * (f < 0.85 ? 1 : 0.3);
        c.lerp(snow, snowy);
      },
      rough: 0.85,
      rim: 0.35,
      uv: fabricUV(FABRIC.grain, 1, 1),
    }, m);
  }
  // stem, twine and a small red bow
  b.add(new THREE.CylinderGeometry(0.016, 0.022, 0.05, 8), { color: '#5a3a22', rough: 0.9, uv: flatUV }, mat(0, topY + 0.005, 0));
  const loop = curveOf([
    [0.012, topY + 0.02, 0],
    [0.03, topY * 0.45, 0],
    [0, 0, 0],
    [-0.03, topY * 0.45, 0],
    [-0.012, topY + 0.02, 0],
  ]);
  b.add(tube(loop, { radius: 0.005, radial: 5, segments: 18 }), { color: '#c9a66b', rough: 0.9, uv: flatUV });
  const bow: PartSpec = { color: '#c8102e', rough: 0.45, rim: 0.6, uv: flatUV };
  b.add(new THREE.TorusGeometry(0.03, 0.009, 5, 12), bow, mat(-0.03, topY + 0.01, 0.03, 0, 0.3, 0.5, 1, 0.75, 0.5));
  b.add(new THREE.TorusGeometry(0.03, 0.009, 5, 12), bow, mat(0.03, topY + 0.01, 0.03, 0, -0.3, -0.5, 1, 0.75, 0.5));
  b.add(ellipsoid(0.014, 0.012, 0.012, 8, 6), bow, mat(0, topY + 0.004, 0.035));
  return {
    geometry: b.build(),
    material: createKitMaterial({ physical: false, normalMap: getFabricAtlas(), normalScale: 0.8, ao: 0.5, rim: 1 }),
  };
}

function fixLatheSeam(geo: THREE.BufferGeometry, rows: number, segments: number): void {
  const nor = geo.getAttribute('normal');
  const v = new THREE.Vector3();
  const w = new THREE.Vector3();
  for (let j = 0; j < rows; j++) {
    const a = j;
    const b = segments * rows + j;
    v.fromBufferAttribute(nor, a);
    w.fromBufferAttribute(nor, b);
    v.add(w).normalize();
    nor.setXYZ(a, v.x, v.y, v.z);
    nor.setXYZ(b, v.x, v.y, v.z);
  }
}

function buildIcicle(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const top = -0.11;
  const L = 0.62;
  const rows = seg(44, d, 20);
  const radial = seg(28, d, 12);
  const mk = (rScale: number) => {
    const pts: THREE.Vector2[] = [];
    for (let j = 0; j < rows; j++) {
      const t = j / (rows - 1); // 0 tip → 1 top
      const y = top - L * (1 - t);
      let r = 0.078 * Math.pow(t, 0.85) * (1 + 0.1 * Math.sin(t * 26)) * rScale;
      if (j === 0) r = 0.0;
      pts.push(new THREE.Vector2(r, y));
    }
    const geo = new THREE.LatheGeometry(pts, radial);
    const pos = geo.getAttribute('position');
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i);
      const y = pos.getY(i);
      const z = pos.getZ(i);
      const a = Math.atan2(x, z);
      const k = 1 + 0.12 * Math.cos(a * 5 + (y - top) * 16);
      pos.setXYZ(i, x * k, y, z * k);
    }
    geo.computeVertexNormals();
    fixLatheSeam(geo, rows, radial);
    return geo;
  };
  // glowing core first (drawn before the glassy shell)
  b.add(mk(0.38), {
    color: def.accent,
    rough: 0.2,
    uv: flatUV,
    pbr: (p, _n, o) => o.set(0.2, 0, lerp(4.2, 1.6, (p.y - (top - L)) / L), 0),
  });
  b.add(mk(1), {
    color: def.color,
    rough: 0.05,
    rim: 0.6,
    uv: flatUV,
    pbr: (p, _n, o) => o.set(0.05, 0, lerp(1.9, 0.5, (p.y - (top - L)) / L), 0.6),
  });
  // cap + ring + hook
  b.add(
    lathe([
      [0.05, top - 0.01],
      [0.085, top + 0.004],
      [0.07, top + 0.02],
      [0.03, top + 0.03],
    ], seg(20, d, 10)),
    { color: SILVER, rough: 0.22, metal: 1, uv: flatUV },
  );
  addRing(b, top + 0.045, 0.018, SILVER, d);
  addHook(b, top + 0.05, SILVER, d);
  return {
    geometry: b.build(),
    material: createKitMaterial({ physical: true, clearcoat: 1, clearcoatRoughness: 0.03, transparent: true, opacity: 0.86, rim: 1 }),
  };
}

function buildLantern(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const top = -0.115;
  const H = 0.34;
  const rows = seg(26, d, 14);
  const radial = seg(48, d, 24);
  const pts: THREE.Vector2[] = [];
  for (let j = 0; j < rows; j++) {
    const t = j / (rows - 1); // 0 bottom → 1 top
    const r = 0.175 * Math.pow(Math.sin(Math.PI * (0.1 + 0.8 * t)), 0.7);
    pts.push(new THREE.Vector2(r, top - H + t * H));
  }
  const paper = new THREE.LatheGeometry(pts, radial);
  const pos = paper.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const z = pos.getZ(i);
    const a = Math.atan2(x, z);
    const k = 1 + 0.035 * Math.abs(Math.sin(a * 6));
    pos.setXYZ(i, x * k, pos.getY(i), z * k);
  }
  paper.computeVertexNormals();
  fixLatheSeam(paper, rows, radial);
  b.add(paper, { color: def.color, color2: def.accent, rough: 0.85, emis: 2.3, rim: 0.5 });
  const lacquer = '#3a1708';
  const capSpec: PartSpec = { color: lacquer, color2: lacquer, rough: 0.35, metal: 0.1, rim: 0.3 };
  b.add(new THREE.CylinderGeometry(0.07, 0.085, 0.035, seg(20, d, 10)), capSpec, mat(0, top - 0.004, 0));
  b.add(new THREE.CylinderGeometry(0.085, 0.07, 0.035, seg(20, d, 10)), capSpec, mat(0, top - H + 0.004, 0));
  b.add(new THREE.TorusGeometry(0.082, 0.007, 5, seg(22, d, 10)), { color: GOLD, rough: 0.3, metal: 1, rim: 0.1 }, mat(0, top - H - 0.012, 0, Math.PI / 2, 0, 0));
  // tassel
  const red = '#c0392b';
  b.add(new THREE.SphereGeometry(0.026, 10, 8), { color: GOLD, rough: 0.3, metal: 1 }, mat(0, top - H - 0.045, 0));
  const tas = lathe([
    [0.0, top - H - 0.22],
    [0.046, top - H - 0.215],
    [0.04, top - H - 0.16],
    [0.03, top - H - 0.09],
    [0.012, top - H - 0.06],
  ], seg(20, d, 10));
  const tp = tas.getAttribute('position');
  for (let i = 0; i < tp.count; i++) {
    const x = tp.getX(i);
    const z = tp.getZ(i);
    const a = Math.atan2(x, z);
    const k = 1 + 0.14 * Math.abs(Math.sin(a * 9));
    tp.setXYZ(i, x * k, tp.getY(i), z * k);
  }
  tas.computeVertexNormals();
  b.add(tas, { color: red, rough: 0.7, rim: 0.6, emis: 0.15 });
  // cord
  const cord = curveOf([
    [0, top + 0.012, 0],
    [0, -0.05, 0.006],
    [0, -0.02, 0.012],
    [0, 0, 0],
  ]);
  b.add(tube(cord, { radius: 0.006, radial: 5, segments: 12, capEnd: true }), { color: red, rough: 0.6, rim: 0.3 });
  const mask = maskTexture('lantern', 512, 256, (g, w, h) => {
    for (let k = 0; k < 12; k++) g.fillRect((k / 12) * w - 1.5, 0, 3, h);
    for (const y of [0.1, 0.9]) g.fillRect(0, h * y - 5, w, 10);
    for (const y of [0.17, 0.83]) g.fillRect(0, h * y - 1, w, 2);
    g.lineWidth = 3;
    for (let i = 0; i < 3; i++) {
      const cx = ((i + 0.5) / 3) * w;
      const cy = h * 0.5;
      g.beginPath();
      g.arc(cx, cy, h * 0.13, 0, TAU);
      g.stroke();
      for (let k = 0; k < 8; k++) {
        const a = (k / 8) * TAU;
        g.beginPath();
        g.arc(cx + Math.cos(a) * h * 0.075, cy + Math.sin(a) * h * 0.075, 3.5, 0, TAU);
        g.fill();
      }
    }
  });
  return { geometry: b.build(), material: createKitMaterial({ physical: false, mask, rim: 1 }) };
}

/** Hanging clay diya on three brass chains, with painted gold motifs and a lit wick. */
function buildDiya(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  const base = -0.5; // bowl bottom
  // Clay bowl: one lathe running up the outside, over the rim and down the inside,
  // then pinched into a spout along +z (the classic teardrop diya).
  const profile: [number, number][] = [
    [0, 0],
    [0.06, 0],
    [0.085, 0.004],
    [0.12, 0.02],
    [0.15, 0.045],
    [0.168, 0.072],
    [0.176, 0.092],
    [0.172, 0.104],
    [0.16, 0.108],
    [0.148, 0.098],
    [0.125, 0.075],
    [0.09, 0.055],
    [0.04, 0.046],
    [0, 0.045],
  ];
  const radial = seg(48, d, 24);
  const bowl = new THREE.LatheGeometry(
    profile.map(([r, y]) => new THREE.Vector2(r, y)),
    radial,
  );
  const pos = bowl.getAttribute('position');
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const spout = Math.pow(Math.max(0, Math.cos(Math.atan2(x, z))), 8);
    const k = 1 + 0.6 * spout * smoothstep(0, 0.09, y);
    pos.setXYZ(i, x * k, base + y + 0.018 * spout * smoothstep(0.06, 0.1, y), z * k);
  }
  bowl.computeVertexNormals();
  fixLatheSeam(bowl, profile.length, radial);
  b.add(bowl, { color: def.accent, color2: GOLD, rough: 0.85, rim: 0.35 });
  // oil, and a cotton wick lying in the spout
  b.add(new THREE.CircleGeometry(0.127, seg(32, d, 16)), { color: '#5a3208', rough: 0.12, rim: 0.2, uv: flatUV }, mat(0, base + 0.082, 0, -Math.PI / 2, 0, 0));
  const wick = curveOf([
    [0, base + 0.085, 0.14],
    [0, base + 0.104, 0.2],
    [0, base + 0.128, 0.238],
  ]);
  b.add(tube(wick, { radius: 0.0085, radial: 6, segments: 10, capStart: true, capEnd: true }), { color: '#efe2c4', rough: 0.95, rim: 0.3, uv: flatUV });
  // flame: white-hot at the wick, flame-coloured body, deep orange tip
  const fy = base + 0.13;
  const fz = 0.24;
  const flameH = 0.12;
  const flame = lathe(
    [
      [0, 0],
      [0.017, 0.008],
      [0.026, 0.03],
      [0.026, 0.05],
      [0.019, 0.075],
      [0.008, 0.1],
      [0, flameH],
    ],
    seg(16, d, 8),
    24,
  );
  const core = lin('#fff6d8');
  const body = lin(def.color);
  const tip = lin('#ff5a14');
  b.add(
    flame,
    {
      color: (p, _n, c) => {
        const t = Math.min(1, Math.max(0, (p.y - fy) / flameH));
        if (t < 0.45) c.copy(core).lerp(body, t / 0.45);
        else c.copy(body).lerp(tip, (t - 0.45) / 0.55);
      },
      emis: 4.5,
      rough: 0.5,
      rim: 0,
      uv: flatUV,
    },
    mat(0, fy, fz),
  );
  // brass hook, ring, hub and three chains to the rim (none over the spout)
  const brass: PartSpec = { color: GOLD, rough: 0.3, metal: 1, rim: 0.1, uv: flatUV };
  addHook(b, -0.07, GOLD, d);
  addRing(b, -0.085, 0.02, GOLD, d);
  const hub = -0.112;
  b.add(new THREE.SphereGeometry(0.016, 10, 8), brass, mat(0, hub, 0));
  const rimY = base + 0.106;
  for (const a of [Math.PI / 3, Math.PI, (5 * Math.PI) / 3]) {
    const ax = Math.sin(a) * 0.162;
    const az = Math.cos(a) * 0.162;
    const chain = curveOf([
      [0, hub, 0],
      [ax * 0.5, (hub + rimY) / 2, az * 0.5],
      [ax, rimY, az],
    ]);
    b.add(tube(chain, { radius: 0.0036, radial: 4, segments: 8 }), brass);
    b.add(new THREE.SphereGeometry(0.009, 8, 6), brass, mat(ax, rimY + 0.002, az));
  }
  // painted motifs: a gold rim and a band of hanging triangles with dots on the outer wall
  const n = profile.length - 1;
  const mask = maskTexture('diya', 512, 256, (g, w, h) => {
    const yOf = (j: number) => (1 - j / n) * h; // lathe v runs along the profile, canvas y is flipped
    g.fillRect(0, yOf(8), w, yOf(6) - yOf(8));
    const top = yOf(5);
    const bot = yOf(3);
    g.fillRect(0, top - 2, w, 3);
    const k = 16;
    for (let i = 0; i < k; i++) {
      const x0 = (i / k) * w;
      g.beginPath();
      g.moveTo(x0 + 3, top);
      g.lineTo(x0 + w / k - 3, top);
      g.lineTo(x0 + w / k / 2, top + (bot - top) * 0.62);
      g.closePath();
      g.fill();
      g.beginPath();
      g.arc(x0, top + (bot - top) * 0.78, 3.2, 0, TAU);
      g.fill();
    }
  });
  return { geometry: b.build(), material: createKitMaterial({ physical: false, mask, rim: 1 }) };
}

/** One marigold (genda phool) pom-pom: ruffled petals packed around a darker core. */
function addMarigold(b: GeoBuilder, cy: number, R: number, base: THREE.Color, edge: THREE.Color, d: number, seed: number): void {
  b.add(ellipsoid(R * 0.74, R * 0.7, R * 0.74, seg(14, d, 8), seg(10, d, 6)), { color: base.clone().multiplyScalar(0.55), rough: 0.9, rim: 0.2, uv: flatUV }, mat(0, cy, 0));
  const n = seg(64, d, 30);
  const golden = Math.PI * (3 - Math.sqrt(5));
  const up = new THREE.Vector3(0, 1, 0);
  const dir = new THREE.Vector3();
  const q = new THREE.Quaternion();
  const spin = new THREE.Quaternion();
  const one = new THREE.Vector3(1, 1, 1);
  for (let i = 0; i < n; i++) {
    const h = hash1(i * 7.13 + seed * 31.7);
    const yy = 1 - (2 * (i + 0.5)) / n;
    const rr = Math.sqrt(Math.max(0, 1 - yy * yy));
    const a = i * golden + seed;
    dir.set(Math.sin(a) * rr, yy, Math.cos(a) * rr);
    const size = R * (0.42 + 0.14 * h);
    const petal = ellipsoid(size, size * 0.15, size * 0.75, 6, 4);
    // frilly edges that curl outward
    const pa = petal.getAttribute('position');
    for (let v = 0; v < pa.count; v++) {
      const x = pa.getX(v);
      const z = pa.getZ(v);
      const e = Math.min(1, Math.hypot(x / size, z / (size * 0.75)));
      const frill = Math.sin(Math.atan2(x, z) * 5 + h * 6) * 0.12 + e * 0.2;
      pa.setY(v, pa.getY(v) + frill * size * e);
    }
    petal.computeVertexNormals();
    q.setFromUnitVectors(up, dir).multiply(spin.setFromAxisAngle(up, h * TAU));
    const off = R * (0.76 + 0.1 * h);
    const shade = 0.72 + 0.28 * h;
    b.add(
      petal,
      {
        color: (p, _n, c) => {
          // saturated petals; only the outermost frills catch a lighter edge
          const r = Math.hypot(p.x, p.y - cy, p.z) / R;
          c.copy(base).lerp(edge, 0.45 * smoothstep(0.98, 1.15, r)).multiplyScalar(shade);
        },
        rough: 0.78,
        rim: 0.25,
        uv: flatUV,
      },
      new THREE.Matrix4().compose(new THREE.Vector3(dir.x * off, cy + dir.y * off, dir.z * off), q, one),
    );
  }
}

/** A short marigold string (genda phool ladi): leaves, three flowers on a red thread, a bead and tassel. */
function buildMarigold(def: OrnamentDef, d: number): Built {
  const b = new GeoBuilder();
  addHook(b, -0.055, GOLD, d);
  addRing(b, -0.068, 0.016, GOLD, d);
  const red = '#b3261e';
  const thread = curveOf([
    [0, -0.08, 0],
    [0, -0.35, 0.003],
    [0, -0.63, 0],
  ]);
  b.add(tube(thread, { radius: 0.0045, radial: 5, segments: 24, capEnd: true }), { color: red, rough: 0.7, rim: 0.3, uv: flatUV });
  const leafDark = lin('#2e6b2a');
  const leafLight = lin('#5d9b3a');
  const leaf: PartSpec = {
    color: (p, _n, c) => c.copy(leafDark).lerp(leafLight, smoothstep(0.02, 0.08, Math.abs(p.x))),
    rough: 0.55,
    rim: 0.4,
    uv: flatUV,
  };
  b.add(ellipsoid(0.055, 0.007, 0.022, 12, 6), leaf, mat(0.048, -0.1, 0, 0, 0, -0.55));
  b.add(ellipsoid(0.055, 0.007, 0.022, 12, 6), leaf, mat(-0.048, -0.1, 0, 0, 0, 0.55));
  // orange, golden, orange — like a real garland
  const orange = lin(def.color);
  const golden = lin(def.accent);
  addMarigold(b, -0.19, 0.085, orange, golden, d, 1);
  addMarigold(b, -0.37, 0.095, lin('#ffae00'), golden, d, 2);
  addMarigold(b, -0.545, 0.082, orange, golden, d, 3);
  b.add(new THREE.SphereGeometry(0.02, 10, 8), { color: GOLD, rough: 0.3, metal: 1, rim: 0.1, uv: flatUV }, mat(0, -0.64, 0));
  const tassel = lathe(
    [
      [0, -0.75],
      [0.03, -0.745],
      [0.026, -0.7],
      [0.018, -0.67],
      [0.008, -0.652],
    ],
    seg(16, d, 8),
  );
  b.add(tassel, { color: red, rough: 0.7, rim: 0.6, uv: flatUV });
  return { geometry: b.build(), material: createKitMaterial({ physical: false, rim: 1 }) };
}

// ── caches & public API ─────────────────────────────────────────────────────

const builtCache = new Map<string, Built>();

function detailBucket(q?: QualitySettings): number {
  const d = q?.detail ?? 1;
  return d >= 0.9 ? 1 : d >= 0.7 ? 0.8 : 0.6;
}

function getBuilt(requested: OrnamentId, d: number): Built {
  // unknown ids (e.g. a newer server catalogue) fall back to the first ornament
  const id: OrnamentId = ORNAMENT_BY_ID[requested] ? requested : ORNAMENTS[0].id;
  const key = `${id}|${d}`;
  const hit = builtCache.get(key);
  if (hit) return hit;
  const def = ORNAMENT_BY_ID[id];
  let built: Built;
  switch (def.kind) {
    case 'bauble':
      built = buildBauble(def, d);
      break;
    case 'star':
      built = buildStar(def, d);
      break;
    case 'cane':
      built = buildCane(def, d);
      break;
    case 'snowflake':
      built = buildSnowflake(def, d);
      break;
    case 'bell':
      built = buildBell(def, d);
      break;
    case 'gingerbread':
      built = buildGingerbread(def, d);
      break;
    case 'heart':
      built = buildHeart(def, d);
      break;
    case 'pinecone':
      built = buildPinecone(def, d);
      break;
    case 'icicle':
      built = buildIcicle(def, d);
      break;
    case 'diya':
      built = buildDiya(def, d);
      break;
    case 'marigold':
      built = buildMarigold(def, d);
      break;
    case 'lantern':
    default:
      built = buildLantern(def, d);
      break;
  }
  built.geometry.computeBoundingSphere();
  builtCache.set(key, built);
  return built;
}

/**
 * A ready-to-hang ornament. Origin = hook apex, body below (y ≤ 0).
 * Geometry/material are shared — do not dispose them per instance.
 */
export function createOrnament(itemId: OrnamentId, q?: QualitySettings): THREE.Object3D {
  const built = getBuilt(itemId, detailBucket(q));
  const mesh = new THREE.Mesh(built.geometry, built.material);
  mesh.name = `ornament:${itemId}`;
  mesh.userData.ornamentId = itemId;
  mesh.userData.sharedResources = true;
  return mesh;
}

/** Frees every cached ornament geometry, material and mask texture. */
export function disposeOrnamentCache(): void {
  for (const b of builtCache.values()) {
    b.geometry.dispose();
    b.material.dispose();
  }
  builtCache.clear();
  for (const t of maskCache.values()) t.dispose();
  maskCache.clear();
}

// ── icon rendering ──────────────────────────────────────────────────────────

const ICON_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4( position.xy, 0.0, 1.0 );
}
`;

const ICON_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform float uExposure;
varying vec2 vUv;
vec3 iconRRT( vec3 v ) {
  vec3 a = v * ( v + 0.0245786 ) - 0.000090537;
  vec3 b = v * ( 0.983729 * v + 0.4329510 ) + 0.238081;
  return a / b;
}
vec3 iconACES( vec3 color ) {
  const mat3 ACESInputMat = mat3(
    vec3( 0.59719, 0.07600, 0.02840 ),
    vec3( 0.35458, 0.90834, 0.13383 ),
    vec3( 0.04823, 0.01566, 0.83777 )
  );
  const mat3 ACESOutputMat = mat3(
    vec3(  1.60475, -0.10208, -0.00327 ),
    vec3( -0.53108,  1.10813, -0.07276 ),
    vec3( -0.07367, -0.00605,  1.07602 )
  );
  color *= uExposure / 0.6;
  color = ACESInputMat * color;
  color = iconRRT( color );
  color = ACESOutputMat * color;
  return clamp( color, 0.0, 1.0 );
}
void main() {
  // the source is 2x supersampled; a bilinear tap at the output pixel centre = 2x2 box filter
  vec4 s = texture2D( tSrc, vUv );
  float a = clamp( s.a, 0.0, 1.0 );
  vec3 c = a > 0.0001 ? s.rgb / a : vec3( 0.0 );
  vec3 t = iconACES( c );
  gl_FragColor = vec4( sRGBTransferOETF( vec4( t, 1.0 ) ).rgb, a );
}
`;

function nextTask(): Promise<void> {
  return new Promise((r) => setTimeout(r, 0));
}

/**
 * Renders every ornament into a transparent PNG data URL (3/4 studio view).
 * Uses offscreen render targets and restores the renderer state between icons.
 */
export async function renderOrnamentIcons(renderer: THREE.WebGLRenderer, size = 128): Promise<Record<OrnamentId, string>> {
  const out = {} as Record<OrnamentId, string>;
  const S = Math.max(16, Math.round(size));
  const hdr = renderer.extensions.has('EXT_color_buffer_float') || renderer.extensions.has('EXT_color_buffer_half_float');
  const rtHi = new THREE.WebGLRenderTarget(S * 2, S * 2, {
    type: hdr ? THREE.HalfFloatType : THREE.UnsignedByteType,
    depthBuffer: true,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    generateMipmaps: false,
  });
  const rtLo = new THREE.WebGLRenderTarget(S, S, { type: THREE.UnsignedByteType, depthBuffer: false, generateMipmaps: false });

  // studio scene
  const scene = new THREE.Scene();
  const pmrem = new THREE.PMREMGenerator(renderer);
  const room = new RoomEnvironment();
  const prevTarget = renderer.getRenderTarget();
  const envRT = pmrem.fromScene(room, 0.04);
  renderer.setRenderTarget(prevTarget);
  room.dispose();
  scene.environment = envRT.texture;
  scene.environmentIntensity = 0.75;
  const key = new THREE.DirectionalLight(0xfff1dd, 2.6);
  key.position.set(-1.2, 1.6, 2.2);
  const fill = new THREE.DirectionalLight(0xb8ccff, 0.9);
  fill.position.set(2, 0.4, 1);
  const rimL = new THREE.DirectionalLight(0xd9e6ff, 2.2);
  rimL.position.set(0.5, 1.2, -2.5);
  scene.add(key, fill, rimL, new THREE.HemisphereLight(0xdfe8ff, 0x403040, 0.55));
  const cam = new THREE.PerspectiveCamera(26, 1, 0.05, 20);

  // tone-map + downsample pass
  const post = new THREE.Scene();
  const postMat = new THREE.ShaderMaterial({
    uniforms: { tSrc: { value: rtHi.texture }, uExposure: { value: 1.0 } },
    vertexShader: ICON_VERT,
    fragmentShader: ICON_FRAG,
    depthTest: false,
    depthWrite: false,
    toneMapped: false,
  });
  const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), postMat);
  quad.frustumCulled = false;
  post.add(quad);
  const postCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);

  const pixels = new Uint8Array(S * S * 4);
  const box = new THREE.Box3();
  const sphere = new THREE.Sphere();
  const prevClear = new THREE.Color();

  for (const def of ORNAMENTS) {
    const obj = createOrnament(def.id);
    const holder = new THREE.Group();
    holder.add(obj);
    obj.rotation.set(0.12, -0.62, 0.05);
    scene.add(holder);
    holder.updateMatrixWorld(true);
    box.setFromObject(holder);
    box.getBoundingSphere(sphere);
    const dist = (sphere.radius / Math.sin(THREE.MathUtils.degToRad(cam.fov / 2))) * 1.02;
    cam.position.set(sphere.center.x, sphere.center.y + dist * 0.12, sphere.center.z + dist);
    cam.lookAt(sphere.center);
    cam.updateMatrixWorld();

    // save state
    const rt = renderer.getRenderTarget();
    const face = renderer.getActiveCubeFace();
    const mip = renderer.getActiveMipmapLevel();
    renderer.getClearColor(prevClear);
    const prevAlpha = renderer.getClearAlpha();
    const prevAuto = renderer.autoClear;
    const prevXR = renderer.xr.enabled;
    try {
      renderer.xr.enabled = false;
      renderer.autoClear = true;
      renderer.setClearColor(0x000000, 0);
      renderer.setRenderTarget(rtHi);
      renderer.clear(true, true, false);
      renderer.render(scene, cam);
      renderer.setRenderTarget(rtLo);
      renderer.clear(true, false, false);
      renderer.render(post, postCam);
      renderer.readRenderTargetPixels(rtLo, 0, 0, S, S, pixels);
    } finally {
      renderer.setRenderTarget(rt, face, mip);
      renderer.setClearColor(prevClear, prevAlpha);
      renderer.autoClear = prevAuto;
      renderer.xr.enabled = prevXR;
    }
    scene.remove(holder);

    // pixels → canvas (flip Y), soft glow halo for glowing ornaments
    const cv = document.createElement('canvas');
    cv.width = cv.height = S;
    const g = cv.getContext('2d')!;
    const img = g.createImageData(S, S);
    for (let y = 0; y < S; y++) {
      const src = (S - 1 - y) * S * 4;
      img.data.set(pixels.subarray(src, src + S * 4), y * S * 4);
    }
    g.putImageData(img, 0, 0);
    let final = cv;
    if (def.glow) {
      const cv2 = document.createElement('canvas');
      cv2.width = cv2.height = S;
      const g2 = cv2.getContext('2d')!;
      g2.shadowColor = def.color;
      g2.shadowBlur = S * 0.09;
      g2.drawImage(cv, 0, 0);
      g2.shadowBlur = S * 0.03;
      g2.drawImage(cv, 0, 0);
      final = cv2;
    }
    out[def.id] = final.toDataURL('image/png');
    await nextTask();
  }

  rtHi.dispose();
  rtLo.dispose();
  envRT.dispose();
  pmrem.dispose();
  postMat.dispose();
  quad.geometry.dispose();
  return out;
}

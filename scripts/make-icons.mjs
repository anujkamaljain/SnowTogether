// Rasterizes the SnowTogether snowflake icon to PNG without any dependencies
// (procedural: gradient background + anti-aliased capsule strokes).
import { deflateSync } from 'node:zlib';
import { writeFileSync } from 'node:fs';

function crc32(buf) {
  let c, crc = 0xffffffff;
  for (let n = 0; n < buf.length; n++) {
    c = (crc ^ buf[n]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}
function chunk(type, data) {
  const len = Buffer.alloc(4); len.writeUInt32BE(data.length);
  const td = Buffer.concat([Buffer.from(type), data]);
  const crc = Buffer.alloc(4); crc.writeUInt32BE(crc32(td));
  return Buffer.concat([len, td, crc]);
}
function png(size, px) {
  const raw = Buffer.alloc((size * 4 + 1) * size);
  for (let y = 0; y < size; y++) {
    raw[y * (size * 4 + 1)] = 0;
    px.copy(raw, y * (size * 4 + 1) + 1, y * size * 4, (y + 1) * size * 4);
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(size, 0); ihdr.writeUInt32BE(size, 4);
  ihdr[8] = 8; ihdr[9] = 6; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  return Buffer.concat([Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw, { level: 9 })), chunk('IEND', Buffer.alloc(0))]);
}
const mix = (a, b, t) => a + (b - a) * t;
const hex = (h) => [parseInt(h.slice(1, 3), 16), parseInt(h.slice(3, 5), 16), parseInt(h.slice(5, 7), 16)];
function segDist(px, py, ax, ay, bx, by) {
  const dx = bx - ax, dy = by - ay;
  const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / (dx * dx + dy * dy)));
  return Math.hypot(px - (ax + dx * t), py - (ay + dy * t));
}
// Geometry in a 512 design space.
const segs = [];
for (let k = 0; k < 6; k++) {
  const a = (k * Math.PI) / 3;
  const rot = (x, y) => [256 + (x - 256) * Math.cos(a) - (y - 256) * Math.sin(a), 256 + (x - 256) * Math.sin(a) + (y - 256) * Math.cos(a)];
  for (const [x1, y1, x2, y2] of [[256, 256, 256, 104], [256, 160, 214, 124], [256, 160, 298, 124]]) segs.push([...rot(x1, y1), ...rot(x2, y2)]);
}
const c0 = hex('#3b4bb0'), c1 = hex('#18245e'), c2 = hex('#070b26'), snow = hex('#f4f8ff'), gold = hex('#f6c453'), gold2 = hex('#fff2c6');
function render(size) {
  const s = size / 512;
  const px = Buffer.alloc(size * size * 4);
  for (let y = 0; y < size; y++) for (let x = 0; x < size; x++) {
    const X = (x + 0.5) / s, Y = (y + 0.5) / s;
    const r = Math.hypot(X - 256, Y - 0.38 * 512) / (0.75 * 512 * 1.05);
    let col = r < 0.6 ? c0.map((v, i) => mix(v, c1[i], r / 0.6)) : c1.map((v, i) => mix(v, c2[i], Math.min(1, (r - 0.6) / 0.4)));
    const aa = 1 / s;
    const ring = Math.abs(Math.hypot(X - 256, Y - 256) - 196);
    const ringA = Math.max(0, Math.min(1, (5 - ring) / aa + 0.5)) * 0.85;
    const gcol = gold2.map((v, i) => mix(v, gold[i], Y / 512));
    col = col.map((v, i) => mix(v, gcol[i], ringA));
    let d = Infinity;
    for (const g of segs) d = Math.min(d, segDist(X, Y, g[0], g[1], g[2], g[3]));
    const flakeA = Math.max(0, Math.min(1, (13 - d) / aa + 0.5));
    col = col.map((v, i) => mix(v, snow[i], flakeA));
    const dc = Math.hypot(X - 256, Y - 256);
    const coreA = Math.max(0, Math.min(1, (26 - dc) / aa + 0.5));
    col = col.map((v, i) => mix(v, gcol[i], coreA));
    const o = (y * size + x) * 4;
    px[o] = col[0]; px[o + 1] = col[1]; px[o + 2] = col[2]; px[o + 3] = 255;
  }
  return png(size, px);
}
const out = process.argv[2] ?? 'apps/web/public';
for (const size of [192, 512]) writeFileSync(`${out}/icon-${size}.png`, render(size));
console.log('icons written to', out);

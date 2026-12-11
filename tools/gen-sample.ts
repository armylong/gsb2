// 生成合成样卷:同一幅纸的「装裱前 / 装裱后」两套分段扫描。
// 纸面坐标系 16800×6400。画心内容(笔触、印章、缺损、细小编号)一次性画进三张掩膜
// (墨色 / 污渍 / 朱砂),两个版本共用同一纸面,只是色调与噪声种子不同。
// 每个分段扫描是纸面上的一个轴对齐矩形(允许 180° 反向、允许超出纸边=留纸边),
// 输出瓦片金字塔 PNG + manifest.json(含每段四角纸面位置、缺损、12 处核对点)。
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Manifest, Segment, CheckPoint, VersionId } from '../src/shared/types';
import { paperToSeg, apply, segCovers } from '../src/shared/coords.ts';

const W = 16800, H = 6400, TS = 512;
const OUT = new URL('../public/', import.meta.url).pathname;

// ---------- 确定性随机 ----------
function mulberry32(seed: number) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- PNG 编码(无依赖) ----------
const CRC_T = new Uint32Array(256);
for (let n = 0; n < 256; n++) {
  let c = n;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  CRC_T[n] = c >>> 0;
}
function crc32(buf: Uint8Array): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_T[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type: string, data: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + data.length);
  out.writeUInt32BE(data.length, 0);
  out.write(type, 4, 'ascii');
  out.set(data, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + data.length)), 8 + data.length);
  return out;
}
function pngEncode(w: number, h: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 6; // 8bit RGBA
  const stride = w * 4;
  const raw = Buffer.alloc((stride + 1) * h);
  for (let y = 0; y < h; y++) {
    const ro = y * (stride + 1), so = y * stride;
    raw[ro] = 1; // Sub 滤波,平滑画面压得更小
    for (let x = 0; x < stride; x++) {
      const left = x >= 4 ? rgba[so + x - 4] : 0;
      raw[ro + 1 + x] = (rgba[so + x] - left) & 255;
    }
  }
  const idat = deflateSync(raw, { level: 8 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', new Uint8Array(0)),
  ]);
}

// ---------- 纸面掩膜 ----------
const ink = new Uint8Array(W * H);    // 墨色浓淡
const stain = new Uint8Array(W * H);  // 污渍/霉
const red = new Uint8Array(W * H);    // 朱砂印章

function capsule(mask: Uint8Array, x0: number, y0: number, x1: number, y1: number, r: number, val: number) {
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - r - 1));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + r + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - r - 1));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + r + 1));
  const dx = x1 - x0, dy = y1 - y0, len2 = dx * dx + dy * dy || 1;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let t = ((x - x0) * dx + (y - y0) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const ddx = x - (x0 + t * dx), ddy = y - (y0 + t * dy);
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      const soft = r * 0.55;
      if (d < r + soft) {
        const k = d < r ? 1 : 1 - (d - r) / soft;
        const v = Math.round(val * k);
        const i = y * W + x;
        if (v > mask[i]) mask[i] = v;
      }
    }
  }
}
function blot(mask: Uint8Array, cx: number, cy: number, r: number, val: number, rng: () => number) {
  const minX = Math.max(0, Math.floor(cx - r)), maxX = Math.min(W - 1, Math.ceil(cx + r));
  const minY = Math.max(0, Math.floor(cy - r)), maxY = Math.min(H - 1, Math.ceil(cy + r));
  const wob = 0.25 + rng() * 0.2;
  for (let y = minY; y <= maxY; y++)
    for (let x = minX; x <= maxX; x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      const k = 1 - d * (1 + wob * Math.sin(Math.atan2(y - cy, x - cx) * 5));
      if (k > 0) {
        const v = Math.round(val * Math.min(1, k * 1.6));
        const i = y * W + x;
        mask[i] = Math.min(255, mask[i] + v);
      }
    }
}

// ---------- 5×7 点阵字(细小编号用) ----------
const FONT: Record<string, string[]> = {
  '0': ['01110','10001','10011','10101','11001','10001','01110'],
  '1': ['00100','01100','00100','00100','00100','00100','01110'],
  '2': ['01110','10001','00001','00110','01000','10000','11111'],
  '3': ['11111','00010','00100','00010','00001','10001','01110'],
  '4': ['00010','00110','01010','10010','11111','00010','00010'],
  '5': ['11111','10000','11110','00001','00001','10001','01110'],
  '6': ['00110','01000','10000','11110','10001','10001','01110'],
  '7': ['11111','00001','00010','00100','01000','01000','01000'],
  '8': ['01110','10001','10001','01110','10001','10001','01110'],
  '9': ['01110','10001','10001','01111','00001','00010','01100'],
  'J': ['00111','00010','00010','00010','00010','10010','01100'],
};
function drawSerial(text: string, x0: number, y0: number) {
  const S = 2; // 5×7 放大到 10×14,总览下不可读,1:1 细图可读
  let cx = x0;
  for (const ch of text) {
    const g = FONT[ch];
    if (g) for (let r = 0; r < 7; r++)
      for (let c = 0; c < 5; c++)
        if (g[r][c] === '1')
          for (let dy = 0; dy < S; dy++)
            for (let dx = 0; dx < S; dx++) {
              const x = cx + c * S + dx, y = y0 + r * S + dy;
              if (x >= 0 && x < W && y >= 0 && y < H) ink[y * W + x] = 255;
            }
    cx += 6 * S;
  }
}

// ---------- 画心内容 ----------
const rng = mulberry32(20261212);

// 行草字列(从右往左的竖列)
for (let colX = 15400; colX >= 1400; colX -= 120) {
  for (let gy = 360; gy < 5950; gy += 118) {
    if (rng() < 0.08) continue;
    const n = 2 + Math.floor(rng() * 3);
    for (let s = 0; s < n; s++) {
      const x0 = colX + rng() * 84, y0 = gy + rng() * 96;
      capsule(ink, x0, y0, x0 + (rng() - 0.5) * 70, y0 + (rng() - 0.5) * 80, 4 + rng() * 6, 170 + rng() * 85);
    }
  }
}
// 远山(淡墨长弧线)
for (const [baseY, amp, dark] of [[3900, 500, 70], [4200, 350, 55], [3600, 620, 45]] as const) {
  let px = 700, py: number = baseY;
  while (px < 16200) {
    const nx = px + 260, ny = baseY + Math.sin(px / 1300) * amp + (rng() - 0.5) * 120;
    capsule(ink, px, py, nx, ny, 40 + rng() * 60, dark);
    px = nx; py = ny;
  }
}
// 红日 + 三枚印章
blot(red, 4200, 1500, 240, 220, rng);
for (const [sx, sy] of [[1600, 5600], [15200, 1200], [8300, 5650]] as const) {
  for (let i = 0; i < 14; i++) {
    const a = sx + rng() * 260, b = sy + rng() * 260;
    capsule(red, a, b, a + (rng() - 0.5) * 120, b + (rng() - 0.5) * 120, 10, 200);
  }
  capsule(red, sx, sy, sx + 280, sy, 8, 230); capsule(red, sx, sy + 280, sx + 280, sy + 280, 8, 230);
  capsule(red, sx, sy, sx, sy + 280, 8, 230); capsule(red, sx + 280, sy, sx + 280, sy + 280, 8, 230);
}
// 旧纸上的几处淡渍
for (let i = 0; i < 5; i++) blot(stain, 1500 + rng() * 14000, 800 + rng() * 4800, 300 + rng() * 400, 60, rng);

// ---------- 缺损(画进掩膜,两版可见) ----------
function tear(x: number, y: number, len: number, seed: number) {
  const r = mulberry32(seed);
  let px = x, py = y;
  for (let i = 0; i < len; i++) {
    const nx = px + (r() - 0.3) * 90, ny = py + (r() - 0.5) * 70;
    capsule(ink, px, py, nx, ny, 2.5 + r() * 2, 235);
    px = nx; py = ny;
  }
}
tear(3950, 2100, 8, 11);                                  // D1 撕裂(A1/A2 重叠区)
blot(stain, 8600, 3300, 260, 190, rng);                   // D2 霉斑(A3 反向段)
// D3 颜料剥落(仅装裱后拍到):洗掉墨色,留一点渍
{
  const cx = 13000, cy = 300, r = 200;
  for (let y = Math.max(0, cy - r); y <= cy + r; y++)
    for (let x = cx - r; x <= cx + r; x++) {
      const d = Math.hypot(x - cx, y - cy) / r;
      if (d < 1) { const i = y * W + x; ink[i] = Math.round(ink[i] * 0.12 * d); stain[i] = Math.min(255, stain[i] + 30); }
    }
}
tear(16000, 560, 5, 22);                                  // D4 破口(仅装裱前拍到)
for (let i = 0; i < 9; i++)                               // D5 连片霉点(跨 A2/A3 接缝)
  blot(stain, 7800 + (rng() - 0.5) * 600, 4600 + (rng() - 0.5) * 600, 60 + rng() * 90, 150, rng);
blot(stain, 2050, 5050, 80, 170, rng);                    // D6 小污渍
tear(11150, 1600, 6, 33);                                 // D7 折痕开裂(B3/B4 接缝附近)
blot(stain, 6000, 5900, 120, 110, rng);                   // D8 边缘磨损
blot(stain, 1500, 800, 150, 140, rng);                    // D9 水渍

// ---------- 12 处核对点 + 细小编号 ----------
const CHECK_XS = [1000, 2100, 3400, 4700, 5900, 7000, 8300, 9600, 10800, 12300, 13800, 15200];
const CHECK_YS = [1800, 5200, 2200, 4800, 1600, 5400, 2600, 4400, 2000, 5000, 2400, 4200];
const checks: CheckPoint[] = CHECK_XS.map((x, i) => ({
  id: `C${String(i + 1).padStart(2, '0')}`,
  serial: `J${String(i + 1).padStart(2, '0')}`,
  x, y: CHECK_YS[i],
  expect: { A: null, B: null },
}));
for (const c of checks) drawSerial(c.serial, c.x + 40, c.y - 30);

// ---------- 分段扫描定义 ----------
interface SegDef { id: string; version: VersionId; x0: number; y0: number; x1: number; y1: number; rot180?: boolean }
const SEG_DEFS: SegDef[] = [
  // 装裱前:5 段,一段反向,A4 缺上沿 800px,A5 缺上沿 400px
  { id: 'A1', version: 'A', x0: 0, y0: 0, x1: 4200, y1: 6400 },
  { id: 'A2', version: 'A', x0: 3900, y0: 0, x1: 8100, y1: 6400 },
  { id: 'A3', version: 'A', x0: 7800, y0: 0, x1: 12000, y1: 6400, rot180: true },
  { id: 'A4', version: 'A', x0: 11700, y0: 800, x1: 15900, y1: 6400 },
  { id: 'A5', version: 'A', x0: 15600, y0: 400, x1: 16800, y1: 6400 },
  // 装裱后:6 段,两段反向,纸边留得不同(有的超出纸面),B1 缺上沿、B5 缺上沿 600
  { id: 'B1', version: 'B', x0: -120, y0: 200, x1: 3600, y1: 6400 },
  { id: 'B2', version: 'B', x0: 3300, y0: 0, x1: 7500, y1: 6400, rot180: true },
  { id: 'B3', version: 'B', x0: 7200, y0: -100, x1: 11400, y1: 6400 },
  { id: 'B4', version: 'B', x0: 11100, y0: 0, x1: 15000, y1: 6400, rot180: true },
  { id: 'B5', version: 'B', x0: 14700, y0: 600, x1: 16800, y1: 6400 },
];
const segments: Segment[] = SEG_DEFS.map(d => {
  const imgW = d.x1 - d.x0, imgH = d.y1 - d.y0;
  const c = d.rot180
    ? [{ x: d.x1, y: d.y1 }, { x: d.x0, y: d.y1 }, { x: d.x0, y: d.y0 }, { x: d.x1, y: d.y0 }]
    : [{ x: d.x0, y: d.y0 }, { x: d.x1, y: d.y0 }, { x: d.x1, y: d.y1 }, { x: d.x0, y: d.y1 }];
  return {
    id: d.id, version: d.version, imgW, imgH,
    corners: c as Segment['corners'],
    maxLevel: Math.ceil(Math.log2(Math.max(imgW, imgH) / TS)),
  };
});

// 核对点必须两版都拍到;记录其在各版原始扫描上的图像坐标作为复核基准
for (const c of checks) {
  for (const v of ['A', 'B'] as VersionId[]) {
    const seg = segments.find(s => s.version === v && segCovers(s, c.x, c.y));
    if (!seg) throw new Error(`核对点 ${c.id} 在版本 ${v} 无覆盖`);
    const p = apply(paperToSeg(seg), c.x, c.y);
    c.expect[v] = { seg: seg.id, ix: Math.round(p.x * 100) / 100, iy: Math.round(p.y * 100) / 100 };
  }
}

// ---------- 像素合成 ----------
const TINT: Record<VersionId, [number, number, number]> = { A: [214, 199, 168], B: [224, 214, 188] };
const INK_C = [38, 34, 30], STAIN_C = [150, 110, 60], RED_C = [178, 45, 38], EDGE_C = [92, 86, 80];
const NOISE_CELL = 48, NOISE_AMP = 7;
const SEED: Record<VersionId, number> = { A: 101, B: 202 };

function hash1(x: number, seed: number): number {
  let h = (x * 374761393 + seed * 974634211) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
const smooth = (t: number) => t * t * (3 - 2 * t);

// 生成一行纸面像素的基色(含低频噪声),供段渲染复用
function noiseRow(out: Float32Array, py: number, xStart: number, seed: number) {
  const gy = Math.floor(py / NOISE_CELL), fy = smooth((py - gy * NOISE_CELL) / NOISE_CELL);
  let gx = Math.floor(xStart / NOISE_CELL);
  let h00 = hash1(gy * 7919 + gx, seed), h10 = hash1(gy * 7919 + gx + 1, seed);
  let h01 = hash1((gy + 1) * 7919 + gx, seed), h11 = hash1((gy + 1) * 7919 + gx + 1, seed);
  for (let i = 0; i < out.length; i++) {
    const x = xStart + i, ngx = Math.floor(x / NOISE_CELL);
    if (ngx !== gx) {
      gx = ngx;
      h00 = h10; h01 = h11;
      h10 = hash1(gy * 7919 + gx + 1, seed);
      h11 = hash1((gy + 1) * 7919 + gx + 1, seed);
    }
    const fx = smooth((x - gx * NOISE_CELL) / NOISE_CELL);
    const top = h00 + (h10 - h00) * fx, bot = h01 + (h11 - h01) * fx;
    out[i] = (top + (bot - top) * fy - 0.5) * 2 * NOISE_AMP;
  }
}

function renderSegment(seg: Segment, version: VersionId): Uint8Array {
  const { imgW, imgH } = seg;
  const buf = new Uint8Array(imgW * imgH * 4);
  const [br, bg, bb] = TINT[version];
  const seed = SEED[version];
  // 图像像素 -> 纸面(本样卷为整数平移/翻转)
  const [c0, c1, , c3] = seg.corners;
  const ax = (c1.x - c0.x) / imgW, ay = (c1.y - c0.y) / imgW;
  const bx = (c3.x - c0.x) / imgW, by = (c3.y - c0.y) / imgH;
  const nrow = new Float32Array(imgW);
  const py0 = c0.y, px0 = c0.x;
  for (let iy = 0; iy < imgH; iy++) {
    const py = Math.round(py0 + by * iy);
    const pxStart = Math.round(px0 + ax * 0 + bx * iy); // 行首纸面 x
    const inPaperY = py >= 0 && py < H;
    if (inPaperY) noiseRow(nrow, py, Math.min(pxStart, pxStart + ax * (imgW - 1)), seed);
    const rowBase = iy * imgW * 4;
    const paperRow = py * W;
    for (let ix = 0; ix < imgW; ix++) {
      const o = rowBase + ix * 4;
      const px = Math.round(px0 + ax * ix + bx * iy);
      if (!inPaperY || px < 0 || px >= W) { // 纸面之外 = 扫描留的桌边
        buf[o] = EDGE_C[0]; buf[o + 1] = EDGE_C[1]; buf[o + 2] = EDGE_C[2]; buf[o + 3] = 255;
        continue;
      }
      const ni = ax > 0 ? ix : imgW - 1 - ix;
      const n = nrow[ni];
      const mi = paperRow + px;
      const kI = ink[mi] / 255, kS = stain[mi] / 255, kR = red[mi] / 255;
      let r = br + n, g = bg + n, b = bb + n;
      r += (STAIN_C[0] - r) * kS * 0.55; g += (STAIN_C[1] - g) * kS * 0.55; b += (STAIN_C[2] - b) * kS * 0.55;
      r += (RED_C[0] - r) * kR * 0.85; g += (RED_C[1] - g) * kR * 0.85; b += (RED_C[2] - b) * kR * 0.85;
      r += (INK_C[0] - r) * kI * 0.92; g += (INK_C[1] - g) * kI * 0.92; b += (INK_C[2] - b) * kI * 0.92;
      buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 255;
    }
  }
  return buf;
}

function downsample(src: Uint8Array, w: number, h: number): { data: Uint8Array; w: number; h: number } {
  const w2 = Math.ceil(w / 2), h2 = Math.ceil(h / 2);
  const out = new Uint8Array(w2 * h2 * 4);
  for (let y = 0; y < h2; y++)
    for (let x = 0; x < w2; x++) {
      let r = 0, g = 0, b = 0, n = 0;
      for (let dy = 0; dy < 2; dy++)
        for (let dx = 0; dx < 2; dx++) {
          const sx = x * 2 + dx, sy = y * 2 + dy;
          if (sx < w && sy < h) {
            const i = (sy * w + sx) * 4;
            r += src[i]; g += src[i + 1]; b += src[i + 2]; n++;
          }
        }
      const o = (y * w2 + x) * 4;
      out[o] = r / n; out[o + 1] = g / n; out[o + 2] = b / n; out[o + 3] = 255;
    }
  return { data: out, w: w2, h: h2 };
}

// ---------- 输出瓦片 ----------
let tileCount = 0, tileBytes = 0, l0Bytes = 0, l0Count = 0;
function writeTiles(seg: Segment, buf: Uint8Array) {
  let level = 0;
  let cur = { data: buf, w: seg.imgW, h: seg.imgH };
  while (true) {
    const dir = join(OUT, 'data/tiles', seg.id, `L${level}`);
    mkdirSync(dir, { recursive: true });
    const ntx = Math.ceil(cur.w / TS), nty = Math.ceil(cur.h / TS);
    for (let ty = 0; ty < nty; ty++)
      for (let tx = 0; tx < ntx; tx++) {
        const tw = Math.min(TS, cur.w - tx * TS), th = Math.min(TS, cur.h - ty * TS);
        const tile = new Uint8Array(tw * th * 4);
        for (let y = 0; y < th; y++) {
          const so = ((ty * TS + y) * cur.w + tx * TS) * 4;
          tile.set(cur.data.subarray(so, so + tw * 4), y * tw * 4);
        }
        const png = pngEncode(tw, th, tile);
        writeFileSync(join(dir, `${tx}_${ty}.png`), png);
        tileCount++; tileBytes += png.length;
        if (level === 0) { l0Bytes += png.length; l0Count++; }
      }
    if (cur.w <= TS && cur.h <= TS) break;
    cur = downsample(cur.data, cur.w, cur.h);
    level++;
  }
  if (level !== seg.maxLevel) throw new Error(`${seg.id} maxLevel 不符: ${level} != ${seg.maxLevel}`);
}

console.log('渲染分段扫描…');
for (const seg of segments) {
  const t0 = Date.now();
  const buf = renderSegment(seg, seg.version);
  writeTiles(seg, buf);
  console.log(`  ${seg.id} ${seg.imgW}x${seg.imgH} ${Date.now() - t0}ms`);
}

// ---------- 更清楚的重拍照片(D3 附近,核对中途补到) ----------
{
  const cw = 1200, ch = 900, cx0 = 13000 - cw / 2, cy0 = 300 - 450;
  const buf = new Uint8Array(cw * ch * 4);
  const [br, bg, bb] = TINT.B;
  for (let y = 0; y < ch; y++)
    for (let x = 0; x < cw; x++) {
      const px = cx0 + x, py = cy0 + y, o = (y * cw + x) * 4;
      const mi = py * W + px;
      const kI = ink[mi] / 255, kS = stain[mi] / 255;
      let r = br, g = bg, b = bb; // 无噪声 = 更清楚
      r += (STAIN_C[0] - r) * kS * 0.55; g += (STAIN_C[1] - g) * kS * 0.55; b += (STAIN_C[2] - b) * kS * 0.55;
      r += (INK_C[0] - r) * kI * 0.92; g += (INK_C[1] - g) * kI * 0.92; b += (INK_C[2] - b) * kI * 0.92;
      buf[o] = r; buf[o + 1] = g; buf[o + 2] = b; buf[o + 3] = 255;
    }
  mkdirSync(join(OUT, 'data/extra'), { recursive: true });
  writeFileSync(join(OUT, 'data/extra/d3-photo.png'), pngEncode(cw, ch, buf));
}

// ---------- 清单 ----------
const manifest: Manifest = {
  paper: { w: W, h: H },
  tileSize: TS,
  versions: { A: { label: '装裱前' }, B: { label: '装裱后' } },
  segments,
  defects: [
    { id: 'D1', kind: 'point', x: 3950, y: 2100, r: 0, note: '撕裂,裂缝斜向约60厘米,装裱前已存在' },
    { id: 'D2', kind: 'circle', x: 8600, y: 3300, r: 260, note: '霉斑一片,中心色深' },
    { id: 'D3', kind: 'circle', x: 13000, y: 300, r: 200, note: '颜料剥落,仅装裱后扫描拍到' },
    { id: 'D4', kind: 'point', x: 16000, y: 560, r: 0, note: '破口,仅装裱前扫描拍到' },
    { id: 'D5', kind: 'circle', x: 7800, y: 4600, r: 380, note: '连片霉点,横跨两段接缝' },
    { id: 'D6', kind: 'point', x: 2050, y: 5050, r: 0, note: '小污渍一处' },
    { id: 'D7', kind: 'circle', x: 11150, y: 1600, r: 220, note: '折痕开裂,近接缝' },
    { id: 'D8', kind: 'point', x: 6000, y: 5900, r: 0, note: '下边缘磨损' },
    { id: 'D9', kind: 'circle', x: 1500, y: 800, r: 150, note: '水渍,边界发黄' },
  ],
  checks,
};
mkdirSync(join(OUT, 'data'), { recursive: true });
writeFileSync(join(OUT, 'data/manifest.json'), JSON.stringify(manifest));
console.log(`完成: ${tileCount} 张瓦片, 共 ${(tileBytes / 1048576).toFixed(1)}MiB; L0 平均 ${(l0Bytes / l0Count / 1024).toFixed(0)}KiB/张`);

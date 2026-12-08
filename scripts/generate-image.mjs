#!/usr/bin/env node
// 确定性蜡版印痕测试图生成器（零第三方依赖）。
//
// 产出 public/test-rubbing.png（4960x7016 RGB）与 public/test-rubbing.meta.json。
// 所有随机数都来自固定种子的确定性 PRNG / 坐标哈希，重复运行得到逐字节相同的 PNG。
// 画面内容：做旧纸底 + 中央墨色蜡拓版心 + 右起竖排伪篆字栏 + 双栏线 + 左下朱印 +
// 斑驳墨点 / 纤维 / 划痕，用来在导出时制造真实的大图像素处理负载。
import zlib from 'node:zlib';
import { createHash } from 'node:crypto';
import { writeFileSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { IMAGE_SPEC } from './image-spec.mjs';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const W = IMAGE_SPEC.width;
const H = IMAGE_SPEC.height;
const SEED = IMAGE_SPEC.seed;

// ---------- 确定性随机 ----------
function mulberry32(a) {
  return function () {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
function hash2i(x, y, salt = 0) {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(SEED + salt, 1442695041);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
function valueNoise(x, y, salt = 0) {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const a = hash2i(xi, yi, salt);
  const b = hash2i(xi + 1, yi, salt);
  const c = hash2i(xi, yi + 1, salt);
  const d = hash2i(xi + 1, yi + 1, salt);
  return (a * (1 - u) + b * u) * (1 - v) + (c * (1 - u) + d * u) * v;
}
const clamp255 = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);

// ---------- 像素画布 ----------
const buf = Buffer.alloc(W * H * 3);
function blendIdx(i, r, g, b, a) {
  if (a <= 0) return;
  if (a >= 1) {
    buf[i] = r;
    buf[i + 1] = g;
    buf[i + 2] = b;
    return;
  }
  const ia = 1 - a;
  buf[i] = buf[i] * ia + r * a;
  buf[i + 1] = buf[i + 1] * ia + g * a;
  buf[i + 2] = buf[i + 2] * ia + b * a;
}
function blendPx(x, y, r, g, b, a) {
  if (x < 0 || y < 0 || x >= W || y >= H || a <= 0) return;
  blendIdx((y * W + x) * 3, r, g, b, a);
}
// 圆头粗线段（带抗锯齿覆盖）
function segment(x0, y0, x1, y1, width, color, alpha = 1) {
  const dx = x1 - x0;
  const dy = y1 - y0;
  const len2 = dx * dx + dy * dy || 1;
  const rad = width / 2;
  const minX = Math.max(0, Math.floor(Math.min(x0, x1) - rad - 1));
  const maxX = Math.min(W - 1, Math.ceil(Math.max(x0, x1) + rad + 1));
  const minY = Math.max(0, Math.floor(Math.min(y0, y1) - rad - 1));
  const maxY = Math.min(H - 1, Math.ceil(Math.max(y0, y1) + rad + 1));
  const [cr, cg, cb] = color;
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      let t = ((x - x0) * dx + (y - y0) * dy) / len2;
      t = t < 0 ? 0 : t > 1 ? 1 : t;
      const px = x0 + t * dx;
      const py = y0 + t * dy;
      const ddx = x - px;
      const ddy = y - py;
      const d = Math.sqrt(ddx * ddx + ddy * ddy);
      const cov = rad + 0.75 - d;
      if (cov > 0) blendPx(x, y, cr, cg, cb, alpha * (cov > 1 ? 1 : cov));
    }
  }
}
function rectOutline(x0, y0, x1, y1, width, color, alpha) {
  segment(x0, y0, x1, y0, width, color, alpha);
  segment(x1, y0, x1, y1, width, color, alpha);
  segment(x1, y1, x0, y1, width, color, alpha);
  segment(x0, y1, x0, y0, width, color, alpha);
}

// ---------- 1) 纸底 ----------
const PAPER = [233, 222, 196];
const stains = [];
{
  const r = mulberry32(SEED + 1);
  for (let i = 0; i < 9; i++) {
    stains.push({
      x: r() * W,
      y: r() * H,
      rad: 500 + r() * 1500,
      tone: r() < 0.5 ? [196, 172, 128] : [214, 196, 158],
      a: 0.05 + r() * 0.08,
    });
  }
}
for (let y = 0; y < H; y++) {
  const vy = y / H;
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    let r = PAPER[0] + (0.5 - vy) * 10;
    let g = PAPER[1] + (0.5 - vy) * 9;
    let b = PAPER[2] + (0.5 - vy) * 7;
    // 低频纸纹
    const mottle = (valueNoise(x / 820, y / 820, 11) - 0.5) * 16 + (valueNoise(x / 130, y / 130, 12) - 0.5) * 7;
    r += mottle; g += mottle * 0.95; b += mottle * 0.8;
    // 水渍
    for (const s of stains) {
      const d = Math.hypot(x - s.x, y - s.y) / s.rad;
      if (d < 1) {
        const k = (1 - d * d) * s.a;
        r = r * (1 - k) + s.tone[0] * k;
        g = g * (1 - k) + s.tone[1] * k;
        b = b * (1 - k) + s.tone[2] * k;
      }
    }
    // 细颗粒
    const grain = (hash2i(x, y, 21) - 0.5) * 7;
    buf[i] = clamp255(r + grain);
    buf[i + 1] = clamp255(g + grain);
    buf[i + 2] = clamp255(b + grain * 0.8);
  }
}

// ---------- 2) 墨色版心（蜡拓面） ----------
const FX0 = 300;
const FY0 = 360;
const FX1 = W - 300; // 4660
const FY1 = H - 430; // 6586
const INK = [37, 33, 29];
for (let y = FY0; y < FY1; y++) {
  for (let x = FX0; x < FX1; x++) {
    const i = (y * W + x) * 3;
    const edge = Math.min(x - FX0, FX1 - x, y - FY0, FY1 - y);
    const rough = (hash2i(x >> 3, y >> 3, 31) - 0.5) * 26;
    const cover = edge < 26 ? Math.max(0, Math.min(1, (edge + rough + 6) / 22)) : 1;
    if (cover <= 0) continue;
    const mottle = (valueNoise(x / 240, y / 240, 41) - 0.5) * 26 + (valueNoise(x / 47, y / 47, 42) - 0.5) * 12;
    const vig = Math.min(1, edge / 500) * 0.12; // 边缘略深
    let r = INK[0] + mottle - vig * 18;
    let g = INK[1] + mottle * 0.92 - vig * 15;
    let b = INK[2] + mottle * 0.8 - vig * 12;
    // 拓印漏白：细碎墨点缺失
    const drop = hash2i(x, y, 51);
    if (drop > 0.9965) {
      const k = 0.5 + hash2i(x, y, 52) * 0.4;
      r = r * (1 - k) + 196 * k;
      g = g * (1 - k) + 184 * k;
      b = b * (1 - k) + 158 * k;
    } else if (drop > 0.992) {
      r += 10; g += 9; b += 7;
    }
    const grain = (hash2i(x, y, 53) - 0.5) * 9;
    blendIdx(i, clamp255(r + grain), clamp255(g + grain), clamp255(b + grain * 0.8), cover);
  }
}

// ---------- 3) 版心双栏线（刻槽呈浅色） ----------
const RULE = [214, 200, 168];
rectOutline(FX0 + 64, FY0 + 64, FX1 - 64, FY1 - 64, 12, RULE, 0.9);
rectOutline(FX0 + 118, FY0 + 118, FX1 - 118, FY1 - 118, 5, RULE, 0.75);

// ---------- 4) 右起竖排伪篆字 ----------
const GLYPH_LIGHT = [226, 214, 186];
const COLS = 9;
const ROWS = 13;
const COL_PITCH = 442;
const CELL = 330;
const ROW_PITCH = 438;
const TOP = FY0 + 210;
const RIGHT_EDGE = FX1 - 150;

// 生成一个伪汉字的笔画（网格 0..10），返回线段数组
function makeGlyph(rng) {
  const strokes = [];
  const j = () => (rng() - 0.5) * 0.7;
  const seg = (x0, y0, x1, y1, w = 0.62 + rng() * 0.34) =>
    strokes.push([x0 + j(), y0 + j(), x1 + j(), y1 + j(), w]);
  const type = rng();
  if (type < 0.3) {
    // 独体：横竖 + 斜笔
    const n = 5 + Math.floor(rng() * 4);
    for (let k = 0; k < n; k++) {
      const kind = rng();
      if (kind < 0.4) {
        const y = 1.6 + rng() * 7;
        seg(1.2 + rng() * 1.2, y, 8.8 - rng() * 1.2, y + (rng() - 0.5) * 0.8);
      } else if (kind < 0.72) {
        const x = 1.8 + rng() * 6.4;
        seg(x, 1.2 + rng() * 1.4, x + (rng() - 0.5) * 0.6, 8.8 - rng() * 1.2);
      } else {
        seg(1.6 + rng() * 2, 8.4 - rng() * 2, 8.4 - rng() * 2, 1.6 + rng() * 2);
      }
    }
  } else if (type < 0.62) {
    // 左右结构
    seg(5, 1.1, 5, 8.9, 0.5);
    for (const side of [0, 1]) {
      const xL = side === 0 ? 1.1 : 5.5;
      const xR = side === 0 ? 4.5 : 8.9;
      const n = 3 + Math.floor(rng() * 3);
      for (let k = 0; k < n; k++) {
        const kind = rng();
        if (kind < 0.5) {
          const y = 1.8 + rng() * 6.4;
          seg(xL + rng() * 0.5, y, xR - rng() * 0.5, y + (rng() - 0.5) * 0.6);
        } else {
          const x = xL + 0.6 + rng() * (xR - xL - 1.2);
          seg(x, 1.4 + rng() * 1.2, x + (rng() - 0.5) * 0.5, 8.6 - rng() * 1.2);
        }
      }
    }
  } else if (type < 0.82) {
    // 上下结构
    seg(1.1, 5, 8.9, 5, 0.5);
    for (const top of [true, false]) {
      const y0 = top ? 1.2 : 5.6;
      const y1 = top ? 4.6 : 8.8;
      const n = 3 + Math.floor(rng() * 3);
      for (let k = 0; k < n; k++) {
        const kind = rng();
        if (kind < 0.5) {
          const y = y0 + rng() * (y1 - y0);
          seg(1.4 + rng() * 1.0, y, 8.6 - rng() * 1.0, y + (rng() - 0.5) * 0.6);
        } else {
          const x = 1.8 + rng() * 6.4;
          seg(x, y0 + rng() * 0.6, x + (rng() - 0.5) * 0.5, y1 - rng() * 0.6);
        }
      }
    }
  } else {
    // 包围结构：外框 + 内部笔画
    seg(1.4, 1.3, 1.4, 8.7, 0.8);
    seg(1.4, 1.3, 8.6, 1.3, 0.8);
    seg(8.6, 1.3, 8.6, 8.2, 0.8);
    seg(8.6, 8.2, 7.4, 8.9, 0.8);
    const n = 3 + Math.floor(rng() * 3);
    for (let k = 0; k < n; k++) {
      if (rng() < 0.5) {
        const y = 3 + rng() * 4.5;
        seg(2.6 + rng(), y, 7.4 - rng(), y);
      } else {
        const x = 3 + rng() * 4;
        seg(x, 2.6 + rng(), x, 7.4 - rng());
      }
    }
  }
  return strokes;
}

for (let c = 0; c < COLS; c++) {
  const cellX0 = RIGHT_EDGE - CELL - c * COL_PITCH;
  for (let r = 0; r < ROWS; r++) {
    const cellY0 = TOP + r * ROW_PITCH;
    const grng = mulberry32(SEED + c * 7919 + r * 104729 + 17);
    const strokes = makeGlyph(grng);
    const pad = CELL * 0.1;
    const scale = (CELL - pad * 2) / 10;
    const inkAlpha = 0.62 + grng() * 0.3;
    for (const [gx0, gy0, gx1, gy1, wn] of strokes) {
      const x0 = cellX0 + pad + gx0 * scale;
      const y0 = cellY0 + pad + gy0 * scale;
      const x1 = cellX0 + pad + gx1 * scale;
      const y1 = cellY0 + pad + gy1 * scale;
      const width = wn * CELL * 0.075;
      const a = inkAlpha * (0.8 + grng() * 0.2);
      segment(x0, y0, x1, y1, width, GLYPH_LIGHT, a);
      // 笔画边缘偶发断墨：在笔画中点附近叠一点墨色
      if (grng() < 0.25) {
        const mx = (x0 + x1) / 2 + (grng() - 0.5) * width * 2;
        const my = (y0 + y1) / 2 + (grng() - 0.5) * width * 2;
        blendPx(mx | 0, my | 0, INK[0], INK[1], INK[2], 0.35);
      }
    }
  }
}

// ---------- 5) 左下朱印（白文：红底浅字） ----------
{
  const sx = 430;
  const sy = H - 392;
  const S = 300;
  const sealRng = mulberry32(SEED + 999);
  // 印底（带斑驳边缘）
  for (let y = sy; y < sy + S; y++) {
    for (let x = sx; x < sx + S; x++) {
      const i = (y * W + x) * 3;
      const edge = Math.min(x - sx, sx + S - x, y - sy, sy + S - y);
      const cover = edge < 10 ? Math.max(0, Math.min(1, (edge + (hash2i(x >> 2, y >> 2, 61) - 0.5) * 14) / 8)) : 1;
      if (cover <= 0) continue;
      const n = (valueNoise(x / 60, y / 60, 62) - 0.5) * 22;
      blendIdx(i, clamp255(168 + n), clamp255(52 + n * 0.5), clamp255(42 + n * 0.4), 0.94 * cover);
    }
  }
  rectOutline(sx + 14, sy + 14, sx + S - 14, sy + S - 14, 10, [238, 224, 196], 0.85);
  // 印面伪篆（浅刻笔画）
  const sealStrokes = makeGlyph(mulberry32(SEED + 777));
  const pad = 46;
  const scale = (S - pad * 2) / 10;
  for (const [gx0, gy0, gx1, gy1, wn] of sealStrokes) {
    segment(
      sx + pad + gx0 * scale,
      sy + pad + gy0 * scale,
      sx + pad + gx1 * scale,
      sy + pad + gy1 * scale,
      wn * S * 0.085,
      [240, 226, 198],
      0.92,
    );
  }
  // 印面磕碰
  for (let k = 0; k < 60; k++) {
    const x = sx + sealRng() * S;
    const y = sy + sealRng() * S;
    blendPx(x | 0, y | 0, PAPER[0], PAPER[1], PAPER[2], 0.25 + sealRng() * 0.4);
  }
}

// ---------- 6) 纤维与划痕 ----------
{
  const r = mulberry32(SEED + 2024);
  for (let i = 0; i < 2600; i++) {
    const x = r() * W;
    const y = r() * H;
    const len = 20 + r() * 160;
    const ang = (r() - 0.5) * 0.5 + (r() < 0.12 ? Math.PI / 2 : 0);
    const dark = r() < 0.5;
    segment(
      x, y,
      x + Math.cos(ang) * len,
      y + Math.sin(ang) * len,
      0.7 + r() * 1.1,
      dark ? [120, 104, 78] : [246, 238, 218],
      0.05 + r() * 0.1,
    );
  }
  for (let i = 0; i < 90; i++) {
    let x = r() * W;
    let y = r() * H;
    const segs = 2 + Math.floor(r() * 4);
    const color = r() < 0.6 ? [60, 52, 42] : [240, 232, 210];
    let px = x;
    let py = y;
    for (let s = 0; s < segs; s++) {
      const nx = px + (r() - 0.3) * (120 + r() * 320);
      const ny = py + (r() - 0.5) * (60 + r() * 200);
      segment(px, py, nx, ny, 1 + r() * 2.2, color, 0.05 + r() * 0.14);
      px = nx; py = ny;
    }
  }
}

// ---------- 7) 全局颗粒 + 四角暗角 ----------
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const i = (y * W + x) * 3;
    const dx = (x - W / 2) / (W / 2);
    const dy = (y - H / 2) / (H / 2);
    const vig = Math.max(0, Math.sqrt(dx * dx + dy * dy) - 0.72) * 26;
    const grain = (hash2i(x, y, 91) - 0.5) * 5;
    buf[i] = clamp255(buf[i] - vig + grain);
    buf[i + 1] = clamp255(buf[i + 1] - vig * 0.9 + grain);
    buf[i + 2] = clamp255(buf[i + 2] - vig * 0.75 + grain * 0.8);
  }
}

// ---------- PNG 编码（自适应扫描线滤波 + zlib） ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();
function crc32(data) {
  let c = 0xffffffff;
  for (let i = 0; i < data.length; i++) c = CRC_TABLE[(c ^ data[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}
function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crc]);
}
function paeth(a, b, c) {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}
function encodePNG() {
  const stride = W * 3;
  const raw = Buffer.alloc((stride + 1) * H);
  const prev = Buffer.alloc(stride);
  let out = 0;
  for (let y = 0; y < H; y++) {
    const srcOff = y * stride;
    // 计算各滤波器的绝对残差和，选最小者
    let bestFilter = 0;
    let bestScore = Infinity;
    // None
    {
      let score = 0;
      for (let i = 0; i < stride; i += 7) score += Math.abs(buf[srcOff + i]);
      if (score < bestScore) { bestScore = score; bestFilter = 0; }
    }
    // Sub
    {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const left = i >= 3 ? buf[srcOff + i - 3] : 0;
        let v = buf[srcOff + i] - left;
        if (v >= 128) v -= 256;
        score += v < 0 ? -v : v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = 1; }
    }
    // Up
    {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        let v = buf[srcOff + i] - prev[i];
        if (v >= 128) v -= 256;
        score += v < 0 ? -v : v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = 2; }
    }
    // Average
    {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? buf[srcOff + i - 3] : 0;
        const b = prev[i];
        let v = buf[srcOff + i] - ((a + b) >> 1);
        if (v >= 128) v -= 256;
        score += v < 0 ? -v : v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = 3; }
    }
    // Paeth
    {
      let score = 0;
      for (let i = 0; i < stride; i++) {
        const a = i >= 3 ? buf[srcOff + i - 3] : 0;
        const b = prev[i];
        const c = i >= 3 ? prev[i - 3] : 0;
        let v = buf[srcOff + i] - paeth(a, b, c);
        if (v >= 128) v -= 256;
        score += v < 0 ? -v : v;
      }
      if (score < bestScore) { bestScore = score; bestFilter = 4; }
    }
    raw[out++] = bestFilter;
    for (let i = 0; i < stride; i++) {
      const cur = buf[srcOff + i];
      let fv;
      switch (bestFilter) {
        case 0: fv = cur; break;
        case 1: fv = i >= 3 ? cur - buf[srcOff + i - 3] : cur; break;
        case 2: fv = cur - prev[i]; break;
        case 3: {
          const a = i >= 3 ? buf[srcOff + i - 3] : 0;
          fv = cur - ((a + prev[i]) >> 1);
          break;
        }
        default: {
          const a = i >= 3 ? buf[srcOff + i - 3] : 0;
          const c = i >= 3 ? prev[i - 3] : 0;
          fv = cur - paeth(a, prev[i], c);
        }
      }
      raw[out++] = fv & 0xff;
    }
    // 整行编码完成后再把当前行作为下一行的“上一行”（编码期间 prev 必须保持上一行数据，
    // 否则 Paeth 的左上字节 prev[i-3] 会被本行提前覆盖）。
    prev.set(buf.subarray(srcOff, srcOff + stride));
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(W, 0);
  ihdr.writeUInt32BE(H, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const idat = zlib.deflateSync(raw, { level: 9 });
  return Buffer.concat([
    Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

mkdirSync(join(ROOT, 'public'), { recursive: true });
const png = encodePNG();
const outPath = join(ROOT, 'public', IMAGE_SPEC.file);
writeFileSync(outPath, png);
const sha = createHash('sha256').update(png).digest('hex');
const meta = { ...IMAGE_SPEC, bytes: png.length, sha256: sha, generatedBy: 'scripts/generate-image.mjs' };
writeFileSync(join(ROOT, 'public', IMAGE_SPEC.metaFile), JSON.stringify(meta, null, 2) + '\n');
console.log(`generated ${IMAGE_SPEC.file} ${W}x${H} ${(png.length / 1024 / 1024).toFixed(2)} MiB sha256=${sha.slice(0, 16)}…`);

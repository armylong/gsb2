// 生成内置标本图：确定性、无随机噪声，便于压缩与跨构建比对。
// 运行：node scripts/make-specimen.mjs -> app/public/specimen.png
import { writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { deflateSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const outPath = resolve(here, '../app/public/specimen.png');

const W = 1024;
const H = 768;
const px = new Uint8Array(W * H * 4);

let seed = 20240711;
const rand = () => {
  seed = (seed * 1664525 + 1013904223) >>> 0;
  return seed / 0x100000000;
};
const clamp = (v) => (v < 0 ? 0 : v > 255 ? 255 : v | 0);
const put = (x, y, r, g, b, a = 1) => {
  if (x < 0 || y < 0 || x >= W || y >= H) return;
  const i = (y * W + x) * 4;
  const alpha = a < 0 ? 0 : a > 1 ? 1 : a;
  px[i] = clamp(px[i] * (1 - alpha) + r * alpha);
  px[i + 1] = clamp(px[i + 1] * (1 - alpha) + g * alpha);
  px[i + 2] = clamp(px[i + 2] * (1 - alpha) + b * alpha);
  px[i + 3] = 255;
};

// 1) 羊皮纸底色 + 暗角 + 低频纤维纹
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const nx = (x - W / 2) / (W / 2);
    const ny = (y - H / 2) / (H / 2);
    const vignette = 1 - 0.16 * (nx * nx + ny * ny);
    const fibre =
      Math.sin(x * 0.055 + Math.sin(y * 0.021) * 3) * 2.2 +
      Math.sin(y * 0.071 + Math.cos(x * 0.013) * 2) * 2.0 +
      Math.sin((x + y) * 0.032) * 1.2;
    const base = 214 + fibre * 1.8;
    const i = (y * W + x) * 4;
    px[i] = clamp((base - 2) * vignette);
    px[i + 1] = clamp((base - 14) * vignette);
    px[i + 2] = clamp((base - 34) * vignette);
    px[i + 3] = 255;
  }
}

// 2) 沉淀层：横贯画面的波浪色带
const BANDS = [
  [214, 196, 150],
  [196, 178, 122],
  [202, 190, 160],
  [180, 156, 112],
  [210, 200, 174],
];
const bandTop = (x) =>
  Math.sin(x * 0.011 + 0.6) * 26 + Math.sin(x * 0.027 + 1.9) * 9 + Math.sin(x * 0.061 + 0.3) * 3;
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const t = (y - bandTop(x)) / H;
    const band = ((Math.floor(t * BANDS.length * 3) % BANDS.length) + BANDS.length) % BANDS.length;
    const strength = 0.34 + 0.16 * Math.sin(t * Math.PI * 4);
    const c = BANDS[band];
    put(x, y, c[0], c[1], c[2], strength);
  }
}

// 3) 网格（显微标尺感，极低对比）
for (let y = 0; y < H; y++) {
  for (let x = 0; x < W; x++) {
    const gx = x % 64;
    const gy = y % 64;
    if (gx === 0 || gy === 0) put(x, y, 110, 98, 72, 0.22);
    if (gx === 0 && gy === 0) put(x, y, 96, 86, 62, 0.25);
  }
}

// 4) 圆形结构（孢子/细胞），同心环 + 核
const TONES = [
  [58, 122, 104],
  [156, 92, 58],
  [92, 84, 128],
];
for (let n = 0; n < 16; n++) {
  const cx = 80 + rand() * (W - 160);
  const cy = 80 + rand() * (H - 160);
  const r = 26 + rand() * 74;
  const tone = n % 3;
  const rings = 3 + Math.floor(rand() * 4);
  const [cr, cg, cb] = TONES[tone];
  const r0 = Math.floor(r);
  for (let y = Math.floor(cy) - r0; y <= cy + r0; y++) {
    for (let x = Math.floor(cx) - r0; x <= cx + r0; x++) {
      const dx = x - cx;
      const dy = y - cy;
      const d = Math.sqrt(dx * dx + dy * dy);
      if (d > r) continue;
      const edge = Math.min(1, (r - d) * 0.9);
      const ring = 0.42 + 0.28 * Math.sin((d / r) * rings * Math.PI * 2 + tone);
      const rim = Math.max(0, 1 - Math.abs(d - r + 1.4) * 0.6);
      const nucleus = Math.max(0, 1 - d / 10) * 0.6;
      put(x, y, cr, cg, cb, 0.85 * ring * edge);
      put(x, y, cr - 30, cg - 20, cb - 12, 0.1 * edge);
      put(x, y, 255, 250, 232, nucleus * edge);
      put(x, y, 92, 78, 54, rim * 0.55);
    }
  }
}

// 5) 边框与角标
for (let t = 0; t < 8; t++) {
  for (let x = 0; x < W; x++) {
    put(x, t, 96, 76, 46, 1);
    put(x, H - 1 - t, 96, 76, 46, 1);
  }
  for (let y = 0; y < H; y++) {
    put(t, y, 96, 76, 46, 1);
    put(W - 1 - t, y, 96, 76, 46, 1);
  }
}
for (const [cx, cy] of [[36, 36], [W - 36, 36], [36, H - 36], [W - 36, H - 36]]) {
  for (let dy = -10; dy <= 10; dy++) {
    for (let dx = -10; dx <= 10; dx++) {
      if (Math.abs(dx) < 2 || Math.abs(dy) < 2) put(cx + dx, cy + dy, 70, 56, 34, 0.9);
    }
  }
}

// 6) 左下角比例尺
const barX = 44;
const barY = H - 64;
for (let y = barY; y < barY + 22; y++) for (let x = barX; x < barX + 260; x++) put(x, y, 250, 247, 236, 0.94);
for (let i = 0; i <= 10; i++) {
  const x = barX + i * 26;
  for (let y = barY; y < barY + 22; y++) put(x, y, 70, 56, 34, 0.9);
}
for (let x = barX; x < barX + 260; x++) {
  put(x, barY, 70, 56, 34, 0.9);
  put(x, barY + 21, 70, 56, 34, 0.9);
}

// 7) 右上角色阶条，便于肉眼核对导出质量
for (let y = 44; y < 62; y++) {
  for (let x = W - 224; x < W - 44; x++) {
    const t = (x - (W - 224)) / 180;
    put(x, y, 54 + t * 150, 92 + t * 60, 74 + t * 20, 0.85);
  }
}

// 自己写一个最小的真彩 PNG（8bit RGB，filter 0），避免库的调色板分支影响可复现性。
function encodePng(rgba, w, h) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  let o = 0;
  for (let y = 0; y < h; y++) {
    raw[o++] = 0; // filter: none
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      raw[o++] = rgba[i];
      raw[o++] = rgba[i + 1];
      raw[o++] = rgba[i + 2];
    }
  }
  const chunk = (type, data) => {
    const len = Buffer.alloc(4);
    len.writeUInt32BE(data.length);
    const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
    const crc = Buffer.alloc(4);
    crc.writeUInt32BE(crc32(body) >>> 0);
    return Buffer.concat([len, body, crc]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0);
  ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type: truecolor
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 9 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}
function crc32(buf) {
  let c = 0xffffffff;
  for (const byte of buf) {
    c ^= byte;
    for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
  }
  return c ^ 0xffffffff;
}
const png = encodePng(px, W, H);
writeFileSync(outPath, png);
console.log('wrote', outPath, `${W}x${H}`, png.length, 'bytes');

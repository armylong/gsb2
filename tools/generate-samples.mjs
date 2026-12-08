// 可重复生成的本地样图：纯 Node(zlib) 编码 PNG，无外部依赖。
// 产物：site/samples/batch-*/*.png、site/data/manifest.json、site/data/flaky.json
import { deflateSync } from 'node:zlib';
import { mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const SITE = join(ROOT, 'site');
const SAMPLES = join(SITE, 'samples');
const DATA = join(SITE, 'data');

// ---------- 确定性随机 ----------
function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// ---------- PNG 编码（RGB 8bit） ----------
const CRC_TABLE = (() => {
  const t = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    t[n] = c >>> 0;
  }
  return t;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function chunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePNG(width, height, rgb) {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 2; // color type RGB
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;
  const stride = width * 3;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter: none
    rgb.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  return Buffer.concat([
    sig,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw, { level: 6 })),
    chunk('IEND', Buffer.alloc(0)),
  ]);
}

// ---------- 5x7 点阵字体（数字 + 少量字母） ----------
const FONT = {
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00010', '00100', '01000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['00110', '01000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00010', '01100'],
  'P': ['01110', '10001', '10001', '11110', '10000', '10000', '10000'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
};

function hslToRgb(h, s, l) {
  const a = s * Math.min(l, 1 - l);
  const f = (n) => {
    const k = (n + h / 30) % 12;
    return Math.round(255 * (l - a * Math.max(-1, Math.min(k - 3, 9 - k, 1))));
  };
  return [f(0), f(8), f(4)];
}

// ---------- 画一张图 ----------
function drawImage(width, height, index) {
  const rand = mulberry32(index * 7919 + 13);
  const hue = (index * 47) % 360;
  const rgb = Buffer.alloc(width * height * 3);
  const [r0, g0, b0] = hslToRgb(hue, 0.55, 0.55);
  const [r1, g1, b1] = hslToRgb((hue + 60) % 360, 0.6, 0.35);

  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const t = (x / width + y / height) / 2;
      const p = (y * width + x) * 3;
      rgb[p] = Math.round(r0 + (r1 - r0) * t);
      rgb[p + 1] = Math.round(g0 + (g1 - g0) * t);
      rgb[p + 2] = Math.round(b0 + (b1 - b0) * t);
    }
  }

  const rect = (x0, y0, w, h, [r, g, b]) => {
    for (let y = Math.max(0, y0); y < Math.min(height, y0 + h); y++) {
      for (let x = Math.max(0, x0); x < Math.min(width, x0 + w); x++) {
        const p = (y * width + x) * 3;
        rgb[p] = r;
        rgb[p + 1] = g;
        rgb[p + 2] = b;
      }
    }
  };
  const circle = (cx, cy, rad, c) => {
    for (let y = Math.max(0, cy - rad); y < Math.min(height, cy + rad); y++) {
      for (let x = Math.max(0, cx - rad); x < Math.min(width, cx + rad); x++) {
        if ((x - cx) ** 2 + (y - cy) ** 2 <= rad * rad) rect(x, y, 1, 1, c);
      }
    }
  };

  // 每张图固定但不同的几何装饰
  for (let i = 0; i < 6; i++) {
    const cw = Math.floor(width * (0.1 + rand() * 0.25));
    const ch = Math.floor(height * (0.1 + rand() * 0.25));
    const cx = Math.floor(rand() * (width - cw));
    const cy = Math.floor(rand() * (height - ch));
    const col = hslToRgb((hue + rand() * 180) % 360, 0.7, 0.35 + rand() * 0.4);
    if (rand() > 0.5) rect(cx, cy, cw, ch, col);
    else circle(cx + cw / 2, cy + ch / 2, Math.min(cw, ch) / 2, col);
  }

  // 中央编号（放大 4 倍的点阵字）
  const text = String(index).padStart(2, '0');
  const scale = Math.max(3, Math.floor(Math.min(width, height) / 28));
  const glyphW = 5 * scale;
  const glyphH = 7 * scale;
  const totalW = text.length * (glyphW + scale) - scale;
  const ox = Math.floor((width - totalW) / 2);
  const oy = Math.floor((height - glyphH) / 2);
  for (let i = 0; i < text.length; i++) {
    const glyph = FONT[text[i]];
    for (let gy = 0; gy < 7; gy++) {
      for (let gx = 0; gx < 5; gx++) {
        if (glyph[gy][gx] === '1') {
          rect(ox + i * (glyphW + scale) + gx * scale, oy + gy * scale, scale, scale, [255, 255, 255]);
        }
      }
    }
  }
  // 边框，肉眼区分横竖图
  rect(0, 0, width, Math.max(2, scale), [20, 20, 20]);
  rect(0, height - Math.max(2, scale), width, Math.max(2, scale), [20, 20, 20]);
  rect(0, 0, Math.max(2, scale), height, [20, 20, 20]);
  rect(width - Math.max(2, scale), 0, Math.max(2, scale), height, [20, 20, 20]);

  return encodePNG(width, height, rgb);
}

// ---------- 批次与清单 ----------
const ORIENTATIONS = [
  { key: 'landscape', w: 288, h: 216 },
  { key: 'portrait', w: 216, h: 288 },
  { key: 'square', w: 240, h: 240 },
];
const BATCH_DEFS = [
  { id: 'batch-a', title: '周六小提琴课 · 12月6日', count: 96 },
  { id: 'batch-b', title: '周日钢琴汇演 · 12月7日', count: 72 },
  { id: 'batch-c', title: '长笛小组课 · 12月8日', count: 60 },
];
// 固定位置制造缺图 / 抖动失败，保证可重复
const MISSING_EVERY = 17; // 永久 404
const FLAKY_EVERY = 11;   // 前两次请求 500，之后成功

rmSync(SAMPLES, { recursive: true, force: true });
mkdirSync(DATA, { recursive: true });

const manifest = { generatedAt: new Date().toISOString(), batches: [] };
const flaky = {}; // src -> 前 N 次请求失败

for (const def of BATCH_DEFS) {
  const batch = { id: def.id, title: def.title, coverCount: 4, photos: [] };
  const batchDir = join(SAMPLES, def.id);
  mkdirSync(batchDir, { recursive: true });

  for (let i = 0; i < def.count; i++) {
    const globalIndex = manifest.batches.reduce((n, b) => n + b.photos.length, 0) + i + 1;
    const orient = ORIENTATIONS[i % ORIENTATIONS.length];
    const file = `${String(i).padStart(3, '0')}.png`;
    const src = `samples/${def.id}/${file}`;
    const isMissing = (i + 1) % MISSING_EVERY === 0;
    const isFlaky = !isMissing && (i + 1) % FLAKY_EVERY === 0;
    const photo = {
      id: `${def.id}-${i}`,
      batchId: def.id,
      idx: i,
      src,
      width: orient.w,
      height: orient.h,
      orientation: orient.key,
      kind: isMissing ? 'missing' : isFlaky ? 'flaky' : 'normal',
    };
    batch.photos.push(photo);

    if (!isMissing) {
      const png = drawImage(orient.w, orient.h, globalIndex);
      writeFileSync(join(batchDir, file), png);
    }
    if (isFlaky) flaky[`/${src}`] = 2;
  }
  manifest.batches.push(batch);
}

writeFileSync(join(DATA, 'manifest.json'), JSON.stringify(manifest, null, 2));
writeFileSync(join(DATA, 'flaky.json'), JSON.stringify(flaky, null, 2));

const total = manifest.batches.reduce((n, b) => n + b.photos.length, 0);
const missing = manifest.batches.reduce(
  (n, b) => n + b.photos.filter((p) => p.kind === 'missing').length,
  0,
);
const flakyCount = manifest.batches.reduce(
  (n, b) => n + b.photos.filter((p) => p.kind === 'flaky').length,
  0,
);
console.log(
  `generated ${total} photo slots (${total - missing} PNG files), missing=${missing}, flaky=${flakyCount}`,
);

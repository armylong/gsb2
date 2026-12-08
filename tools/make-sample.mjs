#!/usr/bin/env node
// 生成自带的返放测试视频帧：
//   assets/sample/frames/frame_001..072.png （480x640, 12fps, 6s）
//   assets/sample/mirror-sample.webm / .mp4
//   assets/sample/poster.png / manifest.json
// 画面是合成的深蓝站姿人物，编排为：太远 → 理想居中 → 偏近偏右 → 回正，
// 供姿势对齐管线在真实 Chrome 中逐帧复放验证。不依赖任何外部素材。
import { mkdirSync, writeFileSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import zlib from 'node:zlib';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'assets', 'sample');
const FRAMES_DIR = join(OUT, 'frames');
const W = 480;
const H = 640;
const FPS = 12;
const N = 72;
const FFMPEG = process.env.FFMPEG_BIN || 'ffmpeg';

mkdirSync(FRAMES_DIR, { recursive: true });

/* ---------------- 极简 PNG 编码（无第三方依赖） ---------------- */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

function crc32(buf) {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type, data) {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const body = Buffer.concat([typeBuf, data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

function encodePng(rgba, width, height) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const stride = width * 4;
  const raw = Buffer.alloc((stride + 1) * height);
  for (let y = 0; y < height; y++) {
    raw[y * (stride + 1)] = 0; // filter none
    rgba.copy(raw, y * (stride + 1) + 1, y * stride, (y + 1) * stride);
  }
  const idat = zlib.deflateSync(raw, { level: 6 });
  return Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    pngChunk('IHDR', ihdr),
    pngChunk('IDAT', idat),
    pngChunk('IEND', Buffer.alloc(0)),
  ]);
}

/* ---------------- 软光栅画布 ---------------- */
class Canvas {
  constructor(width, height) {
    this.w = width;
    this.h = height;
    this.buf = Buffer.alloc(width * height * 4);
  }

  pixel(x, y, [r, g, b], alpha = 255) {
    x = Math.round(x);
    y = Math.round(y);
    if (x < 0 || y < 0 || x >= this.w || y >= this.h) return;
    const i = (y * this.w + x) * 4;
    if (alpha >= 255) {
      this.buf[i] = r;
      this.buf[i + 1] = g;
      this.buf[i + 2] = b;
      this.buf[i + 3] = 255;
    } else {
      const a = alpha / 255;
      const ia = 1 - a;
      this.buf[i] = Math.round(r * a + this.buf[i] * ia);
      this.buf[i + 1] = Math.round(g * a + this.buf[i + 1] * ia);
      this.buf[i + 2] = Math.round(b * a + this.buf[i + 2] * ia);
      this.buf[i + 3] = 255;
    }
  }

  rect(x, y, w, h, color, alpha = 255) {
    const x0 = Math.max(0, Math.round(x));
    const y0 = Math.max(0, Math.round(y));
    const x1 = Math.min(this.w, Math.round(x + w));
    const y1 = Math.min(this.h, Math.round(y + h));
    for (let yy = y0; yy < y1; yy++) {
      for (let xx = x0; xx < x1; xx++) this.pixel(xx, yy, color, alpha);
    }
  }

  ellipse(cx, cy, rx, ry, color, alpha = 255) {
    for (let y = Math.floor(cy - ry); y <= Math.ceil(cy + ry); y++) {
      const dy = (y - cy) / ry;
      const span = rx * Math.sqrt(Math.max(0, 1 - dy * dy));
      this.rect(cx - span, y, span * 2, 1, color, alpha);
    }
  }

  circle(cx, cy, r, color, alpha = 255) {
    this.ellipse(cx, cy, r, r, color, alpha);
  }

  copyFrom(other) {
    this.buf.set(other.buf);
  }

  toPng() {
    return encodePng(this.buf, this.w, this.h);
  }
}

/* ---------------- 背景（只渲染一次，逐帧拷贝） ---------------- */
function renderBackground() {
  const c = new Canvas(W, H);
  const top = [233, 239, 245];
  const mid = [219, 228, 237];
  const wallBottom = [205, 216, 227];
  for (let y = 0; y < 520; y++) {
    const t = y / 520;
    const a = t < 0.5 ? top : mid;
    const b = t < 0.5 ? mid : wallBottom;
    const k = t < 0.5 ? t * 2 : (t - 0.5) * 2;
    const color = [
      Math.round(a[0] + (b[0] - a[0]) * k),
      Math.round(a[1] + (b[1] - a[1]) * k),
      Math.round(a[2] + (b[2] - a[2]) * k),
    ];
    c.rect(0, y, W, 1, color);
  }
  // 地板
  c.rect(0, 520, W, H - 520, [183, 193, 205]);
  for (let y = 540; y < H; y += 26) c.rect(0, y, W, 2, [166, 177, 191]);
  // 踢脚线
  c.rect(0, 512, W, 10, [163, 174, 188]);
  c.rect(0, 512, W, 2, [196, 205, 216]);
  // 墙面柔和光斑
  c.ellipse(150, 150, 220, 170, [255, 255, 255], 26);
  return c;
}

const background = renderBackground();

/* ---------------- 人物关键帧与绘制 ---------------- */
const KEYS = [
  { n: 0, h: 232, cx: 240, phase: 'too-far' },
  { n: 8, h: 232, cx: 240, phase: 'too-far' },
  { n: 22, h: 470, cx: 240, phase: 'aligned' },
  { n: 34, h: 470, cx: 240, phase: 'aligned' },
  { n: 40, h: 560, cx: 250, phase: 'too-near' },
  { n: 48, h: 600, cx: 318, phase: 'too-near-offset' },
  { n: 54, h: 600, cx: 318, phase: 'too-near-offset' },
  { n: 62, h: 500, cx: 252, phase: 'recovering' },
  { n: 71, h: 486, cx: 240, phase: 'aligned' },
];

function smoothstep(t) {
  return t * t * (3 - 2 * t);
}

function keyAt(n) {
  for (let i = 0; i < KEYS.length - 1; i++) {
    const a = KEYS[i];
    const b = KEYS[i + 1];
    if (n >= a.n && n <= b.n) {
      const t = smoothstep((n - a.n) / (b.n - a.n));
      return {
        h: a.h + (b.h - a.h) * t,
        cx: a.cx + (b.cx - a.cx) * t,
        phase: t < 0.5 ? a.phase : b.phase,
      };
    }
  }
  return { h: KEYS.at(-1).h, cx: KEYS.at(-1).cx, phase: KEYS.at(-1).phase };
}

const PERSON_MAIN = [39, 75, 115]; // #274b73 深蓝剪影
const PERSON_DARK = [30, 58, 92];
const SHOE = [20, 38, 63];

function drawPerson(frame, n) {
  const { h, cx } = keyAt(n);
  const s = h / 100; // 模型按 100 单位高设计
  const feetY = 600 + Math.sin(n * 0.5) * 2.2; // 轻微呼吸起伏
  const sway = Math.sin(n * 0.42) * 1.6;

  const X = (u) => cx + u * s;
  const Y = (up) => feetY - up * s;
  const R = (u) => u * s;

  // 地面阴影
  frame.ellipse(cx, feetY + 7, R(26), R(4.2), [16, 29, 46], 55);

  // 鞋
  frame.rect(X(-13), Y(4.6), R(10.5), R(4.6), SHOE);
  frame.rect(X(2.5), Y(4.6), R(10.5), R(4.6), SHOE);
  // 腿
  frame.rect(X(-10), Y(46), R(6.6), R(42), PERSON_DARK);
  frame.rect(X(3.4), Y(46), R(6.6), R(42), PERSON_DARK);
  // 躯干
  frame.rect(X(-13), Y(74), R(26), R(30), PERSON_MAIN);
  frame.rect(X(-11), Y(44), R(22), R(10), PERSON_MAIN); // 髋部
  // 肩
  frame.rect(X(-17), Y(78), R(34), R(8), PERSON_MAIN);
  // 手臂（带轻微摆动）
  frame.rect(X(-21 + sway * 0.4), Y(74), R(5.6), R(34), PERSON_DARK);
  frame.rect(X(15.4 - sway * 0.4), Y(74), R(5.6), R(34), PERSON_DARK);
  frame.circle(X(-18.2 + sway * 0.4), Y(39), R(3.4), PERSON_MAIN);
  frame.circle(X(18.2 - sway * 0.4), Y(39), R(3.4), PERSON_MAIN);
  // 颈
  frame.rect(X(-3.6), Y(81), R(7.2), R(5), PERSON_MAIN);
  // 头（圆心 up=90，半径 10 → 头顶正好 100 单位）
  frame.circle(cx, Y(90), R(10), PERSON_MAIN);
  // 头部一点高光，让剪影不至于完全死黑
  frame.circle(X(-3.2), Y(93.5), R(2.6), [74, 116, 160], 120);
}

/* ---------------- 生成帧 ---------------- */
const frameMeta = [];
for (let n = 0; n < N; n++) {
  const frame = new Canvas(W, H);
  frame.copyFrom(background);
  drawPerson(frame, n);
  const file = join(FRAMES_DIR, `frame_${String(n + 1).padStart(3, '0')}.png`);
  writeFileSync(file, frame.toPng());
  const k = keyAt(n);
  frameMeta.push({
    n,
    file: `frames/frame_${String(n + 1).padStart(3, '0')}.png`,
    phase: k.phase,
    figureHeightPx: Math.round(k.h),
    centerX: Math.round(k.cx),
    feetY: 600,
  });
  if ((n + 1) % 12 === 0) console.log(`  frame ${n + 1}/${N}`);
}

copyFileSync(join(FRAMES_DIR, 'frame_031.png'), join(OUT, 'poster.png'));

const manifest = {
  name: 'mirror-fit-sample',
  description:
    '合成站姿人物样片：0-20 帧由远靠近，20-34 帧理想居中，34-48 帧偏近并右移，48-71 帧回正；供姿势对齐返放测试。',
  width: W,
  height: H,
  fps: FPS,
  frameCount: N,
  durationSec: N / FPS,
  loop: true,
  phases: [
    { frames: '1-10', label: 'too-far', note: '人物偏小，应提示靠近' },
    { frames: '11-36', label: 'aligned', note: '由远靠近到理想全身取景' },
    { frames: '37-56', label: 'too-near-offset', note: '偏大、头顶逼近上沿且偏右' },
    { frames: '57-72', label: 'aligned', note: '后退并回正到理想取景' },
  ],
  frames: frameMeta,
};
writeFileSync(join(OUT, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
console.log(`frames + manifest written to ${OUT}`);

/* ---------------- 编码视频 ---------------- */
function runFfmpeg(args) {
  const result = spawnSync(FFMPEG, args, { stdio: 'inherit' });
  if (result.status !== 0) {
    throw new Error(`ffmpeg failed (${result.status}): ${args.join(' ')}`);
  }
}

const pattern = join(FRAMES_DIR, 'frame_%03d.png');
runFfmpeg([
  '-y', '-framerate', String(FPS), '-i', pattern,
  '-c:v', 'libvpx-vp9', '-pix_fmt', 'yuv420p',
  '-b:v', '0', '-crf', '34', '-row-mt', '1', '-an',
  join(OUT, 'mirror-sample.webm'),
]);
runFfmpeg([
  '-y', '-framerate', String(FPS), '-i', pattern,
  '-c:v', 'libx264', '-preset', 'medium', '-crf', '24',
  '-pix_fmt', 'yuv420p', '-movflags', '+faststart', '-an',
  join(OUT, 'mirror-sample.mp4'),
]);

console.log('sample videos encoded: mirror-sample.webm, mirror-sample.mp4');

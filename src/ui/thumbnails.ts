// 列表卡片的固定小图：纯 2D Canvas 程序化绘制，属于“轻量列表产物”。
// 它不是 3D 渲染，不加载任何 WebGL 代码；真正的三维试片在 src/stage/ 懒加载。

import type { MaterialId } from '../data/materials';

const W = 640;
const H = 400;

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function roundedRect(
  ctx: CanvasRenderingContext2D,
  x: number,
  y: number,
  w: number,
  h: number,
  r: number,
): void {
  const rr = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/** 画室背景：暖色中性渐变 + 台面柔和阴影 */
function paintStudioBackdrop(ctx: CanvasRenderingContext2D): void {
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, '#d9d4c9');
  bg.addColorStop(0.55, '#c8c2b4');
  bg.addColorStop(1, '#b3ab9c');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  const glow = ctx.createRadialGradient(W * 0.72, H * 0.2, 10, W * 0.72, H * 0.2, W * 0.7);
  glow.addColorStop(0, 'rgba(255, 246, 230, 0.55)');
  glow.addColorStop(1, 'rgba(255, 246, 230, 0)');
  ctx.fillStyle = glow;
  ctx.fillRect(0, 0, W, H);

  // 台面投影
  ctx.save();
  ctx.filter = 'blur(18px)';
  ctx.fillStyle = 'rgba(40, 34, 26, 0.30)';
  ctx.beginPath();
  ctx.ellipse(W / 2, H * 0.86, W * 0.34, H * 0.07, 0, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function tileRect() {
  const tw = W * 0.62;
  const th = H * 0.66;
  return { x: (W - tw) / 2, y: (H - th) / 2 - 6, w: tw, h: th, r: 26 };
}

/** 给试片叠一层与默认主光（右上，az=38°/el=30°）一致的光照 */
function paintLightingOverlay(
  ctx: CanvasRenderingContext2D,
  t: ReturnType<typeof tileRect>,
  opts: { highlight: number; sheen?: number; broad?: boolean },
): void {
  ctx.save();
  roundedRect(ctx, t.x, t.y, t.w, t.h, t.r);
  ctx.clip();

  const hx = t.x + t.w * 0.74;
  const hy = t.y + t.h * 0.2;
  const rad = opts.broad ? t.w * 0.75 : t.w * 0.42;
  const spec = ctx.createRadialGradient(hx, hy, 2, hx, hy, rad);
  spec.addColorStop(0, `rgba(255, 252, 244, ${opts.highlight})`);
  spec.addColorStop(0.35, `rgba(255, 248, 232, ${opts.highlight * 0.35})`);
  spec.addColorStop(1, 'rgba(255, 248, 232, 0)');
  ctx.fillStyle = spec;
  ctx.fillRect(t.x - 40, t.y - 40, t.w + 80, t.h + 80);

  if (opts.sheen) {
    const sheen = ctx.createLinearGradient(t.x, t.y + t.h, t.x + t.w, t.y);
    sheen.addColorStop(0, 'rgba(255,255,255,0)');
    sheen.addColorStop(0.42, `rgba(255,255,255,${opts.sheen * 0.25})`);
    sheen.addColorStop(0.5, `rgba(255,255,255,${opts.sheen})`);
    sheen.addColorStop(0.58, `rgba(255,255,255,${opts.sheen * 0.25})`);
    sheen.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.fillStyle = sheen;
    ctx.fillRect(t.x, t.y, t.w, t.h);
  }

  // 左下压暗，强化体积
  const shade = ctx.createLinearGradient(t.x, t.y, t.x + t.w, t.y + t.h);
  shade.addColorStop(0, 'rgba(20, 18, 14, 0)');
  shade.addColorStop(1, 'rgba(20, 18, 14, 0.22)');
  ctx.fillStyle = shade;
  ctx.fillRect(t.x, t.y, t.w, t.h);
  ctx.restore();

  // 边缘描光
  ctx.save();
  roundedRect(ctx, t.x + 0.5, t.y + 0.5, t.w - 1, t.h - 1, t.r);
  ctx.strokeStyle = 'rgba(255,255,255,0.5)';
  ctx.lineWidth = 1.4;
  ctx.stroke();
  ctx.restore();
}

function paintGlaze(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  const t = tileRect();
  ctx.save();
  roundedRect(ctx, t.x, t.y, t.w, t.h, t.r);
  const base = ctx.createLinearGradient(t.x, t.y, t.x + t.w, t.y + t.h);
  base.addColorStop(0, '#f4eee2');
  base.addColorStop(0.5, '#e6ddcb');
  base.addColorStop(1, '#cfc4ae');
  ctx.fillStyle = base;
  ctx.fill();
  ctx.clip();

  // 釉下云雾
  for (let i = 0; i < 26; i++) {
    const x = t.x + rnd() * t.w;
    const y = t.y + rnd() * t.h;
    const r = 30 + rnd() * 90;
    const cloud = ctx.createRadialGradient(x, y, 0, x, y, r);
    const warm = rnd() > 0.5;
    cloud.addColorStop(0, warm ? 'rgba(196,178,148,0.10)' : 'rgba(255,255,255,0.16)');
    cloud.addColorStop(1, 'rgba(0,0,0,0)');
    ctx.fillStyle = cloud;
    ctx.fillRect(x - r, y - r, r * 2, r * 2);
  }
  // 零星釉点
  for (let i = 0; i < 140; i++) {
    const x = t.x + rnd() * t.w;
    const y = t.y + rnd() * t.h;
    ctx.fillStyle = rnd() > 0.5 ? 'rgba(120,104,80,0.16)' : 'rgba(255,255,255,0.5)';
    ctx.beginPath();
    ctx.arc(x, y, 0.5 + rnd() * 1.1, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
  paintLightingOverlay(ctx, t, { highlight: 0.85, sheen: 0.35 });
}

function paintBrush(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  const t = tileRect();
  ctx.save();
  roundedRect(ctx, t.x, t.y, t.w, t.h, t.r);
  const base = ctx.createLinearGradient(t.x, t.y, t.x, t.y + t.h);
  base.addColorStop(0, '#dfe3ea');
  base.addColorStop(0.45, '#b6bdca');
  base.addColorStop(1, '#8d95a5');
  ctx.fillStyle = base;
  ctx.fill();
  ctx.clip();

  // 水平拉丝纹（沿 x 方向）
  for (let y = t.y; y < t.y + t.h; y += 1) {
    const a = 0.05 + rnd() * 0.16;
    const light = rnd() > 0.45;
    ctx.strokeStyle = light ? `rgba(255,255,255,${a})` : `rgba(40,46,60,${a})`;
    ctx.lineWidth = rnd() > 0.9 ? 1.6 : 1;
    const wobble = (rnd() - 0.5) * 6;
    ctx.beginPath();
    ctx.moveTo(t.x - 4, y + wobble * 0.2);
    ctx.lineTo(t.x + t.w + 4, y + wobble * 0.2);
    ctx.stroke();
  }
  // 长划痕
  for (let i = 0; i < 46; i++) {
    const y = t.y + rnd() * t.h;
    const x0 = t.x + rnd() * t.w * 0.3;
    const len = t.w * (0.3 + rnd() * 0.7);
    ctx.strokeStyle = rnd() > 0.5 ? 'rgba(255,255,255,0.22)' : 'rgba(30,36,50,0.18)';
    ctx.lineWidth = 0.8;
    ctx.beginPath();
    ctx.moveTo(x0, y);
    ctx.lineTo(Math.min(t.x + t.w, x0 + len), y + (rnd() - 0.5) * 2);
    ctx.stroke();
  }
  ctx.restore();

  // 各向异性光带：沿拉丝方向（水平）拉长
  ctx.save();
  roundedRect(ctx, t.x, t.y, t.w, t.h, t.r);
  ctx.clip();
  const bx = t.x + t.w * 0.7;
  const by = t.y + t.h * 0.26;
  ctx.translate(bx, by);
  ctx.scale(2.6, 0.55);
  const band = ctx.createRadialGradient(0, 0, 2, 0, 0, t.w * 0.3);
  band.addColorStop(0, 'rgba(255,255,250,0.8)');
  band.addColorStop(0.4, 'rgba(255,252,240,0.28)');
  band.addColorStop(1, 'rgba(255,252,240,0)');
  ctx.fillStyle = band;
  ctx.beginPath();
  ctx.arc(0, 0, t.w * 0.3, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();

  paintLightingOverlay(ctx, t, { highlight: 0.5, sheen: 0.12 });
}

function paintMatte(ctx: CanvasRenderingContext2D, rnd: () => number): void {
  const t = tileRect();
  ctx.save();
  roundedRect(ctx, t.x, t.y, t.w, t.h, t.r);
  ctx.clip();

  // 逐像素低频噪声 + 水泥色
  const img = ctx.createImageData(Math.round(t.w), Math.round(t.h));
  const data = img.data;
  const base = [178, 171, 157];
  for (let y = 0; y < t.h; y++) {
    for (let x = 0; x < t.w; x++) {
      const i = (y * Math.round(t.w) + x) * 4;
      const n =
        Math.sin(x * 0.05 + Math.sin(y * 0.03) * 3) * 7 +
        Math.sin(y * 0.07 + x * 0.02) * 6 +
        (rnd() - 0.5) * 16;
      data[i] = Math.max(0, Math.min(255, base[0] + n));
      data[i + 1] = Math.max(0, Math.min(255, base[1] + n));
      data[i + 2] = Math.max(0, Math.min(255, base[2] + n * 0.9));
      data[i + 3] = 255;
    }
  }
  ctx.putImageData(img, t.x, t.y);

  // 粗细骨料
  for (let i = 0; i < 1500; i++) {
    const x = t.x + rnd() * t.w;
    const y = t.y + rnd() * t.h;
    const r = 0.5 + rnd() * 2.4;
    const dark = rnd() > 0.42;
    ctx.fillStyle = dark
      ? `rgba(96, 90, 78, ${0.12 + rnd() * 0.3})`
      : `rgba(226, 221, 209, ${0.14 + rnd() * 0.3})`;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();

  paintLightingOverlay(ctx, t, { highlight: 0.4, broad: true });
}

const PAINTERS: Record<MaterialId, (ctx: CanvasRenderingContext2D, rnd: () => number) => void> = {
  glaze: paintGlaze,
  brush: paintBrush,
  matte: paintMatte,
};

export function paintThumbnail(container: HTMLElement, id: MaterialId): void {
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  canvas.setAttribute('aria-hidden', 'true');
  canvas.dataset.thumbCanvas = id;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;
  const rnd = mulberry32({ glaze: 101, brush: 202, matte: 303 }[id]);
  paintStudioBackdrop(ctx);
  PAINTERS[id](ctx, rnd);
  container.appendChild(canvas);
  container.dataset.thumbReady = '1';
}

export function paintAllThumbnails(): void {
  document.querySelectorAll<HTMLElement>('[data-thumb]').forEach((el) => {
    const id = el.dataset.thumb as MaterialId;
    if (id && !el.dataset.thumbReady) paintThumbnail(el, id);
  });
}

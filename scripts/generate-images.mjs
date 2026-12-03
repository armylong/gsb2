// Generates a labelled image set for the selection lab.
// Every image carries its id + intrinsic pixel size, plus a fixed-size
// micro-texture so resolution differences stay visible when scaled down.
import sharp from 'sharp';
import { mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(root, 'public', 'images');

// Accent colors match the UI palette (categorical slots 1-3 + neutral default).
const GROUP_COLORS = {
  'same-ratio': { bg: '#0b2440', accent: '#3987e5', ink: '#e8f2ff' },
  landscape: { bg: '#0e2a22', accent: '#199e70', ink: '#e9fff7' },
  portrait: { bg: '#33190e', accent: '#d95926', ink: '#fff1e9' },
  default: { bg: '#232322', accent: '#94a3b8', ink: '#eef2f7' },
};

function svgImage({ id, w, h, group, note }) {
  const c = GROUP_COLORS[group] ?? GROUP_COLORS.default;
  const orientation =
    group === 'landscape' ? '横图 LANDSCAPE' : group === 'portrait' ? '竖裁 PORTRAIT' : '';
  const titleSize = Math.round(Math.min(w, h) * 0.15);
  const subSize = Math.round(Math.min(w, h) * 0.065);
  const noteSize = Math.round(Math.min(w, h) * 0.038);
  const checker = 6;
  const corner = Math.max(24, Math.round(Math.min(w, h) * 0.06));
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="${c.bg}"/>
      <stop offset="1" stop-color="#000"/>
    </linearGradient>
    <!-- Fixed pixel-size micro texture: high-res images keep fine detail, low-res ones show coarse blocks when rendered at the same CSS size. -->
    <pattern id="tex" width="${checker * 2}" height="${checker * 2}" patternUnits="userSpaceOnUse">
      <rect width="${checker}" height="${checker}" fill="${c.accent}" opacity="0.06"/>
      <rect x="${checker}" y="${checker}" width="${checker}" height="${checker}" fill="${c.accent}" opacity="0.06"/>
    </pattern>
  </defs>
  <rect width="${w}" height="${h}" fill="url(#g)"/>
  <rect width="${w}" height="${h}" fill="url(#tex)"/>
  <rect x="0" y="0" width="${w}" height="${h}" fill="none" stroke="${c.accent}" stroke-width="${Math.max(2, Math.round(w / 400))}"/>
  <rect x="${corner}" y="${corner}" width="${corner * 2}" height="${corner}" fill="${c.accent}" opacity="0.85"/>
  <text x="${w / 2}" y="${h / 2 - titleSize * 0.15}" font-family="Helvetica, Arial, sans-serif"
        font-size="${titleSize}" font-weight="700" fill="${c.ink}" text-anchor="middle">${id}</text>
  <text x="${w / 2}" y="${h / 2 + subSize * 1.15}" font-family="Helvetica, Arial, sans-serif"
        font-size="${subSize}" fill="${c.accent}" text-anchor="middle">${w} × ${h} px</text>
  ${
    orientation
      ? `<text x="${w / 2}" y="${h / 2 + subSize * 2.4}" font-family="Helvetica, Arial, sans-serif"
        font-size="${noteSize}" fill="${c.ink}" opacity="0.8" text-anchor="middle">${orientation}</text>`
      : ''
  }
  ${
    note
      ? `<text x="${w / 2}" y="${h - corner * 1.4}" font-family="Helvetica, Arial, sans-serif"
        font-size="${noteSize}" fill="${c.ink}" opacity="0.65" text-anchor="middle">${note}</text>`
      : ''
  }
</svg>`);
}

// [file, id, width, height, group, note]
const IMAGES = [
  // Same 16:10 aspect ratio, five resolutions.
  ['sr-480.png', 'A1', 480, 300, 'same-ratio', '同画幅 · 480 档'],
  ['sr-720.png', 'A2', 720, 450, 'same-ratio', '同画幅 · 720 档'],
  ['sr-1080.png', 'A3', 1080, 675, 'same-ratio', '同画幅 · 1080 档'],
  ['sr-1440.png', 'A4', 1440, 900, 'same-ratio', '同画幅 · 1440 档'],
  ['sr-2160.png', 'A5', 2160, 1350, 'same-ratio', '同画幅 · 2160 档'],
  // Desktop landscape crop, three resolutions.
  ['ls-800.png', 'L0', 800, 450, 'landscape', '桌面横图 · 800 档'],
  ['ls-1600.png', 'L1', 1600, 900, 'landscape', '桌面横图 · 1600 档'],
  ['ls-2400.png', 'L2', 2400, 1350, 'landscape', '桌面横图 · 2400 档'],
  // Narrow portrait crop, three resolutions.
  ['pt-600.png', 'P0', 600, 900, 'portrait', '窄屏竖裁 · 600 档'],
  ['pt-900.png', 'P1', 900, 1350, 'portrait', '窄屏竖裁 · 900 档'],
  ['pt-1350.png', 'P2', 1350, 2025, 'portrait', '窄屏竖裁 · 1350 档'],
  // Fallback / default image.
  ['default-640.png', 'D1', 640, 400, 'default', '默认图 fallback'],
];

await mkdir(outDir, { recursive: true });
for (const [file, id, w, h, group, note] of IMAGES) {
  const svg = svgImage({ id, w, h, group, note });
  await sharp(svg).png({ compressionLevel: 9 }).toFile(path.join(outDir, file));
  console.log(`images/${file}  ${w}×${h}  ${id}`);
}

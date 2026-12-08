// 生成 10 张内置样品 SVG 苹果图（带标注锚点的底图）。
// 运行：node tools/generate-images.mjs
import { mkdir, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const OUT = join(dirname(fileURLToPath(import.meta.url)), '..', 'public', 'images');

// 与 annotations.json 顺序一致：果径、着色度递减
const SPECS = [
  { id: 'a01', r: 78, hue: 2 },  { id: 'a02', r: 76, hue: 5 },
  { id: 'a03', r: 73, hue: 8 },  { id: 'a04', r: 71, hue: 12 },
  { id: 'a05', r: 68, hue: 18 }, { id: 'a06', r: 66, hue: 22 },
  { id: 'a07', r: 63, hue: 30 }, { id: 'a08', r: 61, hue: 36 },
  { id: 'a09', r: 57, hue: 44 }, { id: 'a10', r: 53, hue: 52 },
];

function apple({ id, r, hue }) {
  const cx = 100, cy = 108;
  const body = `
    <radialGradient id="g-${id}" cx="38%" cy="32%" r="75%">
      <stop offset="0%" stop-color="hsl(${hue}, 78%, 72%)"/>
      <stop offset="55%" stop-color="hsl(${hue}, 70%, 52%)"/>
      <stop offset="100%" stop-color="hsl(${hue}, 65%, 34%)"/>
    </radialGradient>
    <ellipse cx="${cx}" cy="${cy}" rx="${r}" ry="${r - 4}" fill="url(#g-${id})"/>
    <path d="M ${cx - 4} ${cy - r + 6} q 4 -14 12 -16" stroke="#6b4a2b" stroke-width="4" fill="none" stroke-linecap="round"/>
    <ellipse cx="${cx + 14}" cy="${cy - r - 2}" rx="14" ry="7" fill="#4f8a3d" transform="rotate(-18 ${cx + 14} ${cy - r - 2})"/>
    <ellipse cx="${cx - r * 0.32}" cy="${cy - r * 0.34}" rx="${r * 0.22}" ry="${r * 0.14}" fill="#fff" opacity="0.22"/>
    <circle cx="${cx - r * 0.15}" cy="${cy + r * 0.2}" r="1.6" fill="#000" opacity="0.12"/>
    <circle cx="${cx + r * 0.2}" cy="${cy + r * 0.32}" r="1.3" fill="#000" opacity="0.1"/>
    <circle cx="${cx + r * 0.34}" cy="${cy - r * 0.05}" r="1.1" fill="#000" opacity="0.1"/>`;
  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 200" width="200" height="200" role="img" aria-label="样品 ${id}">
  <rect width="200" height="200" rx="10" fill="#faf7f1"/>${body}
</svg>`;
}

await mkdir(OUT, { recursive: true });
for (const s of SPECS) {
  await writeFile(join(OUT, `apple-${s.id}.svg`), apple(s), 'utf8');
}
console.log(`wrote ${SPECS.length} svg files to ${OUT}`);

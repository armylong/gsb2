import { BATCHES, getCard } from '../data';
import type { BatchId } from '../data';
import type { Quality } from '../types';

/** 低清做小尺寸 + 模糊，高清给足细节，肉眼可分辨两档 */
const LOW_W = 32;
const HIGH_W = 960;

function hashSeed(input: string): number {
  let h = 2166136261;
  for (let i = 0; i < input.length; i++) {
    h ^= input.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return h >>> 0;
}

function mulberry32(seed: number): () => number {
  let a = seed;
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function esc(s: string): string {
  return s.replace(/[<>&"]/g, (c) =>
    c === '<' ? '&lt;' : c === '>' ? '&gt;' : c === '&' ? '&amp;' : '&quot;',
  );
}

export interface GeneratedImage {
  dataUrl: string;
  width: number;
  height: number;
}

/** 用程序生成带编号的图片（SVG data URL），无需任何外部资源 */
export function generateImage(
  cardId: string,
  batchId: BatchId,
  quality: Quality,
): GeneratedImage {
  const card = getCard(cardId);
  const ratio = card.height / card.width;
  const isLow = quality === 'low';
  const width = isLow ? LOW_W : HIGH_W;
  const height = Math.round(width * ratio);

  const batch = BATCHES.find((b: (typeof BATCHES)[number]) => b.id === batchId) ?? BATCHES[0];
  const rnd = mulberry32(hashSeed(`${batchId}:${cardId}:${quality}`));
  const baseHue = (hashSeed(cardId) % 360 + batch.hueShift) % 360;

  const shapes: string[] = [];
  const shapeCount = isLow ? 3 : 9;
  for (let i = 0; i < shapeCount; i++) {
    const cx = rnd() * width;
    const cy = rnd() * height;
    const r = (isLow ? 0.18 : 0.1) + rnd() * (isLow ? 0.2 : 0.16);
    const rr = Math.min(width, height) * r;
    const hue = (baseHue + rnd() * 60 - 30 + 360) % 360;
    const fill = `hsl(${Math.round(hue)} 70% ${isLow ? 55 : 62}% / ${isLow ? 0.55 : 0.45})`;
    if (rnd() > 0.5) {
      shapes.push(`<circle cx="${cx.toFixed(1)}" cy="${cy.toFixed(1)}" r="${rr.toFixed(1)}" fill="${fill}"/>`);
    } else {
      const x = (cx - rr).toFixed(1);
      const y = (cy - rr).toFixed(1);
      shapes.push(
        `<rect x="${x}" y="${y}" width="${(rr * 2).toFixed(1)}" height="${(rr * 2).toFixed(1)}" rx="${(rr * 0.25).toFixed(1)}" fill="${fill}"/>`,
      );
    }
  }

  const fontSize = Math.min(width, height) * (isLow ? 0.3 : 0.34);
  const labelSize = Math.min(width, height) * (isLow ? 0.12 : 0.055);
  const [num] = cardId.split('-').slice(1);
  const qualityLabel = isLow ? '低清样片 LQIP' : '高清原图 HD';

  const svg = `<?xml version="1.0" encoding="UTF-8"?>
<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">
  <defs>
    <linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="hsl(${baseHue} 72% ${isLow ? 40 : 30}%)"/>
      <stop offset="1" stop-color="hsl(${(baseHue + 50) % 360} 72% ${isLow ? 62 : 52}%)"/>
    </linearGradient>
  </defs>
  <rect width="${width}" height="${height}" fill="url(#g)"/>
  ${shapes.join('\n  ')}
  <text x="${width / 2}" y="${height / 2}" text-anchor="middle" dominant-baseline="central"
    font-family="Helvetica, Arial, sans-serif" font-weight="700" font-size="${fontSize.toFixed(1)}"
    fill="rgba(255,255,255,${isLow ? 0.85 : 0.95})">${esc(num ?? cardId)}</text>
  <text x="${width * 0.04}" y="${height - labelSize * 0.6}" text-anchor="start"
    font-family="Helvetica, Arial, sans-serif" font-size="${labelSize.toFixed(1)}"
    fill="rgba(255,255,255,0.92)">${esc(qualityLabel)} · ${esc(batch.label)}</text>
  <text x="${width * 0.96}" y="${labelSize * 1.4}" text-anchor="end"
    font-family="Helvetica, Arial, sans-serif" font-size="${labelSize.toFixed(1)}"
    fill="rgba(255,255,255,0.75)">${esc(cardId)}</text>
</svg>`;

  return {
    dataUrl: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`,
    width,
    height,
  };
}

export class MockAbortError extends Error {
  constructor() {
    super('请求已被主动取消（AbortError）');
    this.name = 'AbortError';
  }
}

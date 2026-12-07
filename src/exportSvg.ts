import type { ClockDef, LayoutResult, Prim } from './types';
import { FONT_STACK } from './types';
import { bannerLines, cardInner } from './layout';
import { textWidth, fontString } from './text';

function esc(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function paintAttrs(p: Prim): string {
  const a: string[] = [];
  if (p.stroke !== undefined) a.push(`stroke="${esc(p.stroke)}"`);
  if (p.strokeWidth !== undefined) a.push(`stroke-width="${p.strokeWidth}"`);
  if (p.fill !== undefined) a.push(`fill="${esc(p.fill)}"`);
  if (p.opacity !== undefined) a.push(`opacity="${p.opacity}"`);
  if (p.dash) a.push(`stroke-dasharray="${esc(p.dash)}"`);
  if (p.linecap) a.push(`stroke-linecap="${p.linecap}"`);
  return a.join(' ');
}

/** Serialise one declarative primitive to an SVG element string. */
export function primToSvg(p: Prim): string {
  const paint = paintAttrs(p);
  switch (p.kind) {
    case 'line':
      return `<line x1="${p.x1}" y1="${Number(p.y1).toFixed(2)}" x2="${p.x2}" y2="${Number(p.y2).toFixed(2)}" ${paint}/>`;
    case 'circle':
      return `<circle cx="${p.cx}" cy="${p.cy}" r="${p.r}" ${paint}/>`;
    case 'ellipse':
      return `<ellipse cx="${p.cx}" cy="${p.cy}" rx="${p.rx}" ry="${p.ry}" ${paint}/>`;
    case 'rect':
      return `<rect x="${p.x}" y="${p.y}" width="${p.width}" height="${p.height}"${p.rx ? ` rx="${p.rx}" ry="${p.rx}"` : ''} ${paint}/>`;
    case 'path':
      return `<path d="${esc(p.d ?? '')}" ${paint}/>`;
    case 'polygon':
      return `<polygon points="${esc(p.points ?? '')}" ${paint}/>`;
    case 'text': {
      const ls = p.letterSpacing ? ` letter-spacing="${p.letterSpacing}"` : '';
      const ff = p.fontFamily ? ` font-family="${esc(p.fontFamily)}"` : '';
      const anchor = p.textAnchor ? ` text-anchor="${p.textAnchor}"` : '';
      return `<text x="${p.x}" y="${p.y}" font-size="${p.fontSize ?? 13}" font-weight="${p.fontWeight ?? 400}"${ff}${anchor}${ls} fill="${esc(p.fill ?? '#222')}">${esc(p.text ?? '')}</text>`;
    }
    default:
      return '';
  }
}

export interface BuildExportOptions {
  clock: ClockDef;
  layout: LayoutResult;
}

const CARD_STROKE = '#c7d0dd';
const LEADER_NORMAL = '#8294ab';
const ACCENT = '#1d4ed8';
const WARN = '#dc2626';

/** Build a standalone, self-contained SVG document of the current canvas size. */
export function buildExportSvg({ clock, layout }: BuildExportOptions): string {
  const { W, H, clock: ct } = layout;
  const out: string[] = [];

  out.push(`<rect width="${W}" height="${H}" fill="#ffffff"/>`);
  out.push(`<rect x="0.75" y="0.75" width="${W - 1.5}" height="${H - 1.5}" fill="none" stroke="#dde3ec" stroke-width="1.5"/>`);

  // Clock line art (base zoom only; preview zoom is a viewport concern).
  out.push(
    `<g transform="translate(${ct.ox.toFixed(2)} ${ct.oy.toFixed(2)}) scale(${ct.scale.toFixed(5)})">`,
  );
  for (const p of clock.prims) out.push(`  ${primToSvg(p)}`);
  out.push('</g>');

  const ordered = [...layout.sideOrder.left, ...layout.sideOrder.right];

  // Leader lines first so badge/card covers the joints.
  for (const gid of ordered) {
    const c = layout.cards[gid];
    const warn = layout.warningIds.has(gid);
    const elbowX = c.side === 'left' ? layout.elbowL : layout.elbowR;
    const edgeX = c.side === 'left' ? c.x + c.w : c.x;
    const color = warn ? WARN : LEADER_NORMAL;
    const sw = warn ? 2.2 : 1.6;
    const dash = warn ? ' stroke-dasharray="7 4"' : '';
    out.push(
      `<path d="M ${edgeX.toFixed(1)} ${c.cy.toFixed(1)} L ${elbowX} ${c.cy.toFixed(1)} L ${c.anchor.x.toFixed(1)} ${c.anchor.y.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw}"${dash} stroke-linejoin="round" stroke-linecap="round"/>`,
    );
  }

  // Numbered anchor markers on the parts.
  for (const gid of ordered) {
    const c = layout.cards[gid];
    const warn = layout.warningIds.has(gid);
    const fill = warn ? WARN : ACCENT;
    out.push(
      `<circle cx="${c.anchor.x.toFixed(1)}" cy="${c.anchor.y.toFixed(1)}" r="12" fill="#ffffff" stroke="${fill}" stroke-width="2.5"/>`,
    );
    out.push(
      `<circle cx="${c.anchor.x.toFixed(1)}" cy="${c.anchor.y.toFixed(1)}" r="8.5" fill="${fill}"/>`,
    );
    out.push(
      `<text x="${c.anchor.x.toFixed(1)}" y="${(c.anchor.y + 3.6).toFixed(1)}" font-size="11" font-weight="700" text-anchor="middle" fill="#ffffff">${c.number}</text>`,
    );
  }

  // Annotation cards.
  for (const gid of ordered) {
    const c = layout.cards[gid];
    const warn = layout.warningIds.has(gid);
    const inner = cardInner(c.metrics);
    const accent = warn ? WARN : ACCENT;
    out.push(`<g>`);
    out.push(
      `<rect x="${(c.x + 2).toFixed(1)}" y="${(c.y + 3).toFixed(1)}" width="${c.w}" height="${c.h}" rx="11" fill="#0f172a" opacity="0.08"/>`,
    );
    out.push(
      `<rect x="${c.x.toFixed(1)}" y="${c.y.toFixed(1)}" width="${c.w}" height="${c.h}" rx="11" fill="#ffffff" stroke="${warn ? WARN : CARD_STROKE}" stroke-width="${warn ? 2 : 1.4}"/>`,
    );
    if (c.fixed) {
      out.push(
        `<rect x="${(c.x + c.w - 44).toFixed(1)}" y="${(c.y + 8).toFixed(1)}" width="36" height="18" rx="9" fill="#eef2ff" stroke="#c7d2fe"/>`,
      );
      out.push(
        `<text x="${(c.x + c.w - 26).toFixed(1)}" y="${(c.y + 21.2).toFixed(1)}" font-size="10.5" font-weight="600" text-anchor="middle" fill="#4338ca">固定</text>`,
      );
    }
    out.push(
      `<circle cx="${(c.x + inner.badgeCx).toFixed(1)}" cy="${(c.y + inner.badgeCy).toFixed(1)}" r="11" fill="${accent}"/>`,
    );
    out.push(
      `<text x="${(c.x + inner.badgeCx).toFixed(1)}" y="${(c.y + inner.badgeCy + 4).toFixed(1)}" font-size="12" font-weight="700" text-anchor="middle" fill="#ffffff">${c.number}</text>`,
    );
    c.metrics.titleLines.forEach((line, i) => {
      out.push(
        `<text x="${(c.x + inner.titleX).toFixed(1)}" y="${(c.y + inner.titleBase(i)).toFixed(1)}" font-size="14" font-weight="600" fill="#0f172a">${esc(line)}</text>`,
      );
    });
    c.metrics.bodyLines.forEach((line, i) => {
      out.push(
        `<text x="${(c.x + inner.bodyX).toFixed(1)}" y="${(c.y + inner.bodyBase(i)).toFixed(1)}" font-size="12.5" fill="#475569">${esc(line)}</text>`,
      );
    });
    out.push('</g>');
  }

  // Warning banner (space / crossing problems), kept inside the exported file.
  const lines = bannerLines(layout);
  if (lines.length > 0) {
    const font = fontString(12.5, 600);
    const maxW = Math.max(...lines.map((l) => textWidth(`⚠ ${l}`, font)));
    const bw = Math.min(W - 48, maxW + 36);
    const bh = lines.length * 19 + 18;
    const bx = (W - bw) / 2;
    const by = 10;
    out.push(
      `<rect x="${bx.toFixed(1)}" y="${by}" width="${bw.toFixed(1)}" height="${bh}" rx="10" fill="#fef2f2" stroke="#fca5a5" stroke-width="1.5"/>`,
    );
    lines.forEach((line, i) => {
      out.push(
        `<text x="${(bx + 18).toFixed(1)}" y="${by + 25 + i * 19}" font-size="12.5" font-weight="600" fill="#b91c1c">⚠ ${esc(line)}</text>`,
      );
    });
  }

  return [
    '<?xml version="1.0" encoding="UTF-8"?>',
    `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family='${FONT_STACK}'>`,
    `<title>挂钟结构标注图 · ${esc(clock.name)} · ${W}×${H}</title>`,
    `<style>text{font-family:${FONT_STACK};}</style>`,
    ...out,
    '</svg>',
    '',
  ].join('\n');
}

export function downloadSvg(svg: string, filename: string): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

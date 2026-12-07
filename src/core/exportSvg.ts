// 导出「小张格图」: 生成自包含 SVG 字符串(浅色纸质, 含格内数字、状态、点编号、
// 图例与 <metadata> 复核数据)。同一份 SVG 可直接下载, 也可栅格化为 PNG。

import type { CellStatus, CountResult, Sample } from './types';
import { localToSample } from './geometry';
import { MAP_COLORS, heatStyle, heatMaxOf } from './colors';

export const RULE_VERSION = 'tie-rule-v1';

export const RULE_TEXT =
  '归属规则(R1-R6): R1 普通圆心按半开区间落格; R2 压内部公共竖线归右侧格; ' +
  'R3 压内部公共横线归下侧格; R4 压内部公共角归右下方格(每点只归一格); ' +
  'R5 压网格最外圈外框线/外框角归唯一相邻内侧格; R6 圆心在网格外记为网格外不计格。' +
  '格子状态: 用户勾除=未观察; 格心在样片外框外=超出范围; 其余为已观察(计数可为0)。';

export interface GridSvgOptions {
  showRingIds?: boolean;
  allPointIds?: boolean;
  heatMax?: number;
  exportedAt?: string;
}

function esc(s: string | number): string {
  return String(s)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

function pointsAttr(pts: Array<{ x: number; y: number }>): string {
  return pts.map((p) => `${p.x.toFixed(2)},${p.y.toFixed(2)}`).join(' ');
}

interface LegendItem {
  swatch: string; // svg inner for swatch
  label: string;
  w: number;
}

export function buildGridSvg(sample: Sample, result: CountResult, opts: GridSvgOptions = {}): { svg: string; width: number; height: number } {
  const W = sample.width;
  const H = sample.height;
  const M = 46; // 左右留白
  const TOP = 66; // 标题带
  const BOTTOM = 96; // 图例带
  const width = W + M * 2;
  const height = H + TOP + BOTTOM;
  const heatMax = opts.heatMax ?? heatMaxOf([...result.cells.values()]);
  const exportedAt = opts.exportedAt ?? new Date().toISOString();
  const conventionLabel = result.convention === 'center' ? '口径一 · 按圆心落格(压线按 R2-R5 唯一归属)' : '口径二 · 只数整颗圆完全在同一格内';

  const g = result.grid;
  const s = g.cell;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" font-family="system-ui,-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei',sans-serif">`,
  );
  parts.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);
  parts.push(
    `<metadata id="dotgrid-review-data"><![CDATA[${JSON.stringify({
      app: 'dot-grid-review',
      ruleVersion: RULE_VERSION,
      exportedAt,
      sample: { id: sample.id, name: sample.name, frame: sample.frame },
      grid: g,
      convention: result.convention,
      excluded: result.excluded,
      rule: RULE_TEXT,
      cells: [...result.cells.values()].map((c) => ({
        key: c.key,
        col: c.col,
        row: c.row,
        status: c.status,
        count: c.count,
        pointIds: c.pointIds,
        centerPointIds: c.centerPointIds,
      })),
      assignments: result.assignments.map((a) => ({
        id: a.point.id,
        x: a.point.x,
        y: a.point.y,
        r: a.point.r,
        centerCell: a.centerCell?.key ?? null,
        countedCell: a.countedCell?.key ?? null,
        counted: a.counted,
        boundary: a.boundary,
        frameRelation: a.frameRelation,
        dualBoundary: a.dualBoundary,
        rule: a.rule,
      })),
    }, null, 2)}]]></metadata>`,
  );
  parts.push(`<desc>${esc(RULE_TEXT)}</desc>`);

  // 图案定义
  parts.push('<defs>');
  parts.push(
    `<pattern id="hatch-ex" patternUnits="userSpaceOnUse" width="11" height="11" patternTransform="rotate(45)">` +
      `<line x1="0" y1="0" x2="0" y2="11" stroke="${MAP_COLORS.excludedHatch}" stroke-width="2.2" opacity="0.5"/></pattern>`,
  );
  parts.push(
    `<pattern id="dots-out" patternUnits="userSpaceOnUse" width="13" height="13">` +
      `<circle cx="3.2" cy="3.2" r="1.7" fill="${MAP_COLORS.outDot}"/></pattern>`,
  );
  parts.push('</defs>');

  // 标题
  parts.push(`<text x="${M}" y="30" font-size="22" font-weight="700" fill="${MAP_COLORS.ink}">${esc(sample.name)} · 圆点格计数图</text>`);
  parts.push(
    `<text x="${M}" y="52" font-size="12.5" fill="${MAP_COLORS.secondary}">${esc(conventionLabel)} ｜ 网格 ${g.cols} 列 × ${g.rows} 行 · 格距 ${g.cell} · 平移 (${g.ox}, ${g.oy}) · 旋转 ${g.angleDeg}° ｜ 导出 ${esc(exportedAt.replace('T', ' ').slice(0, 19))}</text>`,
  );

  // 地图组(样片坐标系)
  parts.push(`<g transform="translate(${M},${TOP})">`);

  // 样片外框底(透明片纸面)
  const f = sample.frame;
  parts.push(
    `<rect x="${f.x}" y="${f.y}" width="${f.w}" height="${f.h}" rx="2" fill="#ffffff" stroke="${MAP_COLORS.sampleFrame}" stroke-width="2.4"/>`,
  );
  parts.push(
    `<text x="${f.x + 8}" y="${f.y - 8}" font-size="13" font-weight="700" fill="${MAP_COLORS.ink}" stroke="#fcfcfb" stroke-width="3" paint-order="stroke">样片外框</text>`,
  );

  // 格子填充 + 数字
  for (const c of result.cells.values()) {
    const corners = [
      localToSample(g, c.col * s, c.row * s),
      localToSample(g, (c.col + 1) * s, c.row * s),
      localToSample(g, (c.col + 1) * s, (c.row + 1) * s),
      localToSample(g, c.col * s, (c.row + 1) * s),
    ];
    const poly = `<polygon points="${pointsAttr(corners)}" />`;
    const center = localToSample(g, (c.col + 0.5) * s, (c.row + 0.5) * s);

    if (c.status === 'excluded') {
      parts.push(`<g>${poly.replace('/>', `fill="${MAP_COLORS.excludedFill}" stroke="none"/>`)}`);
      parts.push(`<polygon points="${pointsAttr(corners)}" fill="url(#hatch-ex)" />`);
      const fs = Math.max(8, Math.min(15, s * 0.2));
      parts.push(
        `<text x="${center.x}" y="${center.y + fs * 0.35}" text-anchor="middle" font-size="${fs}" font-weight="700" fill="${MAP_COLORS.excludedText}">未观察</text>`,
      );
      parts.push('</g>');
    } else if (c.status === 'out-of-range') {
      parts.push(`<polygon points="${pointsAttr(corners)}" fill="${MAP_COLORS.outFill}" />`);
      parts.push(`<polygon points="${pointsAttr(corners)}" fill="url(#dots-out)" />`);
      const fs = Math.max(7.5, Math.min(14, s * 0.18));
      if (s >= 64) {
        parts.push(
          `<text x="${center.x}" y="${center.y - fs * 0.1}" text-anchor="middle" font-size="${fs}" font-weight="600" fill="${MAP_COLORS.outText}">超出</text>` +
            `<text x="${center.x}" y="${center.y + fs * 1.15}" text-anchor="middle" font-size="${fs}" font-weight="600" fill="${MAP_COLORS.outText}">范围</text>`,
        );
      } else {
        parts.push(
          `<text x="${center.x}" y="${center.y + fs * 0.35}" text-anchor="middle" font-size="${fs}" font-weight="600" fill="${MAP_COLORS.outText}">超出范围</text>`,
        );
      }
    } else {
      const hs = heatStyle(c.count, heatMax);
      parts.push(`<polygon points="${pointsAttr(corners)}" fill="${hs.fill}" />`);
      const fs = Math.max(9, Math.min(26, s * 0.32));
      parts.push(
        `<text x="${center.x}" y="${center.y + fs * 0.36}" text-anchor="middle" font-size="${fs}" font-weight="700" fill="${hs.text}" style="font-variant-numeric:tabular-nums">${c.count}</text>`,
      );
    }
  }

  // 网格线(内细外粗)
  const line = (u1: number, v1: number, u2: number, v2: number, outer: boolean) => {
    const p1 = localToSample(g, u1, v1);
    const p2 = localToSample(g, u2, v2);
    parts.push(
      `<line x1="${p1.x.toFixed(2)}" y1="${p1.y.toFixed(2)}" x2="${p2.x.toFixed(2)}" y2="${p2.y.toFixed(2)}" stroke="${outer ? MAP_COLORS.gridOuter : MAP_COLORS.gridInner}" stroke-width="${outer ? 2.1 : 1}" />`,
    );
  };
  for (let k = 0; k <= g.cols; k += 1) {
    line(k * s, 0, k * s, g.rows * s, k === 0 || k === g.cols);
  }
  for (let l = 0; l <= g.rows; l += 1) {
    line(0, l * s, g.cols * s, l * s, l === 0 || l === g.rows);
  }

  // 格号表头(列号在网格上方, 行号在左方; 数字为 1 基, CSV 另给 0 基格号)
  const hfs = Math.max(9, Math.min(12, s * 0.16));
  for (let c = 0; c < g.cols; c += 1) {
    const p = localToSample(g, (c + 0.5) * s, -12);
    parts.push(
      `<text x="${p.x.toFixed(1)}" y="${p.y.toFixed(1)}" text-anchor="middle" font-size="${hfs}" font-weight="700" fill="${MAP_COLORS.muted}">C${c + 1}</text>`,
    );
  }
  for (let r = 0; r < g.rows; r += 1) {
    const p = localToSample(g, -12, (r + 0.5) * s);
    const ry = (p.y + hfs * 0.35).toFixed(1);
    parts.push(
      `<text x="${p.x.toFixed(1)}" y="${ry}" text-anchor="middle" font-size="${hfs}" font-weight="700" fill="${MAP_COLORS.muted}">R${r + 1}</text>`,
    );
  }

  // 点 + 边界环 + 编号
  const showIds = opts.showRingIds ?? true;
  for (const a of result.assignments) {
    const p = a.point;
    const ring = a.dualBoundary
      ? MAP_COLORS.dualRing
      : a.boundary !== 'interior' && a.boundary !== 'outside-grid'
        ? MAP_COLORS.boundaryRing
        : a.frameRelation === 'frame-line' || a.frameRelation === 'crosses-frame'
          ? '#6250d6'
          : null;
    parts.push(`<circle cx="${p.x}" cy="${p.y}" r="${p.r}" fill="${MAP_COLORS.dot}" opacity="0.92"/>`);
    if (ring) {
      parts.push(
        `<circle cx="${p.x}" cy="${p.y}" r="${p.r + 3.2}" fill="none" stroke="${ring}" stroke-width="${a.dualBoundary ? 3 : 2.1}"/>`,
      );
    }
    if (showIds && (opts.allPointIds || ring !== null)) {
      const label = p.id;
      const lx = p.x + p.r + 5;
      const ly = p.y - p.r - 5;
      parts.push(
        `<text x="${lx}" y="${ly}" font-size="${a.dualBoundary ? 13 : 11.5}" font-weight="${a.dualBoundary ? 800 : 700}" fill="${MAP_COLORS.ink}" stroke="#fcfcfb" stroke-width="3.2" paint-order="stroke">${esc(label)}</text>`,
      );
    }
  }

  parts.push('</g>');

  // 图例(底部带, 自动简单换行)
  const legendY = TOP + H + 30;
  const items: LegendItem[] = [
    {
      swatch: `<rect x="0" y="-9" width="18" height="14" fill="#ffffff" stroke="${MAP_COLORS.paperEdge}"/>`,
      label: '0 颗',
      w: 58,
    },
    {
      swatch: `<rect x="0" y="-9" width="18" height="14" fill="${heatStyle(1, 8).fill}"/>`,
      label: '少',
      w: 44,
    },
    {
      swatch: `<rect x="0" y="-9" width="18" height="14" fill="${heatStyle(8, 8).fill}"/>`,
      label: '多(蓝色深浅=计数)',
      w: 168,
    },
    {
      swatch: `<rect x="0" y="-9" width="18" height="14" fill="${MAP_COLORS.excludedFill}"/><rect x="0" y="-9" width="18" height="14" fill="url(#hatch-ex)"/>`,
      label: '未观察(勾除破损格)',
      w: 190,
    },
    {
      swatch: `<rect x="0" y="-9" width="18" height="14" fill="${MAP_COLORS.outFill}"/><rect x="0" y="-9" width="18" height="14" fill="url(#dots-out)"/>`,
      label: '超出范围(格心在样片框外)',
      w: 210,
    },
    {
      swatch: `<circle cx="9" cy="-2" r="5" fill="${MAP_COLORS.dot}"/><circle cx="9" cy="-2" r="8.5" fill="none" stroke="${MAP_COLORS.boundaryRing}" stroke-width="2"/>`,
      label: '压格线/格角(按 R2-R5 只归一格)',
      w: 250,
    },
    {
      swatch: `<circle cx="9" cy="-2" r="5" fill="${MAP_COLORS.dot}"/><circle cx="9" cy="-2" r="8.5" fill="none" stroke="${MAP_COLORS.dualRing}" stroke-width="2.6"/>`,
      label: '双压点: 样片外框 × 格线',
      w: 200,
    },
    {
      swatch: `<circle cx="9" cy="-2" r="5" fill="${MAP_COLORS.dot}"/><circle cx="9" cy="-2" r="8.5" fill="none" stroke="#6250d6" stroke-width="2"/>`,
      label: '圆压样片外框',
      w: 130,
    },
  ];
  let cx = M;
  let row = 0;
  const rowHeight = 26;
  const maxX = width - M;
  for (const item of items) {
    if (cx + item.w > maxX && cx > M) {
      cx = M;
      row += 1;
    }
    const y = legendY + row * rowHeight;
    parts.push(`<g transform="translate(${cx},${y})">${item.swatch}<text x="26" y="2" font-size="12.5" fill="${MAP_COLORS.secondary}">${esc(item.label)}</text></g>`);
    cx += item.w + 18;
  }

  parts.push('</svg>');
  return { svg: parts.join('\n'), width, height };
}

/** 给 UI 用的格状态中文。 */
export function statusText(status: CellStatus): string {
  if (status === 'excluded') return '未观察';
  if (status === 'out-of-range') return '超出范围';
  return '已观察';
}

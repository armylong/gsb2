/**
 * 独立图样导出：一张不依赖应用样式的 SVG。
 *
 * 图样里同时包含：
 * - 单位与口径、两期如何定界；
 * - 每个色阶的分段边界（左含右不含，最后一段两端都含）；
 * - 缺数 / 无法折算 / 越界图案说明；
 * - 机器可读的 metadata 与每个区块的 data 属性，供图样反查。
 *
 * 每期各有一块图例（各自定界时两期的边界不同；共用时两期边界相同，仍各画一份）。
 */

import {
  BLOCKS,
  METRIC_LABEL,
  METRIC_UNIT,
  MONTH_LABEL,
  MONTH_LONG_LABEL,
  type MonthId,
  type Metric,
} from './model.ts';
import { assignReadings, fmtEdge, intervalText, type Assigned, type Scale } from './scales.ts';
import {
  THEMES,
  fillForState,
  labelColor,
  patternDefs,
  rampSteps,
  type ThemeName,
} from './theme.ts';
import type { ResolvedBucket } from './state.ts';

export interface ExportInput {
  theme: ThemeName;
  metric: Metric;
  link: 'shared' | 'separate';
  months: MonthId[];
  buckets: Record<MonthId, ResolvedBucket>;
  title?: string;
}

const esc = (s: string): string =>
  s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const text = (
  x: number,
  y: number,
  content: string,
  opts: { size?: number; fill?: string; weight?: number; anchor?: 'start' | 'middle' | 'end' } = {},
): string => {
  const { size = 11, fill = '#0b0b0b', weight = 400, anchor = 'start' } = opts;
  return `<text x="${x}" y="${y}" font-size="${size}" font-weight="${weight}" fill="${fill}" text-anchor="${anchor}" font-family="system-ui, -apple-system, 'Segoe UI', sans-serif">${esc(content)}</text>`;
};

const stateLabel = (a: Assigned): string => {
  if (a.outside) return a.outside === 'below' ? '低于边界' : '高于边界';
  if (a.reading.state === 'missing') return '缺数';
  if (a.reading.state === 'no-stations') return '无伞站';
  return '';
};

const stateKeyOf = (a: Assigned): 'value' | 'missing' | 'no-stations' | 'below' | 'above' =>
  a.outside ?? (a.reading.state === 'value' ? 'value' : a.reading.state);

const PATTERN_LABEL = {
  missing: '缺数（无记录）',
  'no-stations': '无伞站（无法折算）',
  outside: '手工边界之外',
} as const;

const LEGEND_COLS = 2;
const LEGEND_ROW_H = 40;
const LEGEND_COL_W = 210;

export function buildExportSvg(input: ExportInput): string {
  const { theme, metric, link, months, buckets } = input;
  const t = THEMES[theme];
  const patternPrefix = `ex-${theme}`;
  const unit = METRIC_UNIT[metric];

  const scales: Partial<Record<MonthId, Scale | null>> = {};
  const assignments: Partial<Record<MonthId, Assigned[]>> = {};
  for (const m of months) {
    const scale = buckets[m].scale;
    scales[m] = scale;
    assignments[m] = scale ? assignReadings(m, buckets[m].readings, scale) : [];
  }

  const panelW = 316;
  const panelH = 232;
  const panelGap = 36;
  const left = 28;
  const mapsW = months.length === 2 ? panelW * 2 + panelGap : panelW;

  // 每期图例：最多两列
  const legendWidthFor = (m: MonthId): number => {
    const n = scales[m]?.bins.length ?? 0;
    const cols = Math.min(LEGEND_COLS, Math.max(1, n));
    return 34 + cols * LEGEND_COL_W;
  };
  const legendTotalW =
    months.reduce((acc, m) => acc + legendWidthFor(m), 0) + (months.length - 1) * 24;
  const width = Math.max(820, left * 2 + Math.max(mapsW, legendTotalW, 660));

  const headerTop = 30;
  const panelTop = 150;
  const legendTitleY = panelTop + panelH + 52;
  const maxLegendRows =
    Math.max(
      ...months.map((m) => Math.ceil((scales[m]?.bins.length ?? 1) / LEGEND_COLS)),
      1,
    );
  const legendBottom = legendTitleY + 32 + maxLegendRows * LEGEND_ROW_H + 6;
  const patternY = legendBottom + 18;
  const patternBottom = patternY + 16;
  const tableTop = patternBottom + 46;
  const tableRowH = 18;
  const tableBottom = tableTop + 30 + BLOCKS.length * tableRowH;
  const height = tableBottom + 44;

  // ---- maps ---------------------------------------------------------------
  const panels: string[] = [];
  months.forEach((m, idx) => {
    const px = left + idx * (panelW + panelGap);
    const scale = scales[m];
    const assigned = assignments[m] ?? [];
    const bucket = buckets[m];

    const headline = !scale
      ? '没有可着色数据'
      : bucket.usingLastGood
        ? '手工边界未通过，沿用上一份可用色阶'
        : scale.method === 'manual'
          ? `手工定界 · ${scale.bins.length} 段`
          : `${scale.method === 'equal' ? '等宽' : '按区块数量'} · 请求 ${scale.requested} 段，实际 ${scale.bins.length} 段`;

    const blocks = assigned
      .map((a, i) => {
        const b = BLOCKS[i];
        if (!b) return '';
        const kind = fillForState(
          theme,
          patternPrefix,
          stateKeyOf(a),
          a.binIndex,
          scale?.bins.length ?? 0,
        );
        const bin = scale && a.binIndex !== null ? scale.bins[a.binIndex] : null;
        const ink = kind.kind === 'bin' ? labelColor(theme, kind.fill) : t.ink;
        const valueText =
          a.reading.value === null
            ? ''
            : metric === 'count'
              ? String(a.reading.value)
              : fmtEdge(a.reading.value);
        const sub = a.binIndex !== null ? `B${a.binIndex + 1}` : stateLabel(a);
        const attrs = [
          `data-month="${m}"`,
          `data-block="${b.id}"`,
          `data-name="${esc(b.name)}"`,
          `data-state="${stateKeyOf(a)}"`,
          `data-value="${a.reading.value === null ? '' : fmtEdge(a.reading.value)}"`,
          `data-loans="${a.reading.loans === null ? '' : a.reading.loans}"`,
          `data-stations="${b.stations}"`,
          `data-bin="${a.binIndex === null ? '' : a.binIndex + 1}"`,
          `data-bin-label="${bin ? `${fmtEdge(bin.lo)}–${fmtEdge(bin.hi)}` : ''}"`,
        ].join(' ');
        const y = b.y + panelTop;
        return `<g id="ex-${m}-${b.id}" ${attrs}>
  <rect x="${b.x}" y="${y}" width="${b.w}" height="${b.h}" rx="4" fill="${kind.kind === 'bin' ? kind.fill : t.surface}" stroke="${t.border}" stroke-width="1"/>
  ${kind.kind === 'pattern' ? `<rect x="${b.x}" y="${y}" width="${b.w}" height="${b.h}" rx="4" fill="${kind.fill}" stroke="${t.border}" stroke-width="1"/>` : ''}
  ${valueText ? text(b.x + b.w / 2, y + 20, valueText, { size: 12, weight: 600, fill: ink, anchor: 'middle' }) : ''}
  ${text(b.x + b.w / 2, y + 32, sub, { size: 8.5, fill: kind.kind === 'bin' ? ink : t.inkSecondary, anchor: 'middle' })}
  ${text(b.x + 6, y + b.h - 6, b.name, { size: 8.5, fill: kind.kind === 'bin' ? ink : t.inkSecondary })}
</g>`;
      })
      .join('\n');

    panels.push(`<g id="ex-panel-${m}">
${text(px, panelTop - 42, MONTH_LONG_LABEL[m], { size: 15, weight: 600, fill: t.ink })}
${text(px, panelTop - 24, `${METRIC_LABEL[metric]} · 单位：${unit}${link === 'shared' ? ' · 两期共用色阶' : ''}`, { size: 10, fill: t.inkSecondary })}
${text(px, panelTop - 10, headline, { size: 10, fill: t.muted })}
<rect x="${px - 8}" y="${panelTop - 8}" width="${panelW + 16}" height="${panelH + 16}" rx="6" fill="${t.surface}" stroke="${t.grid}" stroke-width="1"/>
<g transform="translate(${px}, 0)">
${blocks}
</g>
</g>`);
  });

  // ---- legends (one per month) --------------------------------------------
  const legendGroups: string[] = [];
  let lxBase = left;
  const allEdges: Array<{ m: MonthId; edges: string }> = [];
  for (const m of months) {
    const scale = scales[m];
    const fills = rampSteps(theme, scale?.bins.length ?? 0);
    const lines: string[] = [
      `<g id="ex-legend-${m}">`,
      text(
        lxBase,
        legendTitleY,
        `${MONTH_LABEL[m]} 图例 · ${METRIC_LABEL[metric]}（${unit}）`,
        { size: 12, weight: 600, fill: t.ink },
      ),
    ];
    if (!scale || scale.bins.length === 0) {
      lines.push(text(lxBase, legendTitleY + 18, '无可着色数据', { size: 10, fill: t.muted }));
    } else {
      scale.bins.forEach((bin, i) => {
        const col = i % LEGEND_COLS;
        const row = Math.floor(i / LEGEND_COLS);
        const x = lxBase + col * LEGEND_COL_W;
        const y = legendTitleY + 24 + row * LEGEND_ROW_H;
        const count = (assignments[m] ?? []).filter((a) => a.binIndex === i).length;
        const id = `ex-legend-${m}-bin-${i + 1}`;
        lines.push(`<g id="${id}" data-legend-bin="${i + 1}" data-month="${m}" data-lo="${bin.lo}" data-hi="${bin.hi}" data-lo-inc="${bin.loInc ? 1 : 0}" data-hi-inc="${bin.hiInc ? 1 : 0}">
<rect x="${x}" y="${y}" width="26" height="16" rx="3" fill="${fills[i]}" stroke="${t.border}"/>
${text(x + 33, y + 11.5, intervalText(bin), { size: 10, fill: t.ink })}
${text(x + 33, y + 24, `B${i + 1} · ${count} 块`, { size: 9, fill: t.muted })}
</g>`);
      });
      allEdges.push({ m, edges: `${scale.bins.map((b) => fmtEdge(b.lo)).join(', ')}, ${fmtEdge(scale.bins[scale.bins.length - 1].hi)}` });
    }
    lines.push('</g>');
    legendGroups.push(lines.join('\n'));
    lxBase += legendWidthFor(m) + 24;
  }

  // ---- patterns ------------------------------------------------------------
  const patternEntries = (Object.keys(PATTERN_LABEL) as Array<keyof typeof PATTERN_LABEL>).map(
    (kind, i) => {
      const x = left + i * 200;
      const y = patternY;
      return `<g data-pattern="${kind}">
<rect x="${x}" y="${y}" width="26" height="16" rx="3" fill="url(#${patternPrefix}-pat-${kind})" stroke="${t.border}"/>
${text(x + 33, y + 11.5, PATTERN_LABEL[kind], { size: 10, fill: t.ink })}
</g>`;
    },
  );

  // ---- table ---------------------------------------------------------------
  const colX = [left, left + 78, left + 132, left + 268, left + 402, left + 528, left + 610];
  const rows: string[] = [];
  const binRange = (m: MonthId, a: Assigned | undefined): string => {
    if (!a) return '—';
    if (a.reading.state === 'missing') return '缺数';
    if (a.reading.state === 'no-stations') return '无伞站';
    if (a.binIndex === null) {
      return a.outside === 'below' ? '低于边界' : a.outside === 'above' ? '高于边界' : '无段';
    }
    const scale = scales[m];
    if (!scale) return '—';
    const bin = scale.bins[a.binIndex];
    return `${fmtEdge(bin.lo)}–${fmtEdge(bin.hi)}（B${a.binIndex + 1}）`;
  };
  rows.push(`<g id="ex-table-head">
${text(colX[0], tableTop + 4, '街区', { size: 10, weight: 600, fill: t.inkSecondary })}
${text(colX[1], tableTop + 4, '伞站', { size: 10, weight: 600, fill: t.inkSecondary })}
${text(colX[2], tableTop + 4, `${MONTH_LABEL[months[0]]} 读数 / 区间`, { size: 10, weight: 600, fill: t.inkSecondary })}
${text(colX[3], tableTop + 4, `${MONTH_LABEL[months[0]]} 借伞次数`, { size: 10, weight: 600, fill: t.inkSecondary })}
${months[1] ? text(colX[4], tableTop + 4, `${MONTH_LABEL[months[1]]} 读数 / 区间`, { size: 10, weight: 600, fill: t.inkSecondary }) : ''}
${months[1] ? text(colX[5], tableTop + 4, `${MONTH_LABEL[months[1]]} 借伞次数`, { size: 10, weight: 600, fill: t.inkSecondary }) : ''}
</g>`);
  for (let i = 0; i < BLOCKS.length; i++) {
    const b = BLOCKS[i];
    const y = tableTop + 26 + i * tableRowH;
    const cell = (m: MonthId, x: number): string => {
      const a = assignments[m]?.[i];
      const value =
        a && a.reading.value !== null ? `${fmtEdge(a.reading.value)} ${unit} · ` : '';
      return text(x, y, `${value}${binRange(m, a)}`, { size: 9.5, fill: t.inkSecondary });
    };
    const loansCell = (m: MonthId, x: number): string => {
      const a = assignments[m]?.[i];
      if (!a || a.reading.loans === null) return text(x, y, '—', { size: 9.5, fill: t.muted });
      return text(x, y, `${a.reading.loans} 次`, { size: 9.5, fill: t.inkSecondary });
    };
    rows.push(`<g id="ex-row-${b.id}" data-block="${b.id}" data-name="${esc(b.name)}">
${text(colX[0], y, b.name, { size: 9.5, fill: t.ink })}
${text(colX[1], y, String(b.stations), { size: 9.5, fill: t.inkSecondary })}
${cell(months[0], colX[2])}
${loansCell(months[0], colX[3])}
${cell(months[1], colX[4])}
${months[1] ? loansCell(months[1], colX[5]) : ''}
</g>`);
  }

  // ---- metadata ------------------------------------------------------------
  const metadata = {
    kind: 'umbrella-loans-choropleth-sample',
    community: '虚构社区',
    fictional: true,
    metric,
    unit,
    link,
    months,
    scales: Object.fromEntries(
      months.map((m) => [
        m,
        scales[m]
          ? {
              method: scales[m]!.method,
              requested: scales[m]!.requested,
              actual: scales[m]!.bins.length,
              bins: scales[m]!.bins.map((b) => ({ lo: b.lo, hi: b.hi, loInc: b.loInc, hiInc: b.hiInc })),
            }
          : null,
      ]),
    ),
    blocks: BLOCKS.map((b, i) => ({
      id: b.id,
      name: b.name,
      stations: b.stations,
      rows: Object.fromEntries(
        months.map((m) => {
          const a = assignments[m]?.[i];
          return [
            m,
            a
              ? {
                  state: stateKeyOf(a),
                  value: a.reading.value,
                  loans: a.reading.loans,
                  bin: a.binIndex === null ? null : a.binIndex + 1,
                }
              : null,
          ];
        }),
      ),
    })),
  };

  const metricLine = `${METRIC_LABEL[metric]}，单位：${unit}；${
    link === 'shared'
      ? '两期共用一套色阶（按两期合并数值定界）'
      : '两期各自定界'
  }；区间左含右不含，最后一段两端都含。`;

  const edgeLine = allEdges.length
    ? `边界值: ${allEdges.map((e) => `${MONTH_LABEL[e.m]} [${e.edges}]`).join('；')}`
    : '暂无分段';

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" role="img" aria-label="虚构社区借伞次数分段地图（含单位、图例边界、图案说明与读数表）" style="color-scheme:${theme}">
<metadata>${esc(JSON.stringify(metadata))}</metadata>
<defs>
${patternDefs(theme, patternPrefix)}
</defs>
<rect x="0" y="0" width="${width}" height="${height}" fill="${t.page}"/>
<rect x="12" y="12" width="${width - 24}" height="${height - 24}" rx="8" fill="${t.surface}" stroke="${t.grid}"/>
${text(left, headerTop + 10, input.title ?? '虚构社区 · 借伞次数地图', { size: 20, weight: 700, fill: t.ink })}
${text(left, headerTop + 32, metricLine, { size: 11, fill: t.inkSecondary })}
${text(left, headerTop + 50, edgeLine, { size: 10, fill: t.muted })}
<g id="ex-maps">${panels.join('\n')}</g>
<g id="ex-legends">${legendGroups.join('\n')}</g>
<g id="ex-patterns">${patternEntries.join('\n')}</g>
<g id="ex-table">
${text(left, tableTop - 12, '读数与所在区间（缺数 / 无伞站 / 边界外单列）', { size: 11, weight: 600, fill: t.inkSecondary })}
${rows.join('\n')}
</g>
${text(left, height - 22, '虚构数据，仅用于图例试排 · 区块色 = 所属分段，图案 = 缺数 / 无法折算 / 边界外', { size: 9, fill: t.muted })}
</svg>`;
}

export function downloadSvg(filename: string, svg: string): void {
  const blob = new Blob([svg], { type: 'image/svg+xml;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
}

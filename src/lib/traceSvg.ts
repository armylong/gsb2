/**
 * 从导出的 SVG 反查：只读图样自身的 data-* 属性，不依赖应用内部状态。
 * 浏览器面板与命令行脚本 scripts/trace-export.ts 共用同一份解析。
 *
 * 导出格式约定（export.ts 生成）：
 *   <g id="ex-<month>-<block>"
 *      data-month data-block data-name data-state data-value
 *      data-loans data-stations data-bin data-bin-label ...>
 *   <g data-legend-bin="1" data-lo data-hi data-lo-inc data-hi-inc>
 *   <g data-pattern="missing|no-stations|outside">
 */

export interface SvgBlockRecord {
  month: string;
  blockId: string;
  name: string;
  state: string;
  value: number | null;
  loans: number | null;
  stations: number | null;
  bin: number | null;
  binLabel: string | null;
}

export interface SvgLegendRecord {
  bin: number;
  month: string;
  lo: number;
  hi: number;
  loInc: boolean;
  hiInc: boolean;
}

export interface SvgSample {
  title: string;
  metric: string;
  unit: string;
  scales: Record<string, { method: string; bins: SvgLegendRecord[] }>;
  blocks: SvgBlockRecord[];
  legend: SvgLegendRecord[];
}

const attr = (tag: string, name: string): string | null => {
  const m = tag.match(new RegExp(`\\s${name}="([^"]*)"`));
  return m ? m[1] : null;
};

const num = (v: string | null): number | null => (v === null || v === '' ? null : Number(v));

function parseMetadata(svg: string): null | {
  metric: string;
  unit: string;
  scales: Record<string, { method: string; bins: Array<{ lo: number; hi: number; loInc: boolean; hiInc: boolean }> }>;
} {
  const m = svg.match(/<metadata>([\s\S]*?)<\/metadata>/);
  if (!m) return null;
  try {
    const raw = m[1]
      .replace(/&quot;/g, '"')
      .replace(/&lt;/g, '<')
      .replace(/&gt;/g, '>')
      .replace(/&amp;/g, '&');
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

export function parseExportSvg(svg: string): SvgSample {
  const meta = parseMetadata(svg);
  const blocks: SvgBlockRecord[] = [];
  for (const tag of svg.match(/<g[^>]*\sid="ex-(?:mar|apr)-[^"]*"[^>]*>/g) ?? []) {
    blocks.push({
      month: attr(tag, 'data-month') ?? '',
      blockId: attr(tag, 'data-block') ?? '',
      name: attr(tag, 'data-name') ?? '',
      state: attr(tag, 'data-state') ?? '',
      value: num(attr(tag, 'data-value')),
      loans: num(attr(tag, 'data-loans')),
      stations: num(attr(tag, 'data-stations')),
      bin: num(attr(tag, 'data-bin')),
      binLabel: attr(tag, 'data-bin-label'),
    });
  }
  const legend: SvgLegendRecord[] = [];
  for (const tag of svg.match(/<g[^>]*\sdata-legend-bin="\d+"[^>]*>/g) ?? []) {
    legend.push({
      bin: Number(attr(tag, 'data-legend-bin')),
      month: attr(tag, 'data-month') ?? '',
      lo: Number(attr(tag, 'data-lo')),
      hi: Number(attr(tag, 'data-hi')),
      loInc: attr(tag, 'data-lo-inc') === '1',
      hiInc: attr(tag, 'data-hi-inc') === '1',
    });
  }
  const patterns = [...svg.matchAll(/<g[^>]*\sdata-pattern="([^"]+)"[^>]*>/g)].map((x) => x[1]);
  const title = (svg.match(/<title>([\s\S]*?)<\/title>/)?.[1] ?? '').trim();
  return {
    title,
    metric: meta?.metric ?? '',
    unit: meta?.unit ?? '',
    scales: meta?.scales ?? {},
    blocks,
    legend,
    patterns,
  } as SvgSample & { patterns: string[] };
}

export interface TraceStep {
  title: string;
  body: string;
}

export interface TraceResult {
  found: boolean;
  steps: TraceStep[];
  summary: string;
}

const fmt = (v: number | null): string => (v === null ? '—' : String(v));

/** 图样 → 读数 → 所属段号 → 图例边界 → 为什么。 */
export function traceFromSvg(svg: string, month: string, blockId: string): TraceResult {
  const sample = parseExportSvg(svg);
  const block = sample.blocks.find((b) => b.month === month && b.blockId === blockId);
  if (!block) {
    return { found: false, steps: [], summary: `图样里没有找到 ${month}/${blockId}。` };
  }
  const legendForBlock =
    (block.bin !== null ? sample.legend.find((l) => l.month === month && l.bin === block.bin) : undefined) ??
    undefined;
  const steps: TraceStep[] = [
    {
      title: '1 · 找到街区',
      body: `${month === 'mar' ? '三月' : '四月'} · ${block.name}（${block.blockId}）：data-state=${block.state}，data-value=${fmt(block.value)}${sample.unit ? ` ${sample.unit}` : ''}，原始借伞次数 ${fmt(block.loans)}，伞站 ${fmt(block.stations)}。`,
    },
  ];

  if (block.state !== 'value' || block.value === null) {
    steps.push({
      title: '2 · 归段',
      body:
        block.state === 'missing'
          ? '缺数：不参与分段，图样用斜线图案，并在图例的「缺数」一栏列出。'
          : block.state === 'no-stations'
            ? '无伞站：无法折算成「次/站」，图样用点阵图案，不参与分段。'
            : block.state === 'below' || block.state === 'above'
              ? '读数落在手工边界之外：图样用交叉线图案，图例不计数。'
              : `状态 ${block.state}，无段号。`,
    });
    return { found: true, steps, summary: `${month}/${block.name}：${steps[1].body}` };
  }

  steps.push({
    title: '2 · 读所属段号',
    body: `图样属性 data-bin=${block.bin ?? '—'}，data-bin-label="${block.binLabel ?? '—'}"。`,
  });

  if (legendForBlock && block.value !== null) {
    const lowOk = legendForBlock.loInc ? block.value >= legendForBlock.lo : block.value > legendForBlock.lo;
    const highOk = legendForBlock.hiInc ? block.value <= legendForBlock.hi : block.value < legendForBlock.hi;
    steps.push({
      title: '3 · 回读图例边界',
      body: `图例块 ${month}/${legendForBlock.bin}：data-lo=${legendForBlock.lo}（${legendForBlock.loInc ? '含' : '不含'}）、data-hi=${legendForBlock.hi}（${legendForBlock.hiInc ? '含' : '不含'}）。代入读数 ${block.value}：${lowOk ? '≥ 下界 ✓' : '未过下界 ✗'}，${highOk ? (legendForBlock.hiInc ? '≤ 上界 ✓' : '< 上界 ✓') : '未过上界 ✗'}。`,
    });
    steps.push({
      title: '4 · 结论',
      body: `${block.name} 的读数 ${block.value} 落在 [${legendForBlock.lo}, ${legendForBlock.hi}${legendForBlock.hiInc ? ']' : ')'} 内，因此是第 ${legendForBlock.bin} 段（${block.binLabel}）。`,
    });
    return {
      found: true,
      steps,
      summary: `${block.name}：${fmt(block.value)} → B${block.bin}（${block.binLabel}）→ 边界 [${legendForBlock.lo}, ${legendForBlock.hi}${legendForBlock.hiInc ? ']' : ')'}。`,
    };
  }

  steps.push({
    title: '3 · 回读图例边界',
    body: '图样里没有与之对应的图例段——可能这一期没有可用色阶。',
  });
  return { found: true, steps, summary: `${block.name}：无对应图例段。` };
}

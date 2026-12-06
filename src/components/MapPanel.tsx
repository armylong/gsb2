import { BLOCKS, METRIC_UNIT, MONTH_LONG_LABEL, MAP_VIEW, type MonthId } from '../lib/model.ts';
import { explainValue, fmtEdge, intervalText } from '../lib/scales.ts';
import type { AppState } from '../lib/state.ts';
import { THEMES, labelColor, patternDefs, rampSteps } from '../lib/theme.ts';
import type { ChartAudit } from '../lib/audits.ts';

export interface HoverState {
  x: number;
  y: number;
  title: string;
  sub: string;
  rows: Array<[string, string]>;
  why: string;
  accent?: string;
  /** 需要突出的街区（指图例时是两期全部命中） */
  highlight?: string[] | null;
  /** 底色深浅，供提示条左侧小色块使用 */
  swatch?: string;
}

export const emptyHover: HoverState = { x: 0, y: 0, title: '', sub: '', rows: [], why: '' };

export function patternId(prefix: string, state: string): string {
  const kind = state === 'missing' ? 'missing' : state === 'no-stations' ? 'no-stations' : 'outside';
  return `${prefix}-pat-${kind}`;
}

export function mapHover(
  state: AppState,
  month: MonthId,
  audit: ChartAudit,
  blockIndex: number,
  clientX: number,
  clientY: number,
): HoverState {
  const a = audit.assigned[blockIndex];
  const b = BLOCKS[blockIndex];
  if (!a || !b) return emptyHover;
  const reading = a.reading;
  const scale = audit.bucket.scale;
  const binCount = scale?.bins.length ?? 0;
  const unit = METRIC_UNIT[state.metric];
  const rows: Array<[string, string]> = [
    ['读数', reading.value === null ? '—' : `${fmtEdge(reading.value)} ${unit}`],
    ['借伞次数', reading.loans === null ? '缺数' : `${reading.loans} 次`],
    ['伞站', `${b.stations} 站`],
  ];
  let why: string;
  let swatch: string | undefined;
  if (a.outside) {
    rows.push(['归属', '手工边界外']);
    why =
      a.outside === 'below'
        ? `读数 ${fmtEdge(reading.value as number)} 低于最低边界 ${fmtEdge(scale?.bins[0].lo ?? 0)}。手工定界没有覆盖到它：图上用交叉线标出，图例不计数。`
        : `读数 ${fmtEdge(reading.value as number)} 高于最高边界 ${fmtEdge(scale?.bins[binCount - 1].hi ?? 0)}。手工定界没有覆盖到它：图上用交叉线标出，图例不计数。`;
  } else if (reading.state === 'missing') {
    rows.push(['归属', '缺数']);
    why = '这一期没有该街区的记录，不参与分段。图上用斜线图案，图例单列在「缺数」一栏。';
  } else if (reading.state === 'no-stations') {
    rows.push(['归属', '无法折算']);
    why = `这个街区没有伞站，借伞次数无法折算成「${METRIC_UNIT.rate}」。切到「借伞次数」能看到它的原始读数；当前不参与分段，图上用点阵图案。`;
  } else if (scale && a.binIndex !== null) {
    const bin = scale.bins[a.binIndex];
    rows.push(['区间', intervalText(bin)]);
    rows.push(['段', `B${a.binIndex + 1} / ${binCount}`]);
    why = `为什么在这一段：${explainValue(bin, reading.value as number)}。${
      scale.method === 'manual'
        ? '边界由手工指定，按你输入的界线判定。'
        : scale.method === 'equal'
          ? '等宽：从数据最小到最大均分。'
          : '按有数据的区块数量切分，并列值不拆到两段。'
    }`;
    swatch = rampSteps(state.theme, binCount)[a.binIndex];
  } else {
    why = '当前没有可着色的分段。';
  }
  return {
    x: clientX,
    y: clientY,
    title: b.name,
    sub: `${MONTH_LONG_LABEL[month]} · ${audit.sharedView ? '两期共用色阶' : '本期独立定界'}`,
    rows,
    why,
    swatch,
  };
}

export function MapPanel({
  state,
  month,
  audit,
  highlight,
  onHover,
  onLeave,
}: {
  state: AppState;
  month: MonthId;
  audit: ChartAudit;
  highlight: string[] | null;
  onHover: (hover: HoverState) => void;
  onLeave: () => void;
}) {
  const t = THEMES[state.theme];
  const scale = audit.bucket.scale;
  const binCount = scale?.bins.length ?? 0;
  const fills = rampSteps(state.theme, binCount);
  const prefix = `map-${month}-${state.theme}`;

  return (
    <svg
      className="map-svg"
      viewBox={`-1 -1 ${MAP_VIEW.width + 2} ${MAP_VIEW.height + 2}`}
      width={MAP_VIEW.width}
      height={MAP_VIEW.height}
      role="img"
      aria-label={`${MONTH_LONG_LABEL[month]}借伞次数地图，共 ${binCount} 段${
        audit.sharedView ? '，两期共用色阶' : ''
      }`}
    >
      <defs dangerouslySetInnerHTML={{ __html: patternDefs(state.theme, prefix) }} />
      {audit.assigned.map((a, i) => {
        const b = BLOCKS[i];
        const lit = highlight === null || highlight.includes(b.id);
        const fill = a.binIndex !== null ? fills[a.binIndex] : null;
        const ink = fill ? labelColor(state.theme, fill) : t.inkSecondary;
        const stateKey = a.outside ?? a.reading.state;
        const valueTxt =
          a.reading.value === null
            ? ''
            : state.metric === 'count'
              ? String(a.reading.value)
              : fmtEdge(a.reading.value);
        const subTxt =
          a.binIndex !== null
            ? `B${a.binIndex + 1}`
            : stateKey === 'missing'
              ? '缺数'
              : stateKey === 'no-stations'
                ? '无法折算'
                : '边界外';
        return (
          <g
            key={`${month}-${b.id}`}
            opacity={highlight !== null && !lit ? 0.16 : 1}
            tabIndex={0}
            role="button"
            aria-label={`${b.name}，${valueTxt || '无读数'}，${subTxt}`}
            onMouseEnter={(e) => onHover(mapHover(state, month, audit, i, e.clientX, e.clientY))}
            onMouseMove={(e) => onHover(mapHover(state, month, audit, i, e.clientX, e.clientY))}
            onMouseLeave={onLeave}
            onFocus={(e) => {
              const r = (e.currentTarget as SVGGElement).getBoundingClientRect();
              onHover(mapHover(state, month, audit, i, r.right, r.top));
            }}
            onBlur={onLeave}
          >
            <rect
              x={b.x}
              y={b.y}
              width={b.w}
              height={b.h}
              rx={4}
              fill={fill ?? t.surface}
              stroke={t.border}
              strokeWidth={1}
            />
            {fill === null ? (
              <rect
                x={b.x}
                y={b.y}
                width={b.w}
                height={b.h}
                rx={4}
                fill={`url(#${patternId(prefix, stateKey)})`}
                stroke={t.border}
                strokeWidth={1}
                pointerEvents="none"
              />
            ) : null}
            {valueTxt ? (
              <text
                x={b.x + b.w / 2}
                y={b.y + 20}
                textAnchor="middle"
                fontSize={12}
                fontWeight={600}
                fill={fill ? ink : t.ink}
              >
                {valueTxt}
              </text>
            ) : null}
            <text
              x={b.x + b.w / 2}
              y={b.y + 32}
              textAnchor="middle"
              fontSize={8.5}
              fill={ink}
            >
              {subTxt}
            </text>
            <text x={b.x + 6} y={b.y + b.h - 7} fontSize={8.5} fill={fill ? ink : t.inkSecondary}>
              {b.name}
            </text>
          </g>
        );
      })}
    </svg>
  );
}

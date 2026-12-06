import { BLOCKS, METRIC_LABEL, METRIC_UNIT, MONTH_LABEL } from '../lib/model.ts';
import { binLabel, intervalText } from '../lib/scales.ts';
import type { AppState } from '../lib/state.ts';
import { THEMES, rampSteps } from '../lib/theme.ts';
import type { ChartAudit, LegendModel } from '../lib/audits.ts';
import type { HoverState } from './MapPanel.tsx';

const namesOf = (ids: string[]): string =>
  ids.map((id) => BLOCKS.find((b) => b.id === id)?.name ?? id).join('、');

/**
 * 图例：点选某一段 → 同时突出「两期」所有落入该段的街区；
 * 悬停也临时突出，移开后恢复点选状态。
 */
export function LegendPanel({
  state,
  audit,
  legend,
  selectedBin,
  onSelectBin,
  onHover,
  onLeave,
}: {
  state: AppState;
  audit: ChartAudit;
  legend: LegendModel;
  selectedBin: number | null;
  onSelectBin: (binIndex: number | null) => void;
  onHover: (hover: HoverState) => void;
  onLeave: () => void;
}) {
  const scale = legend.scale;
  const binCount = scale?.bins.length ?? 0;
  const fills = rampSteps(state.theme, binCount);
  const unit = METRIC_UNIT[state.metric];

  const hoverFor = (binIndex: number, e: { clientX: number; clientY: number }): HoverState => {
    const entry = legend.bins[binIndex];
    const ids = [...entry.ids.mar, ...entry.ids.apr];
    return {
      x: e.clientX,
      y: e.clientY,
      title: `B${binIndex + 1} · ${intervalText(scale!.bins[binIndex])}`,
      sub: '两期所有落入这一段的街区',
      rows: [
        [MONTH_LABEL.mar, `${entry.ids.mar.length} 块${entry.ids.mar.length ? `：${namesOf(entry.ids.mar)}` : ''}`],
        [MONTH_LABEL.apr, `${entry.ids.apr.length} 块${entry.ids.apr.length ? `：${namesOf(entry.ids.apr)}` : ''}`],
        ['合计', `${entry.total} 块`],
      ],
      why:
        ids.length === 0
          ? '这一段没有街区落入（手工定界允许留空段）。'
          : state.link === 'shared'
            ? '两期共用这套色阶，所以同一段的读数含义一致；两次地图都会亮起。'
            : '两期各自定界；高亮按这一段的数值区间在两期里同时查找，同值同段，所以另一期的段号可能不同。',
      highlight: ids,
      swatch: fills[binIndex],
    };
  };

  const pick = (binIndex: number) => {
    onSelectBin(selectedBin === binIndex ? null : binIndex);
  };

  return (
    <div className="legend">
      <h3>
        图例 · {METRIC_LABEL[state.metric]}（{unit}）
      </h3>
      {!scale || binCount === 0 ? (
        <div className="note">当前没有可着色数据。</div>
      ) : (
        <div role="group" aria-label="分段图例">
          {legend.bins.map((entry) => {
            const pressed = selectedBin === entry.binIndex;
            return (
              <button
                key={entry.binIndex}
                type="button"
                className="legend-row"
                aria-pressed={pressed}
                title={`B${entry.binIndex + 1}：${intervalText(scale.bins[entry.binIndex])}`}
                onClick={() => pick(entry.binIndex)}
                onMouseEnter={(e) => onHover(hoverFor(entry.binIndex, e))}
                onMouseMove={(e) => onHover(hoverFor(entry.binIndex, e))}
                onMouseLeave={onLeave}
              >
                <span className="swatch" style={{ background: fills[entry.binIndex] }} aria-hidden="true" />
                <span className="range">{binLabel(scale.bins[entry.binIndex])}</span>
                <span className="count">
                  {state.link === 'shared' ? `${entry.total}` : `${entry.ids.mar.length}+${entry.ids.apr.length}`}
                </span>
              </button>
            );
          })}
        </div>
      )}
      <div className="note" style={{ marginTop: 6 }}>
        {state.link === 'shared'
          ? '两期共用这套色阶；右侧计数为两期合计。'
          : '右侧计数：三月+四月（按数值区间在两期各自查）。'}
      </div>

      <div className="legend-special">
        <SpecialRow
          kind="missing"
          theme={state.theme}
          label="缺数"
          ids={[...audit.assigned.filter((a) => a.reading.state === 'missing').map((a) => `${a.reading.monthKey === 'mar' ? '三' : '四'}:${a.reading.blockId}`)].map((s) => s)}
        />
        <SpecialRow
          kind="no-stations"
          theme={state.theme}
          label="无伞站，无法折算"
          ids={audit.assigned.filter((a) => a.reading.state === 'no-stations').map((a) => a.reading.blockId)}
        />
        {audit.assigned.some((a) => a.outside) ? (
          <SpecialRow
            kind="outside"
            theme={state.theme}
            label="手工边界外"
            ids={audit.assigned.filter((a) => a.outside !== null).map((a) => a.reading.blockId)}
          />
        ) : null}
      </div>
    </div>
  );
}

function SpecialRow({
  kind,
  theme,
  label,
  ids,
}: {
  kind: 'missing' | 'no-stations' | 'outside';
  theme: 'light' | 'dark';
  label: string;
  ids: string[];
}) {
  const t = THEMES[theme];
  const bg =
    kind === 'missing'
      ? `repeating-linear-gradient(45deg, ${t.hatch} 0 1.5px, transparent 1.5px 6px)`
      : kind === 'no-stations'
        ? `radial-gradient(${t.hatch} 1.6px, transparent 1.6px)`
        : `repeating-linear-gradient(45deg, ${t.hatch} 0 1px, transparent 1px 4px), repeating-linear-gradient(-45deg, ${t.hatch} 0 1px, transparent 1px 4px)`;
  const names = ids.map((raw) => {
    if (raw.startsWith('三:') || raw.startsWith('四:')) {
      const [tag, id] = raw.split(':');
      const name = BLOCKS.find((b) => b.id === id)?.name ?? id;
      return `${tag === '三' ? '三月' : '四月'}·${name}`;
    }
    return BLOCKS.find((b) => b.id === raw)?.name ?? raw;
  });
  return (
    <div className="row">
      <span
        className="swatch"
        style={{ backgroundImage: bg, backgroundSize: kind === 'no-stations' ? '6px 6px' : undefined }}
        aria-hidden="true"
      />
      <span>
        {label}：{ids.length} 块{names.length > 0 ? `（${names.join('、')}）` : ''}
      </span>
    </div>
  );
}

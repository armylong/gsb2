import { useCallback, useEffect, useMemo, useReducer, useState } from 'react';
import {
  COMMUNITY,
  DATA_NOTE,
  METRIC_LABEL,
  MONTH_IDS,
  MONTH_LONG_LABEL,
  type LinkMode,
  type Metric,
  type MonthId,
} from './lib/model.ts';
import {
  createInitialState,
  effectiveBuckets,
  reducer,
  type Action,
  type AppState,
  type ResolvedBucket,
} from './lib/state.ts';
import { chartAudits, legendModel, type ChartAudit, type LegendModel } from './lib/audits.ts';
import { intervalText } from './lib/scales.ts';
import { buildExportSvg, downloadSvg } from './lib/export.ts';
import { MapPanel, type HoverState } from './components/MapPanel.tsx';
import { LegendPanel } from './components/LegendPanel.tsx';
import { SettingsPanel } from './components/SettingsPanel.tsx';
import { BoundaryEditor } from './components/BoundaryEditor.tsx';
import { ConsistencyBoard } from './components/ConsistencyBoard.tsx';
import { ProofBoard } from './components/ProofBoard.tsx';

export function App() {
  const [state, dispatch] = useReducer(reducer, undefined, () => createInitialState());
  const [hover, setHover] = useState<HoverState | null>(null);
  const [pinned, setPinned] = useState<{ bin: number | null; ids: string[] | null }>({
    bin: null,
    ids: null,
  });

  const eff = useMemo(() => effectiveBuckets(state), [state]);
  const audits = useMemo(() => chartAudits(state), [state]);
  const legend = useMemo(() => legendModel(state, audits.mar.bucket.scale), [state, audits]);
  const legendApr = useMemo(() => legendModel(state, audits.apr.bucket.scale), [state, audits]);

  useEffect(() => {
    document.documentElement.setAttribute('data-theme', state.theme);
  }, [state.theme]);

  const onLeave = useCallback(() => setHover(null), []);

  // 悬停的段高亮优先；否则用固定的段高亮
  const highlight = hover?.highlight ?? pinned.ids;

  const clearPinned = useCallback(() => {
    setPinned({ bin: null, ids: null });
    setHover(null);
  }, []);

  const pickBin = (month: MonthId, binIndex: number | null) => {
    if (binIndex === null) {
      clearPinned();
      return;
    }
    const model = month === 'mar' ? legend : legendApr;
    const entry = model.bins[binIndex];
    if (!entry) return;
    if (pinned.bin === binIndex) {
      clearPinned();
      return;
    }
    const ids = [...entry.ids.mar, ...entry.ids.apr];
    setPinned({ bin: binIndex, ids });
    setHover({
      x: 0,
      y: 0,
      title: `已固定：B${binIndex + 1} · ${intervalText(entry.bin)}`,
      sub: '点选图例段：两期所有落入这一段的街区已同时亮起',
      rows: [
        ['三月', `${entry.ids.mar.length} 块`],
        ['四月', `${entry.ids.apr.length} 块`],
      ],
      why: '再点同一段或按「清除高亮」恢复。',
      highlight: ids,
    });
  };

  const exportMonths = (months: MonthId[]) => {
    const svg = buildExportSvg({
      theme: state.theme,
      metric: state.metric,
      link: state.link,
      months,
      buckets: eff,
      title:
        months.length === 1
          ? `虚构社区 · ${MONTH_LONG_LABEL[months[0]]}借伞图样`
          : '虚构社区 · 借伞次数两期图样',
    });
    downloadSvg(`umbrella-${state.metric}-${months.join('-')}-${state.theme}.svg`, svg);
  };

  return (
    <div className="app">
      <header className="masthead">
        <div>
          <h1>{COMMUNITY} · 借伞次数图例试排</h1>
          <p>
            两期同一批街区。同一读数无论在图上还是图例里都只占一种颜色；缺数、无法折算与手工边界外
            的区块不混进色阶，用图案单列并同时写出文字。{DATA_NOTE}
          </p>
        </div>
        <div className="utility" role="group" aria-label="配色">
          <button
            className="chip"
            type="button"
            aria-pressed={state.theme === 'light'}
            onClick={() => dispatch({ type: 'set-theme', theme: 'light' })}
          >
            浅色
          </button>
          <button
            className="chip"
            type="button"
            aria-pressed={state.theme === 'dark'}
            onClick={() => dispatch({ type: 'set-theme', theme: 'dark' })}
          >
            深色
          </button>
        </div>
      </header>

      <Toolbar state={state} dispatch={dispatch} />

      <div className="boards">
        {MONTH_IDS.map((month) => (
          <MonthBoard
            key={month}
            state={state}
            month={month}
            audit={audits[month]}
            legend={month === 'mar' ? legend : legendApr}
            bucket={eff[month]}
            highlight={highlight ?? null}
            pinnedBin={pinned.bin}
            onHover={setHover}
            onLeave={onLeave}
            onPickBin={(binIndex) => pickBin(month, binIndex)}
            onClearPinned={clearPinned}
            dispatch={dispatch}
            onExport={() => exportMonths([month])}
          />
        ))}
      </div>

      <div className="below">
        <BoundaryEditor state={state} dispatch={dispatch} />
        <ConsistencyBoard state={state} audits={audits} dispatch={dispatch} />
      </div>

      <ProofBoard state={state} eff={eff} dispatch={dispatch} onExport={() => exportMonths([...MONTH_IDS])} />

      {hover && hover.title && hover.x !== 0 ? <Tooltip hover={hover} /> : null}

      {pinned.ids ? (
        <div className="pinned-bar">
          <span>
            已固定高亮：{pinned.ids.length} 块街区（图例段 B{(pinned.bin ?? 0) + 1}）
          </span>
          <button className="btn" type="button" onClick={clearPinned}>
            清除高亮
          </button>
        </div>
      ) : null}
    </div>
  );
}

function Toolbar({ state, dispatch }: { state: AppState; dispatch: (a: Action) => void }) {
  return (
    <div className="controls">
      <div className="group">
        <span className="group-title" id="metric-label">
          统计口径
        </span>
        <div className="seg" role="group" aria-labelledby="metric-label">
          {(['count', 'rate'] as const).map((m: Metric) => (
            <button
              key={m}
              type="button"
              aria-pressed={state.metric === m}
              onClick={() => dispatch({ type: 'set-metric', metric: m })}
            >
              {m === 'count' ? '借伞次数（次）' : '按站点折算（次/站）'}
            </button>
          ))}
        </div>
        <span className="note">
          {state.metric === 'count'
            ? '直接使用记录的借伞次数。'
            : '借伞次数 ÷ 街区内伞站数；没有伞站的街区无法折算，图上单列。换口径不会覆盖已调好的手工边界。'}
        </span>
      </div>

      <div className="group">
        <span className="group-title" id="link-label">
          两期定界
        </span>
        <div className="seg" role="group" aria-labelledby="link-label">
          {(['separate', 'shared'] as const).map((l: LinkMode) => (
            <button
              key={l}
              type="button"
              aria-pressed={state.link === l}
              onClick={() => dispatch({ type: 'set-link', link: l })}
            >
              {l === 'separate' ? '两期各自定界' : '两期共用一套'}
            </button>
          ))}
        </div>
        <span className="note">
          {state.link === 'separate'
            ? '每张图按自己的读数范围分段；改一张不影响另一张。'
            : '按两期合并读数分段；改一次边界，两张图与图例一起刷新。'}
        </span>
      </div>

      <div className="group">
        <span className="group-title" id="focus-label">
          主看月份
        </span>
        <div className="seg" role="group" aria-labelledby="focus-label">
          {MONTH_IDS.map((m) => (
            <button
              key={m}
              type="button"
              aria-pressed={state.focusMonth === m}
              onClick={() => dispatch({ type: 'set-focus', month: m })}
            >
              {MONTH_LONG_LABEL[m]}
            </button>
          ))}
        </div>
        <span className="note">切换只是换查看重点，不改动任何边界或口径。</span>
      </div>
    </div>
  );
}

function MonthBoard({
  state,
  month,
  audit,
  legend,
  bucket,
  highlight,
  pinnedBin,
  onHover,
  onLeave,
  onPickBin,
  onClearPinned,
  dispatch,
  onExport,
}: {
  state: AppState;
  month: MonthId;
  audit: ChartAudit;
  legend: LegendModel;
  bucket: ResolvedBucket;
  highlight: string[] | null;
  pinnedBin: number | null;
  onHover: (h: HoverState | null) => void;
  onLeave: () => void;
  onPickBin: (binIndex: number | null) => void;
  onClearPinned: () => void;
  dispatch: (a: Action) => void;
  onExport: () => void;
}) {
  const scale = audit.bucket.scale;
  const requested = audit.bucket.config.requested;
  const actual = scale?.bins.length ?? 0;
  const m = scale?.method;
  return (
    <section
      className={`card ${month === state.focusMonth ? 'is-focus' : ''}`}
      aria-labelledby={`board-${month}`}
    >
      <div className="card-head">
        <div>
          <h2 id={`board-${month}`}>
            {MONTH_LONG_LABEL[month]} · {METRIC_LABEL[state.metric]}
          </h2>
          <span className="sub">
            {state.link === 'shared' ? '两期共用色阶' : '本期独立定界'} · 单位{' '}
            {state.metric === 'count' ? '次' : '次/站'}
          </span>
        </div>
        <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          <button className="btn" type="button" onClick={onExport}>
            导出这一期
          </button>
          {month !== state.focusMonth ? (
            <button className="btn" type="button" onClick={() => dispatch({ type: 'set-focus', month })}>
              设为主看
            </button>
          ) : null}
        </div>
      </div>

      {audit.bucket.usingLastGood ? (
        <div className="status warn">
          手工边界没有通过校验，地图继续使用上一份可用色阶。改回有效边界后自动恢复。
          {audit.bucket.error ? <span className="note"> 原因：{audit.bucket.error}</span> : null}
        </div>
      ) : null}

      {m === 'equal' && actual < requested ? (
        <div className="status warn">
          请求 {requested} 段，实际只有 {actual} 段有数据：空段已并入相邻段，图例按 {actual} 段显示。
        </div>
      ) : null}

      {m === 'quantile' && actual < requested ? (
        <div className="status warn">
          按数量分段时并列值跨了切点：请求 {requested} 段，实际 {actual} 段——相同的读数没有被拆到两段。
        </div>
      ) : null}

      {state.metric === 'rate' && audit.special.noStations.length > 0 ? (
        <div className="status warn">
          本图有 {audit.special.noStations.length} 个街区没有伞站，无法折算成「次/站」：图上用点阵，不参与分段。
        </div>
      ) : null}

      {pinnedBin !== null ? (
        <div className="status info">
          已固定图例段 B{pinnedBin + 1}：两期落入该段的街区保持高亮（{highlight?.length ?? 0} 块），其余变淡。
          <button className="btn" type="button" onClick={onClearPinned} style={{ marginLeft: 8 }}>
            取消突出
          </button>
        </div>
      ) : null}

      <div className="map-wrap">
        <div>
          <MapPanel
            state={state}
            month={month}
            audit={audit}
            highlight={highlight}
            onHover={onHover}
            onLeave={onLeave}
          />
          <div className="map-caption">
            {state.metric === 'count'
              ? '区块内大号为借伞次数，小号为所属段（B1–Bn）'
              : '区块内大号为次/站，小号为所属段（B1–Bn）'}
          </div>
        </div>
        <LegendPanel
          state={state}
          audit={audit}
          legend={legend}
          selectedBin={pinnedBin}
          onSelectBin={onPickBin}
          onHover={onHover}
          onLeave={onLeave}
        />
      </div>

      <SettingsPanel state={state} month={month} bucket={bucket} onDispatch={dispatch} />
    </section>
  );
}

function Tooltip({ hover }: { hover: HoverState }) {
  const left = Math.min(hover.x + 14, window.innerWidth - 330);
  const top = Math.min(hover.y + 16, window.innerHeight - 210);
  return (
    <div className="tooltip" role="tooltip" style={{ left: Math.max(8, left), top: Math.max(8, top) }}>
      <div className="tt-title">
        {hover.swatch ? (
          <span className="tt-swatch" style={{ background: hover.swatch }} aria-hidden="true" />
        ) : null}
        <span>{hover.title}</span>
      </div>
      {hover.sub ? <div className="note">{hover.sub}</div> : null}
      {hover.rows.length > 0 ? (
        <dl className="tt-grid">
          {hover.rows.map(([k, v]) => (
            <div key={`${k}-${v}`} className="tt-pair">
              <dt className="k">{k}</dt>
              <dd>{v}</dd>
            </div>
          ))}
        </dl>
      ) : null}
      {hover.why ? <div className="tt-why">{hover.why}</div> : null}
    </div>
  );
}

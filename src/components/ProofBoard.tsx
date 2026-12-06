import { useMemo, useState } from 'react';
import { COMMUNITY, METRIC_LABEL, METRIC_UNIT, MONTH_IDS, MONTH_LABEL, MONTH_LONG_LABEL, type MonthId } from '../lib/model.ts';
import { fmtEdge } from '../lib/scales.ts';
import { rampSteps } from '../lib/theme.ts';
import type { Action, AppState, EffectiveBuckets } from '../lib/state.ts';
import { buildExportSvg } from '../lib/export.ts';
import { traceFromSvg, parseExportSvg } from '../lib/traceSvg.ts';

/**
 * 反查演示：先在本机生成与「导出」按钮完全相同的图样字符串，
 * 再只读图样里的 data-* 走到读数、段号、边界。
 */
export function ProofBoard({
  state,
  eff,
  dispatch,
  onExport,
}: {
  state: AppState;
  eff: EffectiveBuckets;
  dispatch: (a: Action) => void;
  onExport: () => void;
}) {
  const [month, setMonth] = useState<MonthId>('mar');
  const [blockId, setBlockId] = useState('wuqiao');

  const svg = useMemo(
    () =>
      buildExportSvg({
        theme: state.theme,
        metric: state.metric,
        link: state.link,
        months: [...MONTH_IDS],
        buckets: eff,
        title: '虚构社区 · 借伞次数两期图样',
      }),
    [state, eff],
  );
  const sample = useMemo(() => parseExportSvg(svg), [svg]);
  const trace = useMemo(() => traceFromSvg(svg, month, blockId), [svg, month, blockId]);
  const blocksOfMonth = sample.blocks.filter((b) => b.month === month);

  return (
    <section className="section proof" aria-labelledby="proof-heading">
      <h2 id="proof-heading">图样反查演示</h2>
      <p className="lede">
        导出图样带单位、分段边界、缺数图案，并在每个街区与每段图例里写入机器可读的 data 属性。
        下面直接拿本机生成的图样（与「导出」按钮同一份代码）演示：选一个街区，从图样反推它为什么是这个颜色。
      </p>
      <div className="proof-controls">
        <div className="seg small" role="group" aria-label="选择月份">
          {MONTH_IDS.map((m) => (
            <button key={m} type="button" aria-pressed={month === m} onClick={() => setMonth(m)}>
              {MONTH_LABEL[m]}
            </button>
          ))}
        </div>
        <select value={blockId} onChange={(e) => setBlockId(e.target.value)} aria-label="选择街区">
          {blocksOfMonth.map((b) => (
            <option key={b.blockId} value={b.blockId}>
              {b.name}（读数 {b.value === null ? '—' : fmtEdge(b.value)}）
            </option>
          ))}
        </select>
        <button className="btn primary" type="button" onClick={onExport}>
          导出两期图样（SVG）
        </button>
        <button
          className="btn"
          type="button"
          onClick={() => dispatch({ type: 'set-focus', month })}
        >
          设 {MONTH_LABEL[month]} 为主看
        </button>
      </div>

      {trace.found ? (
        <div className="proof-list">
          {trace.steps.map((s) => (
            <div className="proof-step" key={s.title}>
              <div className="n">{s.title}</div>
              <div className="detail">{s.body}</div>
            </div>
          ))}
        </div>
      ) : (
        <div className="status warn">{trace.summary}</div>
      )}

      <div className="proof-legend">
        <div className="note" style={{ marginBottom: 6 }}>
          图样自身声明的边界（与上面图例一致）：
        </div>
        {MONTH_IDS.map((m) => {
          const scale = sample.scales[m];
          const fills = rampSteps(state.theme, scale?.bins.length ?? 0);
          if (!scale) return null;
          return (
            <div className="proof-scale" key={m}>
              <span className="proof-scale-label">{MONTH_LONG_LABEL[m]}</span>
              {scale.bins.map((b, i) => (
                <span className="boundary-chip" key={i} style={{ borderColor: fills[i] }}>
                  <span className="boundary-dot" style={{ background: fills[i] }} aria-hidden="true" />
                  B{i + 1} [{b.lo}, {b.hi}
                  {b.hiInc ? ']' : ')'}
                </span>
              ))}
            </div>
          );
        })}
      </div>

      <details className="meta">
        <summary>查看图样的机器可读 metadata（截自本次生成的 SVG）</summary>
        <pre>{JSON.stringify({ metric: sample.metric, unit: sample.unit, scales: sample.scales, firstBlocks: sample.blocks.slice(0, 4) }, null, 2)}</pre>
      </details>
      <div className="hint-line">
        命令行等价演示：先 <span className="mono">npx tsx scripts/make-example.ts</span> 生成 out/umbrella-sample.svg，
        再 <span className="mono">npx tsx scripts/trace-export.ts out/umbrella-sample.svg {month} {blockId}</span>；
        输出会逐步列出 读数 → 段号 → 图例边界 → 结论。导出图样单位：{METRIC_UNIT[state.metric]}。
      </div>
      <div className="hint-line">
        当前：{COMMUNITY} · {METRIC_LABEL[state.metric]} · {state.metric === 'count' ? '借伞次数' : '按站点折算'}；主题 {state.theme === 'light' ? '浅色' : '深色'}。
      </div>
    </section>
  );
}

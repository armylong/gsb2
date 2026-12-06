import React from 'react';
import type {
  AuditIssue,
  ColumnCompare,
  ColumnId,
  ColumnMetrics,
  ColState,
  GridConfig,
  Selection,
} from '../types';
import { hitGrid, fmtDelta, statusOf } from '../grid';
import type { ResolvedSelection } from './ColumnSheet';
import { Segmented } from './controls';

export type DockTab = 'line' | 'compare' | 'audit';

const COL_NAME: Record<ColumnId, string> = { left: '左栏', right: '右栏' };
const KIND_LABEL: Record<string, string> = {
  kicker: '眉题',
  title: '标题',
  note: '说明小字',
  body: '正文',
  caption: '图注',
};

function Ruler({ delta, k, baselineY, gridY }: { delta: number; k: number; baselineY: number; gridY: number }) {
  const s = statusOf({ delta, gridY, k, aligned: Math.abs(delta) <= 0.75 });
  const color = s === 'ok' ? '#059669' : s === 'warn' ? '#d97706' : '#dc2626';
  const gy = 46;
  const by = gy + Math.max(-26, Math.min(26, delta * 2.4));
  return (
    <svg className="ruler" viewBox="0 0 320 92" role="img" aria-label="基线与网格线偏差示意图">
      <line x1="14" y1={gy} x2="306" y2={gy} stroke="#4f46e5" strokeWidth="1.5" strokeDasharray="5 4" />
      <text x="16" y={gy - 6} className="ruler-text" fill="#4f46e5">
        网格线 #{k} · y={gridY.toFixed(1)}
      </text>
      <line x1="14" y1={by} x2="306" y2={by} stroke={color} strokeWidth="2.5" />
      <text x="16" y={by + 15} className="ruler-text" fill={color}>
        实际基线 · y={baselineY.toFixed(1)} · Δ {fmtDelta(delta)}px
      </text>
      {Math.abs(by - gy) > 3 && (
        <>
          <line x1="292" y1={gy} x2="292" y2={by} stroke={color} strokeWidth="1" />
          <line x1="287" y1={gy} x2="297" y2={gy} stroke={color} strokeWidth="1" />
          <line x1="287" y1={by} x2="297" y2={by} stroke={color} strokeWidth="1" />
        </>
      )}
    </svg>
  );
}

function LineTab({
  selection,
  resolved,
  grid,
  cols,
  metrics,
  compares,
  onLocate,
}: {
  selection: Selection | null;
  resolved: ResolvedSelection | null;
  grid: GridConfig;
  cols: Record<ColumnId, ColState>;
  metrics: Record<ColumnId, ColumnMetrics | null>;
  compares: Record<ColumnId, ColumnCompare | null>;
  onLocate: (s: Selection) => void;
}) {
  const [listCol, setListCol] = React.useState<ColumnId>(selection?.col ?? 'left');
  React.useEffect(() => {
    if (selection?.col) setListCol(selection.col);
  }, [selection?.col]);

  const m = metrics[listCol];
  const cmp = compares[listCol];

  if (!selection || !resolved) {
    return (
      <div className="dock-empty">
        <p>尚未选中文字行。</p>
        <p className="muted">点击栏纸中的任意一行（或下方行表），这里会显示该行的真实基线坐标、最近网格线与偏移量。</p>
        <LineList
          col={listCol}
          shift={cols[listCol].originShift}
          metrics={m}
          grid={grid}
          selectedKey={null}
          onLocate={onLocate}
          onCol={setListCol}
        />
      </div>
    );
  }

  const shift = cols[selection.col].originShift;
  const compareRow = cmp?.rows.find((r) => r.key === resolved.line.key) ?? null;
  const realHit = compareRow?.afterHit ?? hitGrid(resolved.line.baselineY, grid, shift);
  const s = statusOf(realHit);

  return (
    <div className="line-tab">
      <div className="line-detail">
        <div className="detail-head">
          <span className={`col-chip chip-${selection.col}`}>{COL_NAME[selection.col]}</span>
          <span className="kind-chip">{KIND_LABEL[resolved.block.kind] ?? resolved.block.kind}</span>
          <span className="mono block-id">{resolved.block.id}</span>
          <span className="line-no">
            第 {resolved.line.lineIndex + 1} / {resolved.block.lines.length} 行
          </span>
        </div>
        <blockquote className="line-snippet">{resolved.line.text || '（空行）'}</blockquote>
        <div className={`delta-readout status-${s}`}>
          <span className="delta-num">{fmtDelta(realHit.delta)}</span>
          <span className="delta-unit">px</span>
          <span className="delta-verdict">
            {s === 'ok' ? `对齐（容差 ±${grid.tol}px）` : s === 'warn' ? '轻微偏离网格' : '明显脱节'}
          </span>
        </div>
        <Ruler delta={realHit.delta} k={realHit.k} baselineY={resolved.line.baselineY} gridY={realHit.gridY} />
        <div className="detail-meta">
          <span>基线 Y = {resolved.line.baselineY.toFixed(2)}px</span>
          <span>网格 Y = {realHit.gridY.toFixed(2)}px（#{realHit.k}）</span>
          {compareRow?.beforeHit && (
            <span>
              变动前 Δ = {fmtDelta(compareRow.beforeHit.delta)}px → 变动后 {fmtDelta(compareRow.afterHit.delta)}px
            </span>
          )}
        </div>
      </div>
      <LineList
        col={listCol}
        shift={cols[listCol].originShift}
        metrics={m}
        grid={grid}
        selectedKey={resolved.line.key}
        onLocate={onLocate}
        onCol={setListCol}
      />
    </div>
  );
}

function LineList({
  col,
  shift,
  metrics,
  grid,
  selectedKey,
  onLocate,
  onCol,
}: {
  col: ColumnId;
  shift: number;
  metrics: ColumnMetrics | null;
  grid: GridConfig;
  selectedKey: string | null;
  onLocate: (s: Selection) => void;
  onCol: (c: ColumnId) => void;
}) {
  return (
    <div className="line-list-wrap">
      <div className="line-list-head">
        <Segmented
          size="sm"
          value={col}
          onChange={onCol}
          options={[
            { value: 'left', label: '左栏行表' },
            { value: 'right', label: '右栏行表' },
          ]}
        />
        <span className="muted tiny">按实际文本行 · 换行后按段落锚点找回</span>
      </div>
      <div className="line-list">
        {!metrics && <p className="muted tiny">测量中…</p>}
        {metrics?.blocks.map((b) =>
          b.lines.length === 0 ? null : (
            <div key={b.id} className="line-group">
              <div className="line-group-label">
                {KIND_LABEL[b.kind] ?? b.kind} · <span className="mono">{b.id}</span>
              </div>
              {b.lines.map((l) => {
                const h = hitGrid(l.baselineY, grid, shift);
                const st = statusOf(h);
                const active = selectedKey === l.key;
                return (
                  <button
                    key={l.key}
                    type="button"
                    className={`line-row ${active ? 'is-active' : ''}`}
                    onClick={() => onLocate({ col, blockId: b.id, charOffset: l.charStart })}
                  >
                    <span className="line-row-no">{l.lineIndex + 1}</span>
                    <span className="line-row-text">{l.text.slice(0, 42) || '（空）'}</span>
                    <span className={`line-row-delta status-${st}`}>{fmtDelta(h.delta)}</span>
                  </button>
                );
              })}
            </div>
          ),
        )}
      </div>
    </div>
  );
}

function CompareTab({
  compares,
  cols,
  onLocate,
}: {
  compares: Record<ColumnId, ColumnCompare | null>;
  cols: Record<ColumnId, ColState>;
  onLocate: (s: Selection) => void;
}) {
  return (
    <div className="compare-tab">
      {(['left', 'right'] as ColumnId[]).map((col) => {
        const cmp = compares[col];
        if (!cmp) return <p key={col} className="muted tiny">{COL_NAME[col]}测量中…</p>;
        const changed = cmp.rows.filter(
          (r) =>
            r.beforeHit &&
            (Math.abs(r.afterHit.delta - r.beforeHit.delta) > 0.4 ||
              r.beforeHit.aligned !== r.afterHit.aligned),
        );
        return (
          <section key={col} className={`compare-col compare-${col}`}>
            <header className="compare-col-head">
              <span className={`col-chip chip-${col}`}>{COL_NAME[col]}</span>
              <span className="compare-count">
                脱节行：变动前 <b>{cmp.driftBefore}</b> → 变动后 <b className={cmp.driftAfter > cmp.driftBefore ? 'bad-text' : 'ok-text'}>{cmp.driftAfter}</b>
              </span>
              {cols[col].snap && <span className="snap-tag">试排已应用</span>}
            </header>

            {cmp.firstWorsen ? (
              <button
                type="button"
                className="first-drift-callout"
                onClick={() =>
                  onLocate({ col, blockId: cmp.firstWorsen!.blockId, charOffset: cmp.firstWorsen!.charStart })
                }
              >
                <span className="callout-icon">!</span>
                <span>
                  <strong>首次脱节：{cmp.firstWorsen.blockId} 第 {cmp.firstWorsen.lineIndex + 1} 行</strong>
                  <span className="callout-detail">
                    Δ {cmp.firstWorsen.beforeHit ? fmtDelta(cmp.firstWorsen.beforeHit.delta) : '—'} →{' '}
                    {fmtDelta(cmp.firstWorsen.afterHit.delta)}px · 点击定位
                  </span>
                </span>
              </button>
            ) : (
              <div className="first-drift-ok">
                <span className="ok-dot" />
                本次参数变动没有产生新的脱节行
                {cmp.firstImprove && (
                  <span className="improve-note">
                    （另有 {cmp.firstImprove.blockId} 第 {cmp.firstImprove.lineIndex + 1} 行重新对齐）
                  </span>
                )}
              </div>
            )}

            <div className="compare-rows">
              {changed.length === 0 && <p className="muted tiny">没有检测到偏移变化超过 0.4px 的行（拖动参数后这里会列出逐行对比）。</p>}
              {changed.slice(0, 80).map((r) => (
                <button
                  key={r.key}
                  type="button"
                  className="compare-row"
                  onClick={() => onLocate({ col, blockId: r.blockId, charOffset: r.charStart })}
                >
                  <span className="mono compare-row-id">{r.blockId}·L{r.lineIndex + 1}</span>
                  <span className="compare-row-text">{r.text.slice(0, 30)}</span>
                  <span className="compare-row-deltas">
                    <em className={r.beforeHit && !r.beforeHit.aligned ? 'bad-text' : 'ok-text'}>
                      {r.beforeHit ? fmtDelta(r.beforeHit.delta) : '—'}
                    </em>
                    →
                    <b className={r.afterHit.aligned ? 'ok-text' : 'bad-text'}>{fmtDelta(r.afterHit.delta)}</b>
                  </span>
                </button>
              ))}
            </div>
          </section>
        );
      })}
      <p className="compare-method muted tiny">
        匹配按字符区间重叠进行：窄栏重折行后行号可能改变，但同一段落的字符偏移稳定，因此「哪一行先脱节」始终对应到真实文本行。
      </p>
    </div>
  );
}

function AuditTab({
  audits,
  metrics,
  cols,
}: {
  audits: Record<ColumnId, AuditIssue[]>;
  metrics: Record<ColumnId, ColumnMetrics | null>;
  cols: Record<ColumnId, ColState>;
}) {
  return (
    <div className="audit-tab">
      {(['left', 'right'] as ColumnId[]).map((col) => {
        const issues = audits[col];
        const m = metrics[col];
        const plan = cols[col].snap;
        return (
          <section key={col} className={`audit-col audit-${col}`}>
            <header className="compare-col-head">
              <span className={`col-chip chip-${col}`}>{COL_NAME[col]}</span>
              <span className="muted tiny">
                {m ? `${m.blocks.length} 个块 · ${m.lines.length} 条真实行 · 栏宽 ${m.width}px` : '测量中…'}
              </span>
            </header>
            {issues.length === 0 ? (
              <div className="audit-pass">
                <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.4" strokeLinecap="round" strokeLinejoin="round">
                  <path d="m5 12 5 5L20 7" />
                </svg>
                覆盖审计通过：块框互不相交，相邻行墨迹外沿无超过 2px 的重叠；小字与突起符号未盖到其他内容。
              </div>
            ) : (
              <ul className="audit-issues">
                {issues.map((it, i) => (
                  <li key={i} className={`audit-issue sev-${it.severity}`}>
                    {it.message}
                  </li>
                ))}
              </ul>
            )}
            {plan && (
              <div className="audit-snap">
                <strong>试排校验：</strong>
                方案新增留白 {plan.totalAddedPx.toFixed(1)}px（{plan.totalGridUnits} 格），
                试排后目标行实测最大偏差 <b className={plan.verifiedMaxOffset <= 1 ? 'ok-text' : 'warn-text'}>
                  {plan.verifiedMaxOffset.toFixed(2)}px
                </b>
                ；行距覆盖 {plan.rows.filter((r) => r.pitchTo != null).length} 个多行行块。
              </div>
            )}
          </section>
        );
      })}
    </div>
  );
}

export default function InspectorDock(props: {
  tab: DockTab;
  onTab: (t: DockTab) => void;
  selection: Selection | null;
  resolvedMap: Record<ColumnId, ResolvedSelection | null>;
  grid: GridConfig;
  metrics: Record<ColumnId, ColumnMetrics | null>;
  compares: Record<ColumnId, ColumnCompare | null>;
  audits: Record<ColumnId, AuditIssue[]>;
  cols: Record<ColumnId, ColState>;
  onLocate: (s: Selection) => void;
}) {
  const { tab, onTab, selection, resolvedMap, grid, metrics, compares, audits, cols, onLocate } = props;
  const resolved = selection ? resolvedMap[selection.col] : null;
  return (
    <section className="dock">
      <header className="dock-head">
        <Segmented
          value={tab}
          onChange={onTab}
          options={[
            { value: 'line', label: '行检查' },
            { value: 'compare', label: '变动对比' },
            { value: 'audit', label: '覆盖审计' },
          ]}
        />
        <span className="dock-hint">测量基于浏览器真实布局：逐字符 Range 聚类 + 基线探针校准，不使用段落框顶边</span>
      </header>
      <div className="dock-body">
        {tab === 'line' && (
          <LineTab
            selection={selection}
            resolved={resolved}
            grid={grid}
            cols={cols}
            metrics={metrics}
            compares={compares}
            onLocate={onLocate}
          />
        )}
        {tab === 'compare' && <CompareTab compares={compares} cols={cols} onLocate={onLocate} />}
        {tab === 'audit' && <AuditTab audits={audits} metrics={metrics} cols={cols} />}
      </div>
    </section>
  );
}

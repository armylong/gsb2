import React from 'react';
import type { ColumnId, ColState, GridConfig, Sample, TypoSettings, Selection, BlockData } from '../types';
import { SectionCard, SliderRow, Toggle, Segmented, IconLock, IconSnap } from './controls';

const COL_NAME: Record<ColumnId, string> = { left: '左栏 A', right: '右栏 B' };

function SnapReport({ col, state, onClear }: { col: ColumnId; state: ColState; onClear: () => void }) {
  const plan = state.snap;
  if (!plan) return null;
  return (
    <div className="snap-report">
      <div className="snap-report-head">
        <span className="snap-report-title">
          <IconSnap /> 试排方案{plan.scope === 'column' ? ' · 整栏' : ' · 单段'}
        </span>
        <button type="button" className="link-btn" onClick={onClear}>
          还原
        </button>
      </div>
      <div className="snap-stats">
        <div>
          <b>+{plan.totalAddedPx.toFixed(1)}px</b>
          <span>新增留白</span>
        </div>
        <div>
          <b>{plan.totalGridUnits.toFixed(1)} 格</b>
          <span>折合网格</span>
        </div>
        <div>
          <b className={plan.verifiedMaxOffset <= 1 ? 'ok-text' : 'warn-text'}>
            {plan.verifiedMaxOffset.toFixed(2)}px
          </b>
          <span>实测最大偏差</span>
        </div>
      </div>
      <details className="snap-rows">
        <summary>逐块消耗明细（{plan.rows.length} 块）</summary>
        <table className="mini-table">
          <thead>
            <tr>
              <th>区块</th>
              <th>行</th>
              <th>行距</th>
              <th>段前补白</th>
            </tr>
          </thead>
          <tbody>
            {plan.rows.map((r) => (
              <tr key={r.blockId}>
                <td className="mono">{r.blockId}</td>
                <td>{r.lines}</td>
                <td>
                  {r.pitchTo != null ? (
                    <>
                      {r.pitchFrom.toFixed(1)}→<b>{r.pitchTo}</b>
                      {r.leadingAddedPx > 0 && <em className="added">+{r.leadingAddedPx.toFixed(1)}</em>}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
                <td>{r.padAddedPx > 0 ? `+${r.padAddedPx.toFixed(1)}` : '0'}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <p className="snap-note">所有调整均为正常流内的行距倍数与 padding，行不脱离文档流，小字 / 突起符号不会覆盖相邻内容。</p>
      </details>
    </div>
  );
}

function ColumnCard({
  col,
  state,
  sample,
  selection,
  snapBusy,
  onTypoStart,
  onTypoChange,
  onLock,
  onOriginShift,
  onSnapColumn,
  onSnapBlock,
  onClearSnap,
}: {
  col: ColumnId;
  state: ColState;
  sample: Sample;
  selection: Selection | null;
  snapBusy: boolean;
  onTypoStart: (col: ColumnId) => void;
  onTypoChange: (col: ColumnId, patch: Partial<TypoSettings>) => void;
  onLock: () => void;
  onOriginShift: (v: number) => void;
  onSnapColumn: () => void;
  onSnapBlock: (blockId: string) => void;
  onClearSnap: () => void;
}) {
  const locked = state.lock;
  const textBlocks = sample.columns[col].blocks.filter(
    (b: BlockData) =>
      b.kind === 'title' || b.kind === 'note' || b.kind === 'body' || b.kind === 'kicker' || b.kind === 'caption',
  );
  const [chosenBlock, setChosenBlock] = React.useState<string>('');
  const effectiveBlock = chosenBlock || selection?.blockId || textBlocks.find((b) => b.kind === 'body')?.id || '';
  const t = state.typo;

  return (
    <SectionCard
      className={`col-card col-card-${col} ${locked ? 'is-locked' : ''}`}
      title={
        <span className="col-card-title">
          <span className="col-dot" />
          {COL_NAME[col]}排版
        </span>
      }
      actions={
        <button
          type="button"
          className={`btn btn-icon btn-tiny ${locked ? 'is-locked' : ''}`}
          onClick={onLock}
          aria-pressed={locked}
          title={locked ? '解锁本栏' : '锁住本栏，继续改另一栏'}
        >
          <IconLock locked={locked} />
        </button>
      }
    >
      {locked && <div className="lock-banner">本栏已锁定 —— 解锁后可继续调整；另一栏不受影响。</div>}

      <SliderRow
        label="正文字号"
        value={t.bodySize}
        min={12}
        max={22}
        step={1}
        unit="px"
        disabled={locked}
        onGestureStart={() => onTypoStart(col)}
        onChange={(v) => onTypoChange(col, { bodySize: v })}
      />
      <SliderRow
        label="正文行高倍率"
        value={t.lineHeight}
        min={1.2}
        max={2.2}
        step={0.05}
        format={(v) => v.toFixed(2)}
        disabled={locked}
        onGestureStart={() => onTypoStart(col)}
        onChange={(v) => onTypoChange(col, { lineHeight: v })}
        hint={`实际行距 ≈ ${(t.bodySize * t.lineHeight).toFixed(2)}px`}
      />
      <SliderRow
        label="段间空白"
        value={t.paraGap}
        min={0}
        max={40}
        step={1}
        unit="px"
        disabled={locked}
        onGestureStart={() => onTypoStart(col)}
        onChange={(v) => onTypoChange(col, { paraGap: v })}
      />
      <SliderRow
        label="本栏网格起点微调"
        value={state.originShift}
        min={-24}
        max={24}
        step={1}
        format={(v) => `${v > 0 ? '+' : ''}${v}px`}
        disabled={locked}
        onChange={onOriginShift}
        hint="只平移本栏网格，用于两栏起点不同的样稿"
      />

      <details className="advanced">
        <summary>标题 / 小字字号</summary>
        <SliderRow
          label="标题字号"
          value={t.titleSize}
          min={16}
          max={34}
          step={1}
          unit="px"
          disabled={locked}
          onGestureStart={() => onTypoStart(col)}
          onChange={(v) => onTypoChange(col, { titleSize: v })}
        />
        <SliderRow
          label="说明小字字号"
          value={t.noteSize}
          min={10}
          max={16}
          step={1}
          unit="px"
          disabled={locked}
          onGestureStart={() => onTypoStart(col)}
          onChange={(v) => onTypoChange(col, { noteSize: v })}
        />
      </details>

      <div className="snap-actions">
        <button type="button" className="btn btn-primary btn-small" disabled={locked || snapBusy} onClick={onSnapColumn}>
          <IconSnap />
          {snapBusy ? '试排计算中…' : '整栏对网格试排'}
        </button>
        <div className="snap-block-row">
          <select
            className="block-select"
            value={effectiveBlock}
            disabled={locked}
            onChange={(e) => setChosenBlock(e.target.value)}
            aria-label="选择要试排的段落"
          >
            {textBlocks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.kind === 'title'
                  ? '标题'
                  : b.kind === 'note'
                    ? '说明小字'
                    : b.kind === 'kicker'
                      ? '眉题'
                      : b.kind === 'caption'
                        ? '图注'
                        : '正文'}{' '}
                · {b.id}
              </option>
            ))}
          </select>
          <button
            type="button"
            className="btn btn-small"
            disabled={locked || snapBusy || !effectiveBlock}
            onClick={() => onSnapBlock(effectiveBlock)}
          >
            单段试排
          </button>
        </div>
      </div>

      <SnapReport col={col} state={state} onClear={onClearSnap} />
    </SectionCard>
  );
}

export default function SidePanel(props: SidePanelProps) {
  const { grid, onGrid, cols, sample, selection, snapBusy, ...handlers } = props;
  return (
    <div className="side-stack">
      <SectionCard title="网格系统" icon={<GridIcon />}>
        <SliderRow
          label="网格间距"
          value={grid.pitch}
          min={4}
          max={32}
          step={1}
          unit="px"
          onChange={(v) => onGrid({ pitch: v })}
          hint="常用 8px；正文行距最好是它的整数倍"
        />
        <SliderRow
          label="网格起点（纸顶偏移）"
          value={grid.origin}
          min={0}
          max={120}
          step={1}
          unit="px"
          onChange={(v) => onGrid({ origin: v })}
        />
        <SliderRow
          label="对齐容差"
          value={grid.tol}
          min={0.25}
          max={2}
          step={0.25}
          format={(v) => `${v.toFixed(2)}px`}
          onChange={(v) => onGrid({ tol: v })}
        />
        <div className="toggle-grid">
          <Toggle checked={grid.show} onChange={(v) => onGrid({ show: v })} label="显示网格线" />
          <Toggle checked={grid.above} onChange={(v) => onGrid({ above: v })} label="网格覆盖页面" hint="开启：网格线画在真实文字之上；关闭：衬在文字下方" />
          <Toggle checked={grid.showBefore} onChange={(v) => onGrid({ showBefore: v })} label="叠加变动前位置" />
          <Toggle checked={grid.showSnapBands} onChange={(v) => onGrid({ showSnapBands: v })} label="显示试排留白" />
        </div>
        <div className="marker-mode-row">
          <span className="control-label">行标记</span>
          <Segmented
            size="sm"
            value={grid.markerMode}
            onChange={(v) => onGrid({ markerMode: v })}
            options={[
              { value: 'drift', label: '仅脱节行' },
              { value: 'all', label: '全部行' },
              { value: 'off', label: '关闭' },
            ]}
          />
        </div>
        <p className="grid-legend">
          <i className="legend-dot ok" />对齐（≤{grid.tol}px）
          <i className="legend-dot warn" />轻微
          <i className="legend-dot bad" />脱节；徽章数值为基线相对最近网格线的偏移 Δ。
        </p>
      </SectionCard>

      <ColumnCard
        col="left"
        state={cols.left}
        sample={sample}
        selection={selection}
        snapBusy={snapBusy === 'left'}
        onTypoStart={handlers.onTypoStart}
        onTypoChange={handlers.onTypoChange}
        onLock={() => handlers.onLock('left')}
        onOriginShift={(v) => handlers.onOriginShift('left', v)}
        onSnapColumn={() => handlers.onSnapColumn('left')}
        onSnapBlock={(id) => handlers.onSnapBlock('left', id)}
        onClearSnap={() => handlers.onClearSnap('left')}
      />
      <ColumnCard
        col="right"
        state={cols.right}
        sample={sample}
        selection={selection}
        snapBusy={snapBusy === 'right'}
        onTypoStart={handlers.onTypoStart}
        onTypoChange={handlers.onTypoChange}
        onLock={() => handlers.onLock('right')}
        onOriginShift={(v) => handlers.onOriginShift('right', v)}
        onSnapColumn={() => handlers.onSnapColumn('right')}
        onSnapBlock={(id) => handlers.onSnapBlock('right', id)}
        onClearSnap={() => handlers.onClearSnap('right')}
      />

      <SectionCard title="工作流提示">
        <ol className="tips-list">
          <li>点击栏纸里的任意文字行，底部检查器显示它相对网格的真实基线偏移。</li>
          <li>拖动字号 / 行高 / 段距时，系统以本次拖动前的参数为「变动前」，对比首次脱节行。</li>
          <li>窄栏重折行后会重新逐行测量；选择按段落字符偏移锚定，原段落始终能找回。</li>
          <li>「单段 / 整栏试排」只增加流内留白；斜纹带就是消耗掉的空白。</li>
          <li>顶部可下载完整基线偏移检查表 CSV，并切换五个可试样稿。</li>
        </ol>
      </SectionCard>
    </div>
  );
}

function GridIcon() {
  return (
    <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden>
      <path d="M3 6h18M3 12h18M3 18h18" />
      <path d="M8 3v18M16 3v18" opacity="0.5" />
    </svg>
  );
}

export interface SidePanelProps {
  grid: GridConfig;
  onGrid: (patch: Partial<GridConfig>) => void;
  cols: Record<ColumnId, ColState>;
  sample: Sample;
  selection: Selection | null;
  snapBusy: ColumnId | null;
  onTypoStart: (col: ColumnId) => void;
  onTypoChange: (col: ColumnId, patch: Partial<TypoSettings>) => void;
  onLock: (col: ColumnId) => void;
  onOriginShift: (col: ColumnId, v: number) => void;
  onSnapColumn: (col: ColumnId) => void;
  onSnapBlock: (col: ColumnId, blockId: string) => void;
  onClearSnap: (col: ColumnId) => void;
}

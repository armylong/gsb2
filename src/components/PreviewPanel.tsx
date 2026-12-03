import { useState } from 'react';
import { colLetter, describeRect } from './TableGrid';
import type { ClipboardPayload, PastePlan, TableId } from '../model/types';

interface PreviewPanelProps {
  plan: PastePlan;
  table: TableId;
  clipboard: ClipboardPayload | null;
  onMode: (mode: 'move' | 'split') => void;
  onCandidate: (index: number) => void;
  onSimplify: (simplify: boolean) => void;
  onCommit: () => void;
  onCancel: () => void;
}

export function PreviewPanel(props: PreviewPanelProps) {
  const { plan, table, clipboard, onMode, onCandidate, onSimplify, onCommit, onCancel } = props;
  const [showResult, setShowResult] = useState(false);

  return (
    <section className="panel preview" aria-label="粘贴预览">
      <header className="panel-head">
        <h2>粘贴预览</h2>
        <span className="chip">{table === 'dest' ? '目的地表' : '来源表'}</span>
      </header>

      <ul className="legend" aria-label="表格上的颜色含义">
        <li><b className="sw cover" />落点</li>
        <li><b className="sw requested" />请求起点</li>
        <li><b className="sw conflict" />被切合并块</li>
        <li><b className="sw fragment" />拆出的碎片</li>
        <li><b className="sw growth" />新增行列</li>
      </ul>

      <div className="preview-summary">
        <div>
          <label>请求起点</label>
          <strong>
            {describeRect(plan.requestedRegion)}
            <small>
              {colLabel(plan.requested)} {plan.requested.r + 1} 行 {plan.requested.c + 1} 列
            </small>
          </strong>
        </div>
        <div>
          <label>实际落点</label>
          <strong>
            {describeRect(plan.region)}
            <small>
              {plan.moved.dr !== 0 || plan.moved.dc !== 0
                ? `移动 ${plan.moved.dr} 行 / ${plan.moved.dc} 列`
                : '未移动'}
            </small>
          </strong>
        </div>
        <div>
          <label>覆盖范围</label>
          <strong>
            {plan.overwrittenCount} 个原格
            <small>
              {plan.block.rows}×{plan.block.cols} 块 · {plan.simplify ? '格式简化' : '保留合并'}
            </small>
          </strong>
        </div>
        <div>
          <label>表尺寸变化</label>
          <strong>
            {plan.growth.rows === 0 && plan.growth.cols === 0 ? (
              '不变'
            ) : (
              <>
                +{plan.growth.rows} 行 / +{plan.growth.cols} 列
              </>
            )}
            <small>
              {plan.rowsBefore}×{plan.colsBefore} → {plan.rowsBefore + plan.growth.rows}×{plan.colsBefore + plan.growth.cols}
            </small>
          </strong>
        </div>
      </div>

      {plan.conflicts.length > 0 && (
        <div className="conflict-box">
          <h3>冲突：请求起点会切开合并块</h3>
          <ul>
            {plan.conflicts.map((conflict) => (
              <li key={conflict.cell.id}>
                <strong>{describeRect(conflict.intersection)}</strong> 只盖到
                {' '}
                {conflict.cell.r === conflict.intersection.r && conflict.cell.c === conflict.intersection.c ? '合并块' : '合并块的一部分'}
                ：『{conflict.cell.text || '（无文字）'}』{conflict.cell.rows}×{conflict.cell.cols}
                {conflict.cell.value !== null ? `，值 ${conflict.cell.value}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      <fieldset className="mode-switch">
        <legend>冲突处理</legend>
        <label className={plan.mode === 'move' ? 'checked' : ''}>
          <input
            type="radio"
            name="mode"
            checked={plan.mode === 'move'}
            onChange={() => onMode('move')}
            disabled={plan.candidates.length === 0 && plan.conflicts.length > 0}
          />
          移动粘贴起点（避开合并块）
        </label>
        <label className={plan.mode === 'split' ? 'checked' : ''}>
          <input type="radio" name="mode" checked={plan.mode === 'split'} onChange={() => onMode('split')} />
          明确拆开目标那一块
        </label>
      </fieldset>

      {plan.mode === 'move' && plan.candidates.length > 0 && (
        <div className="candidates">
          <h3>可用起点（按距原起点由近到远）</h3>
          <div className="candidate-grid">
            {plan.candidates.map((candidate, index) => {
              const chosen = plan.anchor.r === candidate.anchor.r && plan.anchor.c === candidate.anchor.c;
              return (
                <button
                  key={`${candidate.anchor.r}-${candidate.anchor.c}`}
                  className={chosen ? 'chosen' : ''}
                  onClick={() => onCandidate(index)}
                  aria-pressed={chosen}
                >
                  <span>
                    {colLetter(candidate.anchor.c)}
                    {candidate.anchor.r + 1} 起
                  </span>
                  <small>{candidate.note}</small>
                </button>
              );
            })}
          </div>
        </div>
      )}

      {plan.mode === 'split' && plan.fragments.length > 0 && (
        <div className="fragment-box">
          <h3>拆开后保留的碎片</h3>
          <ul>
            {plan.fragments.map((fragment) => (
              <li key={fragment.id}>
                {describeRect(fragment)}
                {fragment.text !== '' ? ` · 『${fragment.text}』` : ' · 文字为空'}
                {fragment.value !== null ? ` · 值 ${fragment.value}` : ''}
              </li>
            ))}
          </ul>
        </div>
      )}

      <label className="check">
        <input
          type="checkbox"
          checked={plan.simplify}
          onChange={(event) => onSimplify(event.target.checked)}
        />
        格式简化：把所有合并块摊平，文字和值原样保留
      </label>

      <div className="content-box">
        <h3>将要写入的内容</h3>
        {clipboard?.kind === 'text' && clipboard.rawText && (
          <pre className="raw-text">{clipboard.rawText}</pre>
        )}
        <div className="block-grid" style={{ gridTemplateColumns: `repeat(${plan.block.cols}, minmax(0, 1fr))` }}>
          {plan.blockSummary.map((cell) => (
            <div
              key={`${cell.r}-${cell.c}`}
              className="block-cell"
              style={{ gridRow: `span ${cell.rows}`, gridColumn: `span ${cell.cols}` }}
            >
              {cell.text !== '' ? cell.text : cell.value !== null ? String(cell.value) : <em>空</em>}
              {cell.value !== null && <span className="mini-value">#{cell.value}</span>}
              {(cell.rows > 1 || cell.cols > 1) && (
                <span className="mini-merge">
                  {plan.simplify ? '→ 1×1' : `${cell.rows}×${cell.cols}`}
                </span>
              )}
            </div>
          ))}
        </div>
      </div>

      <ul className="plan-notes">
        {plan.notes.map((note) => (
          <li key={note}>{note}</li>
        ))}
      </ul>

      {!plan.ok && <div className="plan-error">{plan.error}</div>}

      <div className="result-toggle">
        <button className="ghost-btn" onClick={() => setShowResult((v) => !v)}>
          {showResult ? '收起落表结果' : '展开落表结果（逐格核对）'}
        </button>
        {showResult && plan.resultingGrid && (
          <div className="result-grid" style={{ gridTemplateColumns: `repeat(${plan.resultingGrid.cols}, minmax(0, 1fr))` }}>
            {plan.resultingGrid.cells.map((cell) => (
              <div
                key={cell.id}
                className={`result-cell ${cell.r >= plan.rowsBefore || cell.c >= plan.colsBefore ? 'fresh' : ''}`}
                style={{ gridRow: `${cell.r + 1} / span ${cell.rows}`, gridColumn: `${cell.c + 1} / span ${cell.cols}` }}
              >
                {cell.text !== '' ? cell.text : cell.value !== null ? String(cell.value) : ''}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="preview-actions">
        <button onClick={onCommit} disabled={!plan.ok} className="primary">
          按预览结果粘贴
        </button>
        <button onClick={onCancel}>取消预览</button>
      </div>
      <p className="foot-note">取消不会改动原表和选区；粘贴后可撤销。</p>
    </section>
  );
}

function colLabel(coord: { r: number; c: number }): string {
  return colLetter(coord.c);
}

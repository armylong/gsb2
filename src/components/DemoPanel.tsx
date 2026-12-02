import { useMemo } from 'react';
import type { AppState } from '../store';
import { analyze, formatQty } from '../model';
import type { SortKey } from '../types';
import { MID_PASTE } from '../demo';

export type DemoAction =
  | { kind: 'goto-paste'; lineNo: number; text: string; autoApply: boolean }
  | { kind: 'batch-corrections' }
  | { kind: 'swap-batches' }
  | { kind: 'undo' }
  | { kind: 'reset' };

interface DemoPanelProps {
  state: AppState;
  onAction: (action: DemoAction) => void;
  onSort: (sort: SortKey) => void;
}

export function DemoPanel({ state, onAction, onSort }: DemoPanelProps) {
  const analysis = useMemo(() => analyze(state.sheet, state.template), [state.sheet, state.template]);
  return (
    <section className="demo-panel" aria-label="内置演示">
      <header>
        <h2>内置演练</h2>
        <p>长清单共 {state.sheet.rows.length} 行 / {state.sheet.pageSize} 行一页。以下操作都可撤销。</p>
      </header>
      <ol className="demo-steps">
        <li>
          <div>
            <b>1. 中间粘贴</b>
            <span>
              跳到第 25 行（第 {Math.ceil(25 / state.sheet.pageSize)} 页），填 5 行示例，其中 1 行数量非法。
            </span>
          </div>
          <div className="demo-buttons">
            <button
              type="button"
              className="secondary tiny"
              onClick={() =>
                onAction({ kind: 'goto-paste', lineNo: 25, text: MID_PASTE, autoApply: false })
              }
            >
              只看预览
            </button>
            <button
              type="button"
              className="primary tiny"
              onClick={() =>
                onAction({ kind: 'goto-paste', lineNo: 25, text: MID_PASTE, autoApply: true })
              }
            >
              应用有效行
            </button>
          </div>
        </li>
        <li>
          <div>
            <b>2. 错误撤销</b>
            <span>把数量列按降序排，再撤销一次，确认排序、页码、选中一起复原。</span>
          </div>
          <div className="demo-buttons">
            <button type="button" className="secondary tiny" onClick={() => onSort('qtyDesc')}>
              改为数量降序
            </button>
            <button type="button" className="secondary tiny" onClick={() => onAction({ kind: 'undo' })}>
              撤销一次
            </button>
          </div>
        </li>
        <li>
          <div>
            <b>3. 跨批次更正</b>
            <span>
              一次给 2603-B（差额 −1,500）与 2603-E（差额 +2,000，纸张改铜版纸）登记更正。
            </span>
          </div>
          <div className="demo-buttons">
            <button
              type="button"
              className="primary tiny"
              onClick={() => onAction({ kind: 'batch-corrections' })}
            >
              登记两条更正
            </button>
          </div>
        </li>
        <li>
          <div>
            <b>4. 批次错行</b>
            <span>把第 3 行与第 30 行的批次互换，分组条会标出“批次错行”，行号左侧出现红色标记。</span>
          </div>
          <div className="demo-buttons">
            <button
              type="button"
              className="secondary tiny"
              onClick={() => onAction({ kind: 'swap-batches' })}
            >
              模拟一次错行
            </button>
          </div>
        </li>
        <li>
          <div>
            <b>5. 导出核对</b>
            <span>
              当前总计 {formatQty(analysis.grandNet)}（原 {formatQty(analysis.grandBase)}，差额{' '}
              {formatQty(analysis.grandDelta)}）。导出后右侧会显示重算结果。
            </span>
          </div>
          <div className="demo-buttons">
            <button type="button" className="ghost tiny" onClick={() => onAction({ kind: 'reset' })}>
              清空演练
            </button>
          </div>
        </li>
      </ol>
    </section>
  );
}

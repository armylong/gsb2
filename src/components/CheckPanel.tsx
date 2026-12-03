import { useMemo } from 'react';
import { useApp } from '../state/AppState';
import { runCheck, type Issue } from '../model/checker';
import { formatCallNumber } from '../model/callNumber';
import { CallNumberView } from './CallNumberView';

export function CheckPanel() {
  const { state, dispatch } = useApp();
  const sample = state.sample;
  const issues = useMemo<Issue[]>(() => runCheck(sample), [sample]);

  const cross = issues.filter((i): i is Extract<Issue, { type: 'cross-layer' }> => i.type === 'cross-layer');
  const inLayer = issues.filter((i): i is Extract<Issue, { type: 'in-layer' }> => i.type === 'in-layer');

  return (
    <div className="panel check-panel">
      <h2>走查结果（按当前分界规则实时计算）</h2>

      <div className="check-summary">
        <span className="stat stat-bad">跨层错位 {cross.length} 项</span>
        <span className="stat stat-warn">层内倒置 {inLayer.length} 对</span>
        <button
          type="button"
          className="primary-button"
          disabled={issues.length === 0}
          onClick={() => dispatch({ type: 'FIX_ALL' })}
        >
          全部修正（一批，可撤回）
        </button>
        <button
          type="button"
          className="ghost-button"
          disabled={state.undoStack.length === 0}
          onClick={() => dispatch({ type: 'UNDO' })}
        >
          撤回上一批（{state.undoStack.length} 批可撤）
        </button>
      </div>

      {issues.length === 0 && (
        <p className="ok-text">当前没有发现错位。撤回一次搬动后这里会重新计算。</p>
      )}

      {cross.length > 0 && (
        <section>
          <h3>跨层错位</h3>
          <ul className="issue-list">
            {cross.map((issue) => (
              <li key={issue.book.id} className="issue issue-cross">
                <div>
                  <CallNumberView call={issue.book.call} />
                  <strong>《{issue.book.title}》</strong>
                  <p>
                    实际在 {issue.actualLayerName}，按规则应在 {issue.expectedLayerName}。
                  </p>
                </div>
                <div className="issue-actions">
                  <button
                    type="button"
                    className="small-button"
                    onClick={() => dispatch({ type: 'SELECT_BOOK', id: issue.book.id })}
                  >
                    选中这本
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() => dispatch({ type: 'FIX_CROSS', bookId: issue.book.id })}
                  >
                    归位（单独一批）
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      {inLayer.length > 0 && (
        <section>
          <h3>层内倒置（同层物理顺序与编号顺序不符）</h3>
          <ul className="issue-list">
            {inLayer.map((issue, idx) => (
              <li key={`${issue.left.id}-${issue.right.id}-${idx}`} className="issue issue-inlayer">
                <div>
                  <p>
                    {issue.layerName}：靠左的{' '}
                    <CallNumberView call={issue.left.call} /> 《{issue.left.title}》 编号反而大于靠右的{' '}
                    <CallNumberView call={issue.right.call} /> 《{issue.right.title}》
                  </p>
                  <p className="hint-text">应交换为：{formatCallNumber(issue.right.call)} → {formatCallNumber(issue.left.call)}</p>
                </div>
                <div className="issue-actions">
                  <button
                    type="button"
                    className="small-button"
                    onClick={() => dispatch({ type: 'SELECT_BOOK', id: issue.left.id })}
                  >
                    记住左本
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    onClick={() =>
                      dispatch({
                        type: 'FIX_INLAYER',
                        layerId: issue.layerId,
                        aId: issue.left.id,
                        bId: issue.right.id,
                      })
                    }
                  >
                    交换（单独一批）
                  </button>
                </div>
              </li>
            ))}
          </ul>
        </section>
      )}

      <section className="undo-box">
        <h3>撤回批次记录</h3>
        {state.undoStack.length === 0 ? (
          <p className="hint-text">还没有搬动。每次“归位 / 交换 / 应用分界 / 全部修正”都会形成一批，可逐批撤回后重新走查。</p>
        ) : (
          <ol className="undo-list">
            {[...state.undoStack].reverse().map((entry) => (
              <li key={entry.id}>{entry.label}</li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}

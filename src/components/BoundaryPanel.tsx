import { useMemo } from 'react';
import { useApp } from '../state/AppState';
import { evaluateDraft } from '../model/boundary';
import { formatCallNumber } from '../model/callNumber';
import { CallNumberView } from './CallNumberView';

export function BoundaryPanel() {
  const { state, dispatch } = useApp();
  const sample = state.sample;
  const layerIds = sample.layers.map((l) => l.id);

  const evaluation = useMemo(() => {
    if (!state.draftSplitId) return null;
    return evaluateDraft(
      sample.splits,
      state.draftSplitId,
      state.draftRaw,
      sample.books,
      layerIds,
      sample.placement,
    );
  }, [state.draftSplitId, state.draftRaw, sample, layerIds]);

  const activeSplit = sample.splits.find((s) => s.id === state.draftSplitId) ?? null;
  const upperName = (id: string) => sample.layers.find((l) => l.id === id)?.name ?? id;
  const lowerName = (id: string) => sample.layers.find((l) => l.id === id)?.name ?? id;

  return (
    <div className="panel boundary-panel">
      <h2>两层分界调整</h2>
      <p className="hint-text">
        分界编号含义：编号 ≤ 分界值归上层，&gt; 分界值归下层。修改先进入“未确认预览”，已摆好的顺序在点“应用”前不会变。
      </p>

      <ul className="split-list">
        {sample.splits.map((split) => {
          const isOpen = state.draftSplitId === split.id;
          return (
            <li key={split.id} className="split-item">
              <div className="split-head">
                <span>
                  {upperName(split.upperLayerId)} ⇅ {lowerName(split.lowerLayerId)}
                </span>
                <span className="split-current">
                  当前分界 <CallNumberView call={split.at} />
                </span>
                {!isOpen && (
                  <button
                    type="button"
                    className="small-button"
                    onClick={() =>
                      dispatch({
                        type: 'OPEN_DRAFT',
                        splitId: split.id,
                        raw: formatCallNumber(split.at),
                      })
                    }
                  >
                    移动这条分界
                  </button>
                )}
              </div>

              {isOpen && evaluation && (
                <div className="draft-box">
                  <label htmlFor="draft-input">新分界编号</label>
                  <input
                    id="draft-input"
                    type="text"
                    value={state.draftRaw}
                    onChange={(e) => dispatch({ type: 'EDIT_DRAFT', raw: e.target.value })}
                    placeholder="例如 F 50"
                  />

                  {evaluation.conflicts.length > 0 && (
                    <ul className="conflict-list" role="alert">
                      {evaluation.conflicts.map((c, i) => (
                        <li key={i} className={`conflict conflict-${c.kind}`}>
                          <strong>{conflictTitle(c.kind)}</strong>
                          <span>{c.message}</span>
                        </li>
                      ))}
                    </ul>
                  )}

                  {evaluation.draftAt && evaluation.conflicts.length === 0 && (
                    <div className="preview-box">
                      <h4>预览（未应用，不影响当前摆放）</h4>
                      <p>
                        跟着换到下层（{lowerName(split.lowerLayerId)}）：
                        {evaluation.moveDown.length === 0 ? ' 无' : ''}
                      </p>
                      <ul className="mover-list">
                        {evaluation.moveDown.map((b) => (
                          <li key={b.id}>
                            <CallNumberView call={b.call} /> 《{b.title}》
                          </li>
                        ))}
                      </ul>
                      <p>
                        跟着换到上层（{upperName(split.upperLayerId)}）：
                        {evaluation.moveUp.length === 0 ? ' 无' : ''}
                      </p>
                      <ul className="mover-list">
                        {evaluation.moveUp.map((b) => (
                          <li key={b.id}>
                            <CallNumberView call={b.call} /> 《{b.title}》
                          </li>
                        ))}
                      </ul>
                      {(evaluation.moveDown.length > 0 || evaluation.moveUp.length > 0) && (
                        <p className="hint-text">
                          这些书会插入目标层的基准夹口；其他书的相对顺序保持不变。
                        </p>
                      )}
                    </div>
                  )}

                  <div className="draft-actions">
                    <button
                      type="button"
                      className="primary-button"
                      disabled={
                        !evaluation.draftAt || evaluation.conflicts.length > 0
                      }
                      onClick={() =>
                        dispatch({
                          type: 'APPLY_DRAFT',
                          evaluation,
                          label: `${upperName(split.upperLayerId)}/${lowerName(
                            split.lowerLayerId,
                          )} 分界改为 ${formatCallNumber(evaluation.draftAt!)}`,
                        })
                      }
                    >
                      应用（记入可撤回批次）
                    </button>
                    <button
                      type="button"
                      className="ghost-button"
                      onClick={() => dispatch({ type: 'CLOSE_DRAFT' })}
                    >
                      取消（丢弃未确认修改）
                    </button>
                  </div>
                </div>
              )}
            </li>
          );
        })}
      </ul>

      {activeSplit && (
        <p className="hint-text">
          正在调整：{upperName(activeSplit.upperLayerId)} 与{' '}
          {lowerName(activeSplit.lowerLayerId)} 之间。可把分界改成与另一条重复或反序，以查看冲突提示。
        </p>
      )}
    </div>
  );
}

function conflictTitle(kind: string): string {
  switch (kind) {
    case 'parse-error':
      return '编号无法识别';
    case 'duplicate-boundary':
      return '重复分界';
    case 'order-reversed':
      return '两头放反';
    case 'empty-layer':
      return '出现空层';
    default:
      return '冲突';
  }
}

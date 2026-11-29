import { useMemo, useState } from 'react';
import { useStore } from '../store';
import { validateRouteSequence } from '../lib/validate';
import { Badge } from './Badge';
import { Modal } from './Modal';

interface OrderEditorProps {
  routeId: string;
  onClose: () => void;
}

export function OrderEditor({ routeId, onClose }: OrderEditorProps) {
  const { state, dispatch } = useStore();
  const route = state.routes.find((r) => r.id === routeId);
  const [draft, setDraft] = useState(route?.stopCodes.join('\n') ?? '');

  const draftCodes = useMemo(
    () => draft.split('\n').map((s) => s.trim()).filter(Boolean),
    [draft],
  );
  const issues = useMemo(() => {
    if (!route) return [];
    return validateRouteSequence({ ...route, stopCodes: draftCodes }, state.stops);
  }, [route, draftCodes, state.stops]);

  if (!route) {
    return (
      <Modal title="调整线路顺序" onClose={onClose}>
        <p className="muted">线路不存在。</p>
      </Modal>
    );
  }

  const move = (index: number, delta: number) => {
    const next = [...draftCodes];
    const target = index + delta;
    if (target < 0 || target >= next.length) return;
    [next[index], next[target]] = [next[target], next[index]];
    setDraft(next.join('\n'));
  };

  const knownCodes = state.stops.map((s) => s.code);

  return (
    <Modal title={`调整线路顺序 · ${route.name}`} onClose={onClose} wide>
      <p className="muted">
        每行一个停靠点编号，顺序即游览顺序。可直接编辑，也可用箭头调整；编号不存在或重复时下方会实时报警。
      </p>

      <div className="order-layout">
        <div>
          <ol className="order-list">
            {draftCodes.map((code, i) => {
              const stop = state.stops.find((s) => s.code === code);
              const issue = issues.find((x) => x.index === i);
              return (
                <li
                  key={`${code}-${i}`}
                  className={`order-item${issue ? ' order-item--issue' : ''}`}
                >
                  <span className="order-item__index">{i + 1}</span>
                  <span className="order-item__code">{code}</span>
                  <span className="order-item__title">
                    {stop ? stop.title : <Badge tone="danger">不存在</Badge>}
                  </span>
                  <span className="order-item__btns">
                    <button className="btn btn--small" disabled={i === 0} onClick={() => move(i, -1)}>
                      ↑
                    </button>
                    <button
                      className="btn btn--small"
                      disabled={i === draftCodes.length - 1}
                      onClick={() => move(i, 1)}
                    >
                      ↓
                    </button>
                    <button
                      className="btn btn--small btn--danger"
                      onClick={() => setDraft(draftCodes.filter((_, j) => j !== i).join('\n'))}
                    >
                      移除
                    </button>
                  </span>
                </li>
              );
            })}
          </ol>
          <textarea
            className="editor-textarea order-textarea"
            rows={6}
            value={draft}
            onChange={(e) => setDraft(e.target.value)}
            spellCheck={false}
          />
        </div>

        <div className="order-side">
          <h4>已知停靠点编号</h4>
          <div className="chip-box">
            {knownCodes.map((c) => (
              <button
                key={c}
                className="chip"
                onClick={() => setDraft(draft ? `${draft}\n${c}` : c)}
                title="点击追加到末尾"
              >
                {c}
              </button>
            ))}
          </div>
        </div>
      </div>

      {issues.length > 0 && (
        <div className="issue-box">
          <h4>顺序检查（{issues.length} 项）</h4>
          <ul>
            {issues.map((iss, i) => (
              <li key={i} className="issue-line">
                <Badge tone={iss.type === 'dangling' ? 'danger' : 'missing'}>
                  {iss.type === 'dangling' ? '断链' : '重复'}
                </Badge>
                {iss.message}
              </li>
            ))}
          </ul>
        </div>
      )}

      <div className="form-actions">
        <button
          className="btn btn--primary"
          disabled={issues.some((x) => x.type === 'dangling')}
          onClick={() => {
            dispatch({ type: 'setRouteOrder', routeId, stopCodes: draftCodes });
            onClose();
          }}
        >
          保存顺序
        </button>
        <button className="btn btn--ghost" onClick={() => setDraft(route.stopCodes.join('\n'))}>
          还原
        </button>
        {issues.some((x) => x.type === 'dangling') && (
          <span className="muted">存在断链编号时无法保存，请先移除或修正</span>
        )}
      </div>
    </Modal>
  );
}

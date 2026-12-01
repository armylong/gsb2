import { useState } from 'react';
import type { BoardDef, RepairResult, ValveStates } from '../types';

interface Props {
  board: BoardDef;
  states: ValveStates;
  locked: Set<string>;
  result: RepairResult | null;
  onToggleLock: (id: string) => void;
  onSolve: (target: string, isolated: string[]) => void;
  onApply: (changes: { valveId: string; to: 'open' | 'closed' }[]) => void;
  onHoverNode: (id: string | null) => void;
}

export function RepairPanel({
  board,
  states,
  locked,
  result,
  onToggleLock,
  onSolve,
  onApply,
  onHoverNode,
}: Props) {
  const outlets = board.nodes.filter((n) => n.kind === 'outlet');
  const valves = board.nodes.filter((n) => n.kind === 'valve');
  const [target, setTarget] = useState(outlets[0]?.id ?? '');
  const [isolated, setIsolated] = useState<string[]>([]);

  const toggleIsolated = (id: string) =>
    setIsolated((arr) => (arr.includes(id) ? arr.filter((x) => x !== id) : [...arr, id]));

  return (
    <section className="panel">
      <h2>检修工况求解</h2>
      <p className="hint">
        先在图上点阀角的圆点（或下方列表）锁住不能动的阀，再指定目标出口和必须继续隔离的出口，求解器枚举其余阀的组合。
      </p>

      <div className="lock-list">
        {valves.map((v) => (
          <button
            key={v.id}
            className={`lock-item ${locked.has(v.id) ? 'is-locked' : ''}`}
            onClick={() => onToggleLock(v.id)}
            title={locked.has(v.id) ? '点击解锁' : '点击锁定'}
          >
            <span>{v.label}</span>
            <em>{states[v.id] === 'closed' ? '当前关' : '当前开'}</em>
            <strong>{locked.has(v.id) ? '🔒 已锁' : '可动'}</strong>
          </button>
        ))}
      </div>

      <div className="repair-form">
        <label>
          目标出口（要通水）
          <select value={target} onChange={(e) => setTarget(e.target.value)}>
            {outlets.map((o) => (
              <option key={o.id} value={o.id}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <fieldset>
          <legend>继续隔离的出口（不许来水，可多选）</legend>
          <div className="checkbox-row">
            {outlets
              .filter((o) => o.id !== target)
              .map((o) => (
                <label key={o.id} className="check-pill">
                  <input
                    type="checkbox"
                    checked={isolated.includes(o.id)}
                    onChange={() => toggleIsolated(o.id)}
                  />
                  {o.label}
                </label>
              ))}
          </div>
        </fieldset>
        <button className="primary-btn" onClick={() => onSolve(target, isolated)}>
          枚举可试改动
        </button>
      </div>

      {result && (
        <div className="result-box">
          {result.ok ? (
            <>
              <h3 className="ok-line">找到 {result.suggestions.length} 组可试方案（按改动数排序）</h3>
              <ol className="suggestion-list">
                {result.suggestions.map((s, i) => (
                  <li key={i}>
                    <div className="suggestion-head">
                      <span>
                        改动 {s.changes.length} 个阀：
                        {s.changes.map((c) => (
                          <button
                            key={c.valveId}
                            className="mini-valve"
                            onMouseEnter={() => onHoverNode(c.valveId)}
                            onMouseLeave={() => onHoverNode(null)}
                          >
                            {c.label} → {c.to === 'open' ? '打开' : '关闭'}
                          </button>
                        ))}
                      </span>
                      <button className="apply-btn" onClick={() => onApply(s.changes)}>
                        套用
                      </button>
                    </div>
                    <p className="hint">
                      通水后水源：{s.sources.map((id) => board.nodes.find((n) => n.id === id)?.label).join('、')}
                      {s.keptIsolated.length > 0 &&
                        `；保持隔离：${s.keptIsolated
                          .map((id) => board.nodes.find((n) => n.id === id)?.label)
                          .join('、')}`}
                    </p>
                  </li>
                ))}
              </ol>
            </>
          ) : (
            <>
              <h3 className="bad-line">在当前锁定条件下无解，被这些条件卡住：</h3>
              <ul className="block-list">
                {result.reasons.map((r, i) => (
                  <li key={i}>
                    <button
                      className="block-btn badge-purple"
                      onMouseEnter={() => onHoverNode(r.nodeId)}
                      onMouseLeave={() => onHoverNode(null)}
                    >
                      <span className="block-detail">{r.detail}</span>
                      <span className="block-locate">点击定位 →</span>
                    </button>
                  </li>
                ))}
              </ul>
            </>
          )}
        </div>
      )}
    </section>
  );
}

import { EQUIPMENTS, EQUIPMENT_NAMES } from '../data/fixtures';
import { BEHAVIOR_LABELS, Behavior } from '../mock/server';
import { reload, setBehavior, togglePin, useDocState } from '../store/docStore';
import { fmtTime } from '../util';

const KIND_LABELS: Record<string, string> = {
  new: '新稿',
  same: '未变',
  stale: '旧回执被忽略',
  error: '失败',
  offline: '离线',
};

export function Inspector() {
  const state = useDocState();

  return (
    <aside className="panel inspector">
      <h2>检查台</h2>
      <table>
        <thead>
          <tr>
            <th>器材</th>
            <th>模拟行为</th>
            <th>正在看</th>
            <th>缓存最新</th>
            <th>检查时间</th>
            <th>上次结果</th>
            <th>发起/实发</th>
            <th>常用</th>
          </tr>
        </thead>
        <tbody>
          {EQUIPMENTS.map((eq) => {
            const e = state.entries[eq.id];
            return (
              <tr key={eq.id} className={state.currentId === eq.id ? 'current' : ''}>
                <td>{eq.name}</td>
                <td>
                  <select
                    value={state.behaviors[eq.id]}
                    onChange={(ev) => setBehavior(eq.id, ev.target.value as Behavior)}
                  >
                    {(Object.keys(BEHAVIOR_LABELS) as Behavior[]).map((b) => (
                      <option key={b} value={b}>
                        {BEHAVIOR_LABELS[b]}
                      </option>
                    ))}
                  </select>
                </td>
                <td>{e ? `v${e.shown.version}` : '—'}</td>
                <td>{e ? `v${e.latest.version}` : '—'}</td>
                <td>{fmtTime(e?.checkedAt ?? null)}</td>
                <td>{e?.lastResult ?? '—'}</td>
                <td>
                  {state.triedCounts[eq.id] ?? 0}/{state.sentCounts[eq.id] ?? 0}
                </td>
                <td>
                  <button
                    className={`pin ${e?.pinned ? 'on' : ''}`}
                    disabled={!e}
                    title="标为课堂常用：换出时优先保留"
                    onClick={() => togglePin(eq.id)}
                  >
                    {e?.pinned ? '★' : '☆'}
                  </button>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="hint">
        "发起/实发"：界面发起的检查次数 vs 实际发出的网络请求数。正文页与小卡片同时请求同一器材时，实发只有 1 次（结果共享）。
      </p>

      <h3>回执日志</h3>
      <ul className="log">
        {state.receipts.length === 0 && <li className="dim">暂无</li>}
        {state.receipts.slice(0, 12).map((r) => (
          <li key={`${r.issueSeq}-${r.arrivalSeq}`} className={`receipt ${r.kind}`}>
            <code>
              发#{r.issueSeq}→到#{r.arrivalSeq}
            </code>{' '}
            {EQUIPMENT_NAMES[r.id]} · {KIND_LABELS[r.kind]}
            {r.version !== undefined && ` v${r.version}`} · {r.note} · {fmtTime(r.at)}
          </li>
        ))}
      </ul>

      <h3>换出日志（上限 4 份，课堂常用优先保留）</h3>
      <ul className="log">
        {state.evictions.length === 0 && <li className="dim">暂无换出</li>}
        {state.evictions.map((ev, i) => (
          <li key={`${ev.id}-${ev.at}-${i}`} className="receipt evict">
            {ev.name} v{ev.version} 于 {fmtTime(ev.at)} 被换出{' '}
            <button disabled={!state.online} onClick={() => reload(ev.id)}>
              重新载入
            </button>
          </li>
        ))}
      </ul>
    </aside>
  );
}

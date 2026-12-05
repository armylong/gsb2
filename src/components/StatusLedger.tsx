import { useEffect, useMemo, useRef, useState } from 'react';
import { KIND_META, ledger, useLedgerEvents, type LogKind } from '../lib/ledger';
import { useMatrixCells } from '../lib/matrix';
import { CheckIcon, CloseIcon, LedgerIcon } from './Icons';

type FilterId = 'all' | 'key' | 'stale' | 'script';

const FILTERS: Array<{ id: FilterId; label: string }> = [
  { id: 'all', label: '全部' },
  { id: 'key', label: '落点 / 操作' },
  { id: 'stale', label: '过期丢弃' },
  { id: 'script', label: '脚本' },
];

const SIDE_LABEL: Record<string, string> = {
  full: '左·普通',
  reduced: '右·减少',
  global: '全局',
};

function matchFilter(kind: LogKind, filter: FilterId): boolean {
  if (filter === 'all') return true;
  if (filter === 'stale') return kind === 'stale';
  if (filter === 'script') return kind === 'script';
  return kind === 'action' || kind === 'settle' || kind === 'setting' || kind === 'reset';
}

/** 右侧常驻的状态记录中心：就绪矩阵 + 可筛选时间线。 */
export function StatusLedger() {
  const events = useLedgerEvents();
  const cells = useMatrixCells();
  const [filter, setFilter] = useState<FilterId>('all');
  const logRef = useRef<HTMLUListElement | null>(null);

  const visible = useMemo(
    () => events.filter((e) => matchFilter(e.kind, filter)).slice(-120),
    [events, filter],
  );

  // 新事件到达时跟随到底部（用户手动上翻后仍保持跟随也无妨，记录区主要用于实时观察）。
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [visible.length, filter]);

  const staleCount = events.filter((e) => e.kind === 'stale').length;
  const readyCount = cells.filter((c) => c.ready).length;

  return (
    <section className="ledger-card chrome-anim" id="ledger" aria-labelledby="ledger-title">
      <header className="ledger-card__head">
        <h2 id="ledger-title">
          <LedgerIcon size={18} />
          状态记录
        </h2>
        <span className={`ledger-summary ${readyCount === cells.length ? 'is-all-ready' : 'is-busy'}`}>
          就绪 {readyCount}/{cells.length}
          {staleCount > 0 ? ` · 过期丢弃 ${staleCount}` : ''}
        </span>
      </header>

      <div className="matrix" role="list" aria-label="七个通道的就绪状态">
        {cells.map((cell) => (
          <div
            key={cell.id}
            role="listitem"
            className={`matrix-cell ${cell.ready ? 'is-ready' : 'is-busy'}`}
            data-cell-id={cell.id}
            data-ready={String(cell.ready)}
          >
            <span className="matrix-cell__dot" aria-hidden="true" />
            <div className="matrix-cell__text">
              <span className="matrix-cell__label">{cell.label}</span>
              <span className="matrix-cell__target">{cell.target}</span>
            </div>
            <span className="matrix-cell__flag">{cell.ready ? <CheckIcon size={13} /> : '…'}</span>
          </div>
        ))}
      </div>

      <div className="log-filters" role="group" aria-label="筛选状态记录">
        {FILTERS.map((f) => (
          <button
            key={f.id}
            type="button"
            className={`log-filter ${filter === f.id ? 'is-active' : ''}`}
            aria-pressed={filter === f.id}
            data-filter={f.id}
            onClick={() => setFilter(f.id)}
          >
            {f.label}
          </button>
        ))}
        <button
          type="button"
          className="log-clear"
          onClick={() => ledger.clear()}
          title="清空当前记录（不影响示例状态）"
        >
          <CloseIcon size={12} />
          清空
        </button>
      </div>

      <ul className="log-list" ref={logRef} aria-label="事件时间线" aria-live="off">
        {visible.length === 0 && <li className="log-empty">当前筛选下还没有记录。</li>}
        {visible.map((event) => {
          const meta = KIND_META[event.kind];
          return (
            <li
              key={event.id}
              className={`log-row log-row--${event.kind}`}
              data-event-id={event.id}
              data-kind={event.kind}
            >
              <span className="log-row__clock">{event.clock.slice(3)}</span>
              <span className={`log-row__side log-row__side--${event.side}`}>
                {SIDE_LABEL[event.side] ?? event.side}
              </span>
              <span className={`log-row__kind log-row__kind--${meta.tone}`}>{meta.label}</span>
              <span className="log-row__text">
                {event.text}
                {event.ready && <em className="log-row__ready"> ✓可继续</em>}
              </span>
            </li>
          );
        })}
      </ul>
      <p className="ledger-foot">
        时间戳精确到毫秒；红色「过期丢弃」行表示旧动画完成通知被代际守卫拦截，状态未被改写。
      </p>
    </section>
  );
}

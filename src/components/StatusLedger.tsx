import { useEffect, useMemo, useRef, useState } from 'react';
import { ledger, useLedgerEntries, type LogKind } from '../state/ledger';
import { useStageStatus } from '../state/registry';
import { formatClock, type ExampleId } from '../engine/timing';
import { Icon } from './Icon';
import { StatusChip } from './StageFrame';

type Filter = 'all' | ExampleId | 'system';

const FILTERS: Array<{ value: Filter; label: string }> = [
  { value: 'all', label: '全部' },
  { value: 'views', label: '视图' },
  { value: 'expand', label: '展开' },
  { value: 'toast', label: '提示' },
  { value: 'system', label: '设置/脚本' },
];

const MATRIX: Array<{ id: string; name: string; scope: string }> = [
  { id: 'views:full', name: '视图切换 · A', scope: '普通动效' },
  { id: 'views:reduced', name: '视图切换 · B', scope: '减少动态' },
  { id: 'expand:full', name: '展开内容 · A', scope: '普通动效' },
  { id: 'expand:reduced', name: '展开内容 · B', scope: '减少动态' },
  { id: 'toast:full', name: '临时提示 · A', scope: '普通动效' },
  { id: 'toast:reduced', name: '临时提示 · B', scope: '减少动态' },
  { id: 'system:probe', name: '设置探针', scope: '跟随覆盖设置' },
];

const KIND_LABEL: Record<LogKind, string> = {
  intent: '意图',
  start: '开始',
  settle: '落点',
  stale: '丢弃',
  mode: '切换',
  toast: '提示',
  reset: '重置',
  script: '脚本',
  system: '系统',
};

function MatrixCell({ id, name, scope }: { id: string; name: string; scope: string }) {
  const status = useStageStatus(id);
  return (
    <div className="matrix-cell">
      <div className="matrix-cell__name">
        {name}
        <small>
          {scope} · {status.landing}
        </small>
      </div>
      <StatusChip status={status} />
    </div>
  );
}

export function StatusLedger() {
  const entries = useLedgerEntries();
  const [filter, setFilter] = useState<Filter>('all');
  const [autoFollow, setAutoFollow] = useState(true);
  const scrollRef = useRef<HTMLOListElement | null>(null);

  const filtered = useMemo(
    () => (filter === 'all' ? entries : entries.filter((entry) => entry.example === filter)),
    [entries, filter],
  );

  // 新日志且处于自动跟随（或用户在底部附近）时滚到底
  useEffect(() => {
    const el = scrollRef.current;
    if (!el || !autoFollow) return;
    el.scrollTop = el.scrollHeight;
  }, [filtered.length, autoFollow]);

  const handleScroll = () => {
    const el = scrollRef.current;
    if (!el) return;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 48;
    setAutoFollow(nearBottom);
  };

  return (
    <section className="panel status-board" id="status-ledger" aria-labelledby="ledger-title">
      <div className="panel__head">
        <div>
          <h2 className="panel__title" id="ledger-title">
            <Icon name="list" size={19} />
            状态记录 · 什么时候已经可以继续操作
          </h2>
          <p className="panel__desc">
            每条操作都记录「意图 → 过渡开始 → 代际落点（ready）」；红色「丢弃」是被令牌拦下的过时完成通知。
            上方就绪矩阵实时显示七个栏位的 busy / 可操作状态与最近落点。
          </p>
        </div>
      </div>

      <div className="matrix" aria-label="各栏就绪状态">
        {MATRIX.map((cell) => (
          <MatrixCell key={cell.id} {...cell} />
        ))}
      </div>

      <div className="ledger-toolbar">
        <div className="filter-chips" role="group" aria-label="按例子筛选记录">
          {FILTERS.map((item) => (
            <button
              key={item.value}
              type="button"
              aria-pressed={filter === item.value}
              onClick={() => setFilter(item.value)}
            >
              {item.label}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <button
          type="button"
          className="btn btn--sm btn--ghost"
          onClick={() => setAutoFollow((value) => !value)}
          aria-pressed={autoFollow}
        >
          <Icon name="eye" size={13} />
          {autoFollow ? '暂停滚动' : '继续跟随'}
        </button>
        <button type="button" className="btn btn--sm btn--ghost" onClick={() => ledger.clear()}>
          <Icon name="trash" size={13} />
          清空记录
        </button>
      </div>

      <ol
        className="ledger"
        ref={scrollRef}
        onScroll={handleScroll}
        aria-label="状态事件日志"
        aria-live="off"
      >
        {filtered.map((entry) => (
          <li
            key={entry.id}
            className={`log-row log-row--${entry.kind}${entry.ready ? ' log-row--ready' : ''}`}
          >
            <span className="log-row__time">{formatClock(entry.at)}</span>
            <span className={`log-row__scope scope-${entry.example}-${entry.side}`}>
              {entry.example === 'system'
                ? '全局'
                : `${entry.example === 'views' ? '视图' : entry.example === 'expand' ? '展开' : '提示'}·${
                    entry.side === 'full' ? 'A' : 'B'
                  }`}
            </span>
            <span className={`log-row__kind kind-${entry.kind}`}>{KIND_LABEL[entry.kind]}</span>
            <span className="log-row__text">
              {entry.text}
              {entry.token !== undefined ? ` 〔#${entry.token}〕` : ''}
              {entry.ms !== undefined && entry.kind !== 'stale' ? ` （${entry.ms}ms）` : ''}
              {entry.ready ? ' ✓可操作' : ''}
            </span>
          </li>
        ))}
      </ol>

      <div className="ledger-foot">
        <span>
          共 <code>{entries.length}</code> 条记录（上限 500）
        </span>
        <span>
          <code>settle</code> 绿色 = 当前代际落点，可继续操作
        </span>
        <span>
          <code>stale</code> 红色 = 过时完成通知已丢弃，不改状态
        </span>
      </div>
    </section>
  );
}

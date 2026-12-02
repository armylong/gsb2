import { useState } from 'react';
import { useGallery, useManagerVersion } from '../context';
import type { LoadEventType } from '../types';

const TYPE_LABEL: Record<LoadEventType, string> = {
  request: '请求',
  start: '开传',
  queued: '排队',
  complete: '完成',
  error: '失败',
  retry: '重试',
  'cache-hit': '缓存',
  'cancel-queue': '取消排队',
  'cancel-inflight': '取消传输',
  stale: '过期丢弃',
  info: '信息',
};

const FILTERS: Array<{ key: LoadEventType | 'all'; label: string }> = [
  { key: 'all', label: '全部' },
  { key: 'queued', label: '排队' },
  { key: 'start', label: '开传' },
  { key: 'complete', label: '完成' },
  { key: 'cache-hit', label: '缓存命中' },
  { key: 'error', label: '失败' },
  { key: 'retry', label: '重试' },
  { key: 'cancel-queue', label: '取消' },
  { key: 'cancel-inflight', label: '取消' },
  { key: 'stale', label: '过期丢弃' },
];

export function EventLog() {
  const { manager } = useGallery();
  useManagerVersion(manager);
  const [filter, setFilter] = useState<LoadEventType | 'all'>('all');
  const [collapsed, setCollapsed] = useState(false);
  const events = manager.getEvents();
  const visible = filter === 'all' ? events : events.filter((e) => e.type === filter);

  return (
    <aside className={`event-log ${collapsed ? 'is-collapsed' : ''}`} aria-label="加载事件日志">
      <div className="event-log-header">
        <h2>加载事件流（保留 / 排队 / 取消的原因）</h2>
        <button type="button" className="ghost-btn" onClick={() => setCollapsed((v) => !v)}>
          {collapsed ? '展开' : '收起'}
        </button>
      </div>
      {!collapsed && (
        <>
          <div className="event-filters">
            {FILTERS.map((f) => (
              <button
                key={f.key}
                type="button"
                className={`mini-pill ${filter === f.key ? 'mini-pill-active' : ''}`}
                onClick={() => setFilter(f.key)}
              >
                {f.label}
              </button>
            ))}
          </div>
          <ol className="event-list">
            {visible.length === 0 && <li className="event-empty">还没有事件，滚动页面或调整设置试试</li>}
            {visible.map((e) => (
              <li key={e.id} className={`event-item event-${e.type}`}>
                <span className={`event-tag tag-${e.type}`}>{TYPE_LABEL[e.type as LoadEventType]}</span>
                <span className="event-meta">
                  {e.cardId || '全局'} · {e.quality === 'low' ? '低清' : '高清'} · {e.context}
                </span>
                <span className="event-msg">{e.message}</span>
              </li>
            ))}
          </ol>
        </>
      )}
    </aside>
  );
}

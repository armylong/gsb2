import { useCallback, useEffect, useRef } from 'react';
import type { LogEntry, Region } from '../announcer/types';

interface Props {
  logs: LogEntry[];
  onClear: () => void;
}

const dispositionLabel: Record<LogEntry['disposition'], string> = {
  announced: '直接播报',
  merged: '已合并',
  deduped: '重复去重',
  stale: '过期丢弃',
  deferred: '暂缓',
  suppressed: '暂不播报',
};

const kindLabel: Record<LogEntry['kind'], string> = {
  info: '普通',
  error: '错误',
  progress: '进度',
};

const regionLabel: Record<Region, string> = {
  polite: 'polite',
  assertive: 'alert',
  none: '—',
};

/**
 * 发送记录区。
 * 整块 aria-hidden + inert：它只给眼睛看，绝不进读屏、绝不抢焦点，
 * 保证正常播报时键盘焦点始终停留在正在使用的控件上。
 */
export function LogPanel({ logs, onClear }: Props) {
  const scrollRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs]);

  // React 18 的类型声明尚未包含 inert，通过 ref 设置；
  // inert 让记录区整体从可访问树与 Tab 序中移除，保证它绝不抢焦点、绝不发声。
  const setScrollEl = useCallback((el: HTMLDivElement | null) => {
    scrollRef.current = el;
    if (el) {
      el.setAttribute('inert', '');
      el.setAttribute('aria-hidden', 'true');
    }
  }, []);

  return (
    <section className="card" aria-label="发送记录">
      <div className="log__head">
        <h2>发送记录（对读屏保持安静）</h2>
        <button type="button" className="btn btn--ghost" onClick={onClear}>
          清空记录
        </button>
      </div>
      <div className="log__scroll" ref={setScrollEl}>
        <table className="log__table">
          <thead>
            <tr>
              <th>到达时间</th>
              <th>处理时间</th>
              <th>操作</th>
              <th>类型</th>
              <th>界面</th>
              <th>消息原文</th>
              <th>处理结果</th>
              <th>实际区域</th>
              <th>说明 / 关联#</th>
            </tr>
          </thead>
          <tbody>
            {logs.length === 0 && (
              <tr>
                <td colSpan={9} className="log__empty">
                  还没有消息。用上方控件发一条，或播放右侧演示剧情。
                </td>
              </tr>
            )}
            {logs.map((log) => (
              <tr key={log.id} className={`log__row log__row--${log.disposition}`}>
                <td className="num">{formatTime(log.arrivedAt)}</td>
                <td className="num">{formatTime(log.processedAt)}</td>
                <td>{log.operationLabel}</td>
                <td>{kindLabel[log.kind]}</td>
                <td>{log.scope === 'main' ? '主页面' : '子面板'}</td>
                <td className="log__text">{log.text}</td>
                <td>
                  <span className={`pill pill--${log.disposition}`}>
                    {dispositionLabel[log.disposition]}
                  </span>
                </td>
                <td className="num">{regionLabel[log.region]}</td>
                <td className="log__note">
                  {log.note} <span className="log__cid">#{log.correlationId}</span>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function formatTime(d: Date): string {
  return d.toLocaleTimeString('zh-CN', { hour12: false }) +
    '.' + String(d.getMilliseconds()).padStart(3, '0');
}

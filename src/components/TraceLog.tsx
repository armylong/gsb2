import { useEffect, useRef } from 'react';
import { store, useAppState } from '../store';
import { formatClock } from './Highlight';
import type { TraceTone } from '../types';

const TONE_CLASS: Record<TraceTone, string> = {
  info: 'trace-info',
  ok: 'trace-ok',
  warn: 'trace-warn',
  stale: 'trace-stale',
  error: 'trace-error',
  demo: 'trace-demo',
};

/** 面板底部的时序日志：把搜索轮次、迟到丢弃、执行回执实时打出来。 */
export function TraceLog() {
  const trace = useAppState().trace;
  const boxRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const box = boxRef.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [trace.length]);

  return (
    <div className="trace-log" role="log" aria-label="搜索与时序日志">
      <div className="trace-head">
        <span className="trace-title">时序日志 · 轮次守卫观察窗</span>
        <button type="button" className="trace-clear" onClick={() => store.clearTrace()}>
          清空
        </button>
      </div>
      <div className="trace-body" ref={boxRef}>
        {trace.length === 0 && <div className="trace-empty">暂无事件。输入关键词、运行「竞态演示」或触发目录故障后，这里会显示每一轮请求与丢弃记录。</div>}
        {trace.map((e) => (
          <div key={e.id} className={`trace-line ${TONE_CLASS[e.tone]}`}>
            <span className="trace-time">{formatClock(e.at)}</span>
            <span className="trace-phase">{e.phase}</span>
            <span className="trace--msg">{e.message}</span>
          </div>
        ))}
      </div>
    </div>
  );
}

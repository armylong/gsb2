import { useEffect, useRef } from 'react';
import type { LabController } from '../hooks/useLab.js';
import { describeEvent } from '../engine/replay.js';
import type { EngineNoticeType } from '../engine/types.js';

const TYPE_LABEL: Record<EngineNoticeType, string> = {
  compose: '组合成功',
  standalone: '空格成符',
  'no-combo': '无组合',
  'dead-wait': '等待',
  'backspace-cancel': '取消重音',
  backspace: '退格',
  char: '字符',
  undo: '撤销',
  redo: '重做',
  'layout-switch': '切布局',
  external: '外部输入',
  reset: '重置',
};

export function LogPanel({ lab }: { lab: LabController }) {
  const { logs, clearLogs } = lab;
  const scrollRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const el = scrollRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [logs.length]);

  return (
    <section className="panel">
      <div className="panel-head">
        <h2>按键记录</h2>
        <button type="button" className="btn-small" onClick={clearLogs}>
          清空记录
        </button>
      </div>
      <div className="log-list" ref={scrollRef}>
        {logs.length === 0 && <div className="log-empty">还没有按键，先试一下重音组合吧。</div>}
        {logs.map((entry, i) => {
          const n = entry.notice;
          return (
            <div className={`log-item log-${n.type}`} key={entry.id}>
              <div className="log-line1">
                <span className="log-index">#{i + 1}</span>
                <span className="log-tag">{TYPE_LABEL[n.type]}</span>
                {n.event && (
                  <span className="log-keys">{describeEvent(n.event, entry.layoutId)}</span>
                )}
              </div>
              <div className="log-message">{n.message}</div>
              <div className="log-snapshot">
                动作后正文：<code>{entry.text === '' ? '∅' : entry.text}</code>
                {n.type === 'no-combo' && (
                  <span className="log-order">
                    顺序核对：{Array.from(n.emitted ?? '').map((c, j) => (
                      <span className="order-chip" key={j}>
                        {j + 1}. {c}
                      </span>
                    ))}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

import type { LogLevel, Snapshot } from '../types';
import { engine } from '../useEngine';

interface Props {
  snap: Snapshot;
}

function fmtTime(t: number): string {
  const d = new Date(t);
  return d.toLocaleTimeString('zh-CN', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0').slice(0, 2);
}

const LEVEL_LABEL: Record<LogLevel, string> = {
  info: '信息',
  success: '成功',
  warn: '注意',
  error: '拒绝/故障',
  system: '系统',
};

export function EventLog({ snap }: Props) {
  const logs = [...snap.logs].reverse();
  return (
    <div className="card">
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <h2 style={{ margin: 0 }}>本窗口事件记录</h2>
        <button className="ghost" onClick={() => engine.clearLog()}>
          清空记录
        </button>
      </div>
      <div className="log-panel" style={{ marginTop: 10 }}>
        {logs.length === 0 && <p className="muted">暂无事件</p>}
        {logs.map((l) => (
          <div key={l.id} className={`log-entry ${l.level}`}>
            <span className="ts mono">{fmtTime(l.t)}</span>
            <strong>[{LEVEL_LABEL[l.level]}]</strong> {l.text}
          </div>
        ))}
      </div>
    </div>
  );
}

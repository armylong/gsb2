import type { LogEntry } from '../types';

interface Props {
  entries: LogEntry[];
  docTitle: string;
  onExport: () => void;
}

const TYPE_LABEL: Record<LogEntry['type'], string> = {
  fontSize: '字号',
  level: '层级',
  baseline: '基准',
  expand: '折叠',
  insert: '插入',
};

/** 修订记录：本次会话的所有调整，可导出为 JSON */
export default function LogPanel({ entries, docTitle, onExport }: Props) {
  return (
    <section className="log-panel">
      <h2 className="panel-title">
        修订记录 <span className="badge muted">{entries.length}</span>
      </h2>
      <button onClick={onExport} disabled={entries.length === 0}>
        导出修订记录（JSON）
      </button>
      <p className="dim">{docTitle}</p>
      <ul className="log-list">
        {[...entries].reverse().map((e) => (
          <li key={e.seq}>
            <span className="badge">{TYPE_LABEL[e.type]}</span> {e.time}
            {e.headingText ? ` 「${e.headingText}」` : ''} — {e.detail}
          </li>
        ))}
      </ul>
    </section>
  );
}

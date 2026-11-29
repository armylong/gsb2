import type { TransferReport } from '../types';
import { GRIDS } from '../geometry';

interface TransferReportViewProps {
  report: TransferReport;
  onDismiss: () => void;
}

/** 盒型迁移结果: 逐件说明套用情况, 未套上的提示人工处理 */
export function TransferReportView({ report, onDismiss }: TransferReportViewProps) {
  const fromName = GRIDS.find((g) => g.id === report.fromGrid)?.name ?? report.fromGrid;
  const toName = GRIDS.find((g) => g.id === report.toGrid)?.name ?? report.toGrid;
  const applied = report.entries.filter((e) => e.applied).length;

  return (
    <section className="panel transfer-panel" role="status">
      <header className="transfer-head">
        <h2>迁移报告: {fromName} → {toName}</h2>
        <button type="button" className="btn small ghost" onClick={onDismiss}>知道了</button>
      </header>
      <p className="hint">
        原盒标记原样保留; 新盒共套用 {applied} 件, 剩余 {report.entries.length - applied} 件需逐件人工处理。
      </p>
      <ul className="transfer-list">
        {report.entries.map((entry) => (
          <li key={entry.itemId} className={entry.applied ? 'transfer-ok' : 'transfer-pending'}>
            <span className={`status-dot ${entry.applied ? 'ok' : 'pending'}`} />
            <strong>{entry.code}</strong>
            <span>{entry.name}</span>
            <span className="transfer-reason">{entry.reason}</span>
          </li>
        ))}
      </ul>
    </section>
  );
}

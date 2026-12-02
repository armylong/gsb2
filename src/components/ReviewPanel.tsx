import { useMemo, useState } from 'react';
import type { AppState } from '../store';
import { buildExport, verifyExport, type ExportVerification } from '../export';
import { analyze, formatQty } from '../model';
import { CORRECTION_OVERRIDE_LABELS } from '../labels';
import type { Correction } from '../types';

interface ReviewPanelProps {
  state: AppState;
  onRemoveCorrection: (id: string) => void;
  onOpenCorrection: (batchId: string) => void;
  onLocateRow: (rowId: string) => void;
}

export function ReviewPanel({
  state,
  onRemoveCorrection,
  onOpenCorrection,
  onLocateRow,
}: ReviewPanelProps) {
  const analysis = useMemo(() => analyze(state.sheet, state.template), [state.sheet, state.template]);
  const [check, setCheck] = useState<{ text: string; result: ExportVerification } | null>(null);
  const [expanded, setExpanded] = useState<string | null>(null);

  const exportText = () =>
    buildExport(state.sheet, state.template, new Date().toISOString());

  const download = () => {
    const text = exportText();
    const blob = new Blob([text], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `${state.template.sheetNo}-${new Date()
      .toISOString()
      .slice(0, 19)
      .replace(/[:T]/g, '')}.csv`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
    setCheck({ text, result: verifyExport(text, state.sheet, state.template) });
  };

  const corrections = [...state.sheet.corrections].reverse();

  return (
    <aside className="review" aria-label="合计与更正">
      <section className="review-block">
        <header>
          <h2>批次合计</h2>
          <span className="hint">合计 = 原数量 + 差额</span>
        </header>
        <table className="totals-table">
          <thead>
            <tr>
              <th>批次</th>
              <th>行</th>
              <th>原数量</th>
              <th>差额</th>
              <th>合计</th>
            </tr>
          </thead>
          <tbody>
            {analysis.summaries.map((summary) => {
              const active = state.sheet.filter.batchId === summary.batchId;
              return (
                <tr
                  key={summary.batchId}
                  className={[
                    active ? 'active' : '',
                    summary.netQty < 0 ? 'negative' : '',
                    summary.corrections.length > 0 ? 'has-correction' : '',
                  ]
                    .filter(Boolean)
                    .join(' ')}
                >
                  <td>
                    <button type="button" className="link" onClick={() => onOpenCorrection(summary.batchId)}>
                      {summary.code}
                    </button>
                  </td>
                  <td className="num">{summary.rowCount}</td>
                  <td className="num">{formatQty(summary.baseQty)}</td>
                  <td className={`num ${summary.deltaQty < 0 ? 'neg' : ''}`}>
                    {summary.deltaQty === 0 ? '—' : formatQty(summary.deltaQty)}
                  </td>
                  <td className={`num strong ${summary.netQty < 0 ? 'neg' : ''}`}>
                    {formatQty(summary.netQty)}
                  </td>
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr>
              <th>总计</th>
              <td className="num">{state.sheet.rows.length}</td>
              <td className="num">{formatQty(analysis.grandBase)}</td>
              <td className={`num ${analysis.grandDelta < 0 ? 'neg' : ''}`}>
                {analysis.grandDelta === 0 ? '—' : formatQty(analysis.grandDelta)}
              </td>
              <td className={`num strong ${analysis.grandNet < 0 ? 'neg' : ''}`}>
                {formatQty(analysis.grandNet)}
              </td>
            </tr>
          </tfoot>
        </table>
      </section>

      {analysis.negatives.length > 0 && (
        <section className="review-block negative-block" aria-label="负数提示">
          <header>
            <h2>负数核对</h2>
            <span className="badge bad">{analysis.negatives.length}</span>
          </header>
          <ul className="negative-list">
            {analysis.negatives.map((issue, index) => {
              const row = issue.rowId
                ? state.sheet.rows.find((item) => item.id === issue.rowId)
                : null;
              return (
                <li key={`${issue.source}-${index}`}>
                  <p className="neg-msg">{issue.message}</p>
                  <p className="neg-meta">
                    来源：{issue.source}
                    {row && (
                      <button type="button" className="link" onClick={() => onLocateRow(row.id)}>
                        定位行 {row.lineNo}
                      </button>
                    )}
                  </p>
                  <p className="neg-input">当前输入：{issue.input}</p>
                </li>
              );
            })}
          </ul>
        </section>
      )}

      <section className="review-block">
        <header>
          <h2>更正记录</h2>
          <span className="badge">{corrections.length}</span>
        </header>
        {corrections.length === 0 ? (
          <p className="muted small">
            还没有更正。双击批次分组条或点右侧「登记更正」为某个批次追加差额 / 覆盖字段。
          </p>
        ) : (
          <ul className="correction-list">
            {corrections.map((correction) => {
              const code =
                state.template.batches.find((batch) => batch.id === correction.batchId)?.code ??
                correction.batchId;
              const open = expanded === correction.id;
              return (
                <li key={correction.id} className="correction-item">
                  <div className="correction-row">
                    <button
                      type="button"
                      className="correction-main"
                      onClick={() => setExpanded(open ? null : correction.id)}
                      aria-expanded={open}
                    >
                      <span className="correction-code">{code}</span>
                      <span className="correction-source">{correction.source}</span>
                      <span className={`correction-delta ${correction.qtyDelta < 0 ? 'neg' : ''}`}>
                        {correction.qtyDelta >= 0 ? '+' : ''}
                        {formatQty(correction.qtyDelta)}
                      </span>
                    </button>
                    <button
                      type="button"
                      className="ghost tiny"
                      aria-label={`删除更正 ${correction.source}`}
                      onClick={() => onRemoveCorrection(correction.id)}
                    >
                      撤销此条
                    </button>
                  </div>
                  {open && <CorrectionDetail correction={correction} />}
                </li>
              );
            })}
          </ul>
        )}
      </section>

      <section className="review-block">
        <header>
          <h2>导出复核</h2>
        </header>
        <div className="export-actions">
          <button type="button" className="primary" onClick={download}>
            导出清单 CSV
          </button>
          <button
            type="button"
            className="ghost"
            disabled={!check}
            onClick={() => setCheck({ text: exportText(), result: verifyExport(exportText(), state.sheet, state.template) })}
          >
            重新核对当前导出
          </button>
        </div>
        {check && (
          <div className={`verify-result ${check.result.ok ? 'ok' : 'bad'}`} role="status">
            <p className="verify-title">
              {check.result.fatal
                ? check.result.fatal
                : check.result.ok
                  ? '清单重算一致：导出后可从明细与更正重新核对合计。'
                  : '清单重算不一致，请检查合计。'}
            </p>
            {check.result.checks.length > 0 && (
              <table className="verify-table">
                <tbody>
                  {check.result.checks.map((item) => (
                    <tr key={item.label} className={item.ok ? 'ok' : 'bad'}>
                      <th>{item.label}</th>
                      <td>{item.actual}</td>
                      <td>{item.expected}</td>
                      <td>{item.ok ? '✓' : '✕'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
            <details>
              <summary>查看导出清单文本</summary>
              <pre>{check.text}</pre>
            </details>
          </div>
        )}
      </section>
    </aside>
  );
}

function CorrectionDetail({ correction }: { correction: Correction }) {
  const entries = Object.entries(correction.overrides);
  return (
    <div className="correction-detail">
      <p>登记时间：{new Date(correction.createdAt).toLocaleString('zh-CN')}</p>
      {entries.length === 0 ? (
        <p className="muted">仅调整数量差额</p>
      ) : (
        <ul>
          {entries.map(([field, value]) => (
            <li key={field}>
              {CORRECTION_OVERRIDE_LABELS[field as keyof typeof CORRECTION_OVERRIDE_LABELS]} → {String(value)}
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

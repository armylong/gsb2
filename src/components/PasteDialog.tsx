import { useEffect, useMemo, useRef, useState } from 'react';
import { COLUMNS, type Selection, type SheetState, type SheetTemplate } from '../types';
import { analyze, formatQty, planPaste } from '../model';

interface PasteDialogProps {
  open: boolean;
  sheet: SheetState;
  template: SheetTemplate;
  anchor: Selection | null;
  sample: string;
  initialText?: string;
  onClose: () => void;
  onApply: (text: string) => void;
  onLocate: (rowId: string) => void;
}

export function PasteDialog({
  open,
  sheet,
  template,
  anchor,
  sample,
  initialText = '',
  onClose,
  onApply,
  onLocate,
}: PasteDialogProps) {
  const [text, setText] = useState(initialText);
  const textRef = useRef<HTMLTextAreaElement | null>(null);

  useEffect(() => {
    if (open) setText(initialText);
  }, [open, initialText]);

  const plan = useMemo(
    () => (open ? planPaste(sheet, template, text, anchor) : null),
    [open, sheet, template, text, anchor],
  );
  const analysis = useMemo(() => analyze(sheet, template), [sheet, template]);

  if (!open) return null;

  const anchorRow = sheet.rows.find((row) => row.id === anchor?.rowId);
  const canApply = Boolean(plan?.ok);

  return (
    <div className="modal-layer" role="presentation" onMouseDown={onClose}>
      <section
        className="modal paste-modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="paste-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="modal-head">
          <div>
            <h2 id="paste-title">粘贴表格数据</h2>
            <p>
              从电子表格复制多行多列。确认前不会改动单据；只应用有效行，或返回修正。
            </p>
          </div>
          <button type="button" className="ghost" onClick={onClose} aria-label="关闭粘贴面板">
            ✕
          </button>
        </header>

        <div className="paste-grid">
          <div className="paste-input">
            <label htmlFor="paste-area">粘贴区（Ctrl/Cmd + V）</label>
            <textarea
              id="paste-area"
              ref={textRef}
              value={text}
              autoFocus
              spellCheck={false}
              placeholder={`在这里粘贴，例如：\n${sample}`}
              onChange={(event) => setText(event.target.value)}
              onPaste={(event) => {
                const pasted = event.clipboardData.getData('text/plain');
                if (!pasted) return;
                event.preventDefault();
                setText(pasted.replace(/\r\n?/g, '\n'));
              }}
              onKeyDown={(event) => {
                if (event.key === 'Escape') {
                  event.preventDefault();
                  onClose();
                }
              }}
            />
            <div className="paste-actions">
              <button
                type="button"
                className="link"
                disabled={plan?.parsedRowCount ? false : !plan?.errors.length}
                onClick={() => setText('')}
              >
                清空
              </button>
              <button
                type="button"
                className="link"
                onClick={() => {
                  setText(sample);
                  textRef.current?.focus();
                }}
              >
                填入示例
              </button>
            </div>

            <div className="anchor-box">
              <span className="anchor-label">落点</span>
              {anchorRow ? (
                <>
                  <b>
                    第 {anchorRow.lineNo} 行 ·{' '}
                    {COLUMNS.find((column) => column.key === anchor?.column)?.label ?? anchor?.column}
                  </b>
                  <span>
                    {plan?.startBatchCode ? `批次 ${plan.startBatchCode}` : ''}
                    {plan?.startPage ? ` · 第 ${plan.startPage} 页` : ''}
                  </span>
                </>
              ) : (
                <span className="warn">未选中单元格，请先点击一个可录入单元格</span>
              )}
            </div>
          </div>

          <div className="paste-preview">
            <div className="preview-head">
              <span className="preview-title">预览</span>
              {plan && plan.parsedRowCount > 0 && (
                <span className="preview-counts">
                  解析 {plan.parsedRowCount} 行 / {plan.columnCount} 列 ·{' '}
                  <b className="ok">有效 {plan.validCount}</b> ·{' '}
                  <b className={plan.invalidCount ? 'bad' : ''}>不匹配 {plan.invalidCount}</b> ·{' '}
                  将改 {plan.changeCount} 行
                </span>
              )}
            </div>

            {!text.trim() && (
              <p className="preview-empty">
                粘贴后会逐行显示：落到哪一行、哪一页、哪一列改什么；字段不匹配的行会单独标出，
                点「返回修正」可回到粘贴区改了再来。
              </p>
            )}

            {plan?.errors.map((error) => (
              <p className="preview-error" key={error}>
                {error}
              </p>
            ))}
            {plan?.warnings.map((warning) => (
              <p className="preview-warn" key={warning}>
                {warning}
              </p>
            ))}

            {plan && plan.headerUsed && plan.headerLabels.length > 0 && (
              <div className="header-chips">
                <span>按表头落列：</span>
                {plan.headerLabels.map((label, index) => (
                  <span key={`${label}-${index}`} className="chip">
                    {index + 1}. {label}
                  </span>
                ))}
              </div>
            )}

            {plan && plan.rows.length > 0 && (
              <div className="preview-scroll">
                <table className="preview-table">
                  <thead>
                    <tr>
                      <th>来源行</th>
                      <th>目标</th>
                      <th>页</th>
                      <th>列</th>
                      <th>原值</th>
                      <th>新值</th>
                      <th>判定</th>
                    </tr>
                  </thead>
                  <tbody>
                    {plan.rows.map((row) => {
                      const cells = row.cells.filter(
                        (cell) => cell.status !== 'ignored' || cell.raw !== '',
                      );
                      return (
                        <tr
                          key={`${row.sourceLine}-${row.targetRowId ?? 'none'}`}
                          className={row.status === 'invalid' ? 'row-invalid' : 'row-valid'}
                        >
                          <td>#{row.sourceLine}</td>
                          <td>
                            {row.targetRowId ? (
                              <button
                                type="button"
                                className="link"
                                onClick={() => row.targetRowId && onLocate(row.targetRowId)}
                              >
                                行 {row.targetLineNo} · {row.batchCode}
                              </button>
                            ) : (
                              <span className="bad">—</span>
                            )}
                          </td>
                          <td>{row.page ?? '—'}</td>
                          <td colSpan={3} className="cell-list">
                            {cells.length === 0 && <span className="muted">无有效列</span>}
                            {cells.map((cell, index) => (
                              <span
                                key={`${cell.column}-${index}`}
                                className={`cell-line status-${cell.status}`}
                                title={cell.reason}
                              >
                                <b>{cell.label}</b>{' '}
                                {cell.status === 'change' ? (
                                  <>
                                    <s>{cell.before || '（空）'}</s> → {cell.after}
                                  </>
                                ) : (
                                  <span>{cell.raw || '（空）'}</span>
                                )}
                                {cell.reason && <i className="reason">{cell.reason}</i>}
                              </span>
                            ))}
                          </td>
                          <td>
                            {row.status === 'invalid' ? (
                              <span className="bad">不匹配</span>
                            ) : row.hasChange ? (
                              <span className="ok">将修改</span>
                            ) : (
                              <span className="muted">无变化</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {plan && plan.rows.some((row) => row.status === 'invalid') && (
              <div className="invalid-summary">
                <b>不匹配的行不会被写入：</b>
                <ul>
                  {plan.rows
                    .filter((row) => row.status === 'invalid')
                    .map((row) => (
                      <li key={`bad-${row.sourceLine}`}>
                        来源第 {row.sourceLine} 行
                        {row.targetLineNo ? ` → 单据第 ${row.targetLineNo} 行` : ''}：
                        {row.reasons.join('；')}
                      </li>
                    ))}
                </ul>
              </div>
            )}

            {plan?.ok && (
              <div className="change-summary">
                应用后合计：原 {formatQty(analysis.grandBase)} · 当前 {formatQty(analysis.grandNet)}
                {anchorRow
                  ? ` · 落点批次 ${
                      analysis.summaryByBatch.get(anchorRow.batchId)?.code ?? ''
                    }`
                  : ''}
              </div>
            )}
          </div>
        </div>

        <footer className="modal-foot">
          <p className="retain-note">确认前原值保持不变；应用后可用一次撤销整体回退。</p>
          <div className="foot-actions">
            <button
              type="button"
              className="ghost"
              onClick={() => {
                // 回到粘贴区就地修正，不关闭面板也不改动单据。
                textRef.current?.focus();
                textRef.current?.select();
              }}
            >
              返回修正
            </button>
            <button
              type="button"
              className="primary"
              disabled={!canApply}
              onClick={() => onApply(text)}
            >
              应用 {plan?.validCount ?? 0} 行有效数据
              {plan && plan.invalidCount > 0 ? `（跳过 ${plan.invalidCount} 行）` : ''}
            </button>
          </div>
        </footer>
      </section>
    </div>
  );
}

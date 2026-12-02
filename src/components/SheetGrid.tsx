import { useEffect, useMemo, useRef, type ReactNode } from 'react';
import {
  COLUMNS,
  type ColumnKey,
  type SheetRow,
  type SheetState,
  type SheetTemplate,
} from '../types';
import {
  analyze,
  batchCode,
  batchContiguity,
  displayValue,
  formatQty,
  visibleRows,
} from '../model';

export type EditMode = 'typing' | 'prefill' | 'compose';

export interface EditingCell {
  rowId: string;
  column: ColumnKey;
  /** 直接键入时的首字符；prefill 为空。 */
  initial: string;
  mode: EditMode;
  error?: string;
}

type Move = 'down' | 'right' | 'left' | 'up' | null;

interface SheetGridProps {
  sheet: SheetState;
  template: SheetTemplate;
  editing: EditingCell | null;
  onSelect: (rowId: string, column: ColumnKey) => void;
  onBeginEdit: (rowId: string, column: ColumnKey, mode: EditMode, initial?: string) => void;
  onCommitEdit: (rowId: string, column: ColumnKey, raw: string, move: Move) => void;
  onCancelEdit: () => void;
  onOpenCorrection: (batchId: string) => void;
}

const GROUP_TINTS = ['g0', 'g1', 'g2', 'g3', 'g4', 'g5'];

export function batchTint(template: SheetTemplate, batchId: string): string {
  const index = template.batches.findIndex((batch) => batch.id === batchId);
  return GROUP_TINTS[(index >= 0 ? index : 0) % GROUP_TINTS.length];
}

export function SheetGrid({
  sheet,
  template,
  editing,
  onSelect,
  onBeginEdit,
  onCommitEdit,
  onCancelEdit,
  onOpenCorrection,
}: SheetGridProps) {
  const analysis = useMemo(() => analyze(sheet, template), [sheet, template]);
  const rows = useMemo(() => visibleRows(sheet, template), [sheet, template]);
  const start = (sheet.page - 1) * sheet.pageSize;
  const pageRows = useMemo(
    () => rows.slice(start, start + sheet.pageSize),
    [rows, start, sheet.pageSize],
  );
  const runs = useMemo(() => splitRuns(pageRows, template), [pageRows, template]);

  // 按单据行号检查批次连续性：同一批次断开 = 批次错行。
  const contiguity = useMemo(() => batchContiguity(sheet.rows), [sheet.rows]);

  const selectedId = sheet.selection?.rowId ?? null;
  const selectedColumn = sheet.selection?.column ?? null;
  const selectedIndex = sheet.selection
    ? rows.findIndex((row) => row.id === sheet.selection?.rowId)
    : -1;
  const activeLabel =
    selectedId && selectedColumn
      ? `当前选中：单据第 ${
          rows.find((row) => row.id === selectedId)?.lineNo ?? '?'
        } 行，${columnLabel(selectedColumn)}列${
          selectedIndex >= 0 ? `，全单第 ${selectedIndex + 1} 行` : ''
        }`
      : '未选中单元格';

  const batchRowCount = (batchId: string) =>
    rows.filter((row) => row.batchId === batchId).length;

  return (
    <div
      className="grid-scroll"
      role="grid"
      aria-rowcount={rows.length}
      aria-colcount={COLUMNS.length}
      aria-label="交接单明细"
    >
      <table className="sheet-table">
        <colgroup>
          {COLUMNS.map((column) => (
            <col key={column.key} style={{ width: column.width }} />
          ))}
        </colgroup>
        <thead>
          <tr>
            {COLUMNS.map((column) => (
              <th
                key={column.key}
                scope="col"
                className={`head-cell col-${column.key}${column.editable ? '' : ' readonly'}`}
                title={column.hint}
              >
                <span>{column.label}</span>
                <small>{column.editable ? '可录入' : '只读'}</small>
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {runs.map((run) => {
            const summary = analysis.summaryByBatch.get(run.batchId);
            const batch = template.batches.find((item) => item.id === run.batchId);
            const tint = batchTint(template, run.batchId);
            const isFragmented = contiguity.fragmented.has(run.batchId);
            const runCount = contiguity.runCount.get(run.batchId) ?? 1;
            const runLabel = contiguity.runLabels.get(`${run.batchId}@${run.rows[0].id}`);
            const isPartial = run.rows.length !== batchRowCount(run.batchId);
            const spanStart = run.rows[0].lineNo;
            const spanEnd = run.rows[run.rows.length - 1].lineNo;

            return (
              <FragmentGroup key={`${run.batchId}-${run.rows[0].id}`}>
                <tr className={`group-row ${tint}`}>
                  <th className="group-band" scope="rowgroup" colSpan={COLUMNS.length}>
                    <button
                      type="button"
                      className="group-main"
                      onClick={() => onOpenCorrection(run.batchId)}
                      title="点击为本批次登记更正"
                    >
                      <span className="group-code">批次 {run.code}</span>
                      <span className="group-customer">{batch?.customer ?? ''}</span>
                      <span className="group-meta">
                        {isPartial
                          ? `本页 ${run.rows.length} 行 / 整批 ${batchRowCount(run.batchId)} 行`
                          : `${run.rows.length} 行`}
                        {spanStart !== spanEnd ? ` · 行 ${spanStart}–${spanEnd}` : ` · 行 ${spanStart}`}
                      </span>
                      {summary && (
                        <span className="group-sum">
                          原 {formatQty(summary.baseQty)} · 差额 {formatQty(summary.deltaQty)} · 合计{' '}
                          <b className={summary.netQty < 0 ? 'neg' : ''}>
                            {formatQty(summary.netQty)}
                          </b>
                        </span>
                      )}
                      {summary && summary.corrections.length > 0 && (
                        <span className="group-corrections">{summary.corrections.length} 条更正</span>
                      )}
                      {isFragmented && (
                        <span className="group-warn">
                          {runLabel ? `批次错行：本段 ${runLabel}` : '批次错行'}，本批被打断成{' '}
                          {runCount} 段，请核对
                        </span>
                      )}
                    </button>
                  </th>
                </tr>
                {run.rows.map((row, index) => {
                  const effective = analysis.effectiveById.get(row.id) ?? row;
                  const isSelectedRow = row.id === selectedId;
                  const corrected = analysis.correctedRowIds.has(row.id);
                  const negative = row.qty < 0 || (summary?.netQty ?? 0) < 0;
                  const misplaced = contiguity.misplacedRows.has(row.id);
                  return (
                    <tr
                      key={row.id}
                      id={`row-${row.id}`}
                      className={[
                        'sheet-row',
                        tint,
                        isSelectedRow ? 'selected-row' : '',
                        corrected ? 'corrected-row' : '',
                        negative ? 'negative-row' : '',
                        misplaced ? 'misplaced-row' : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      aria-selected={isSelectedRow}
                    >
                      {COLUMNS.map((column) => {
                        const isSelectedCell = isSelectedRow && selectedColumn === column.key;
                        const isEditingCell =
                          editing?.rowId === row.id && editing.column === column.key;
                        const value = displayValue(effective, column.key, template);
                        return (
                          <td
                            key={column.key}
                            id={cellId(row.id, column.key)}
                            role="gridcell"
                            aria-selected={isSelectedCell}
                            data-testid={`cell-${row.lineNo}-${column.key}`}
                            className={[
                              'sheet-cell',
                              `col-${column.key}`,
                              column.editable ? 'editable' : 'readonly',
                              isSelectedCell ? 'selected' : '',
                              isEditingCell ? 'editing' : '',
                              column.key === 'qty' ? 'num' : '',
                              column.key === 'qty' && Number(effective.qty) < 0 ? 'neg' : '',
                            ]
                              .filter(Boolean)
                              .join(' ')}
                            onClick={() => onSelect(row.id, column.key)}
                            onDoubleClick={() => {
                              if (column.editable) onBeginEdit(row.id, column.key, 'prefill');
                            }}
                          >
                            <CellContent
                              column={column.key}
                              value={value}
                              firstOfRun={index === 0}
                              corrected={column.editable && corrected}
                            />
                            {isSelectedCell && (
                              <ActiveCellInput
                                row={row}
                                column={column.key}
                                value={value}
                                editable={column.editable}
                                editing={Boolean(isEditingCell)}
                                editingState={isEditingCell ? editing : null}
                                onSelect={onSelect}
                                onBeginEdit={onBeginEdit}
                                onCommit={(raw, move) => onCommitEdit(row.id, column.key, raw, move)}
                                onCancel={onCancelEdit}
                              />
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </FragmentGroup>
            );
          })}
        </tbody>
      </table>
      {rows.length === 0 && (
        <p className="empty-note">当前筛选没有可见行。清空筛选后可继续录入。</p>
      )}
      <span className="sr-only" aria-live="polite">
        {activeLabel}
      </span>
    </div>
  );
}

function FragmentGroup({ children }: { children: ReactNode }) {
  return <>{children}</>;
}

function CellContent({
  column,
  value,
  firstOfRun,
  corrected,
}: {
  column: ColumnKey;
  value: string;
  firstOfRun: boolean;
  corrected: boolean;
}) {
  if (column === 'lineNo') return <span className="line-no">{value}</span>;
  if (column === 'batch') {
    return (
      <span className="batch-chip">
        {value}
        {firstOfRun && (
          <i className="anchor" aria-hidden>
            ◂
          </i>
        )}
      </span>
    );
  }
  if (column === 'qty') {
    return <span className="qty">{formatQty(Number(value))}</span>;
  }
  if (column === 'remark') {
    return (
      <span className="remark" title={value}>
        {value || <i className="muted">—</i>}
      </span>
    );
  }
  return (
    <span className="select-value">
      {value || <i className="muted">—</i>}
      {corrected && column === 'paper' && <span className="corr-dot" title="字段被更正覆盖" />}
    </span>
  );
}

/**
 * 选中格常驻的输入框：未编辑时透明，负责接收键盘与输入法组合；
 * 一有输入就切换成可见编辑器，保证中文输入与直接键入都不丢字符。
 */
function ActiveCellInput({
  row,
  column,
  value,
  editable,
  editing,
  editingState,
  onSelect,
  onBeginEdit,
  onCommit,
  onCancel,
}: {
  row: SheetRow;
  column: ColumnKey;
  value: string;
  editable: boolean;
  editing: boolean;
  editingState: EditingCell | null;
  onSelect: (rowId: string, column: ColumnKey) => void;
  onBeginEdit: (rowId: string, column: ColumnKey, mode: EditMode, initial?: string) => void;
  onCommit: (raw: string, move: Move) => void;
  onCancel: () => void;
}) {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const committedRef = useRef(false);
  const listId = `list-${column}`;
  const error = editingState?.error;

  useEffect(() => {
    const input = inputRef.current;
    if (!input) return;
    if (editing && editingState) {
      if (editingState.mode === 'compose') {
        // 输入法正在组合，不打断组合过程。
        input.focus();
        return;
      }
      if (editingState.mode === 'prefill') {
        input.value = value;
        input.focus();
        input.select();
      } else {
        input.value = editingState.initial;
        input.focus();
        const end = editingState.initial.length;
        input.setSelectionRange(end, end);
      }
    } else {
      input.value = '';
      input.focus();
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing, editingState?.mode, editingState?.initial, value, row.id, column]);

  // 校验失败时把焦点拉回编辑器，用户改完可直接再提交。
  useEffect(() => {
    if (error) inputRef.current?.focus();
  }, [error]);

  const finish = (move: Move) => {
    if (committedRef.current) return;
    committedRef.current = true;
    onCommit(inputRef.current?.value ?? '', move);
  };

  useEffect(() => {
    if (!editing) committedRef.current = false;
  }, [editing]);

  return (
    <span className={`cell-input-wrap ${editing ? 'editing' : 'capture'}`}>
      <input
        ref={inputRef}
        className="cell-input"
        aria-label={`第 ${row.lineNo} 行 ${columnLabel(column)}`}
        aria-invalid={error ? true : undefined}
        inputMode={column === 'qty' ? 'numeric' : 'text'}
        list={editing && column !== 'qty' ? listId : undefined}
        autoComplete="off"
        spellCheck={false}
        onCompositionStart={() => {
          if (!editing && editable) onBeginEdit(row.id, column, 'compose');
        }}
        onInput={(event) => {
          if (!editable) return;
          if (!editing) {
            onBeginEdit(row.id, column, 'typing', event.currentTarget.value);
          }
        }}
        onKeyDown={(event) => {
          if (!editing) return; // 未编辑时按键冒泡给网格容器统一处理
          const key = event.key;
          if (key === 'Enter') {
            event.preventDefault();
            finish(event.shiftKey ? 'up' : 'down');
          } else if (key === 'Tab') {
            event.preventDefault();
            finish(event.shiftKey ? 'left' : 'right');
          } else if (key === 'Escape') {
            event.preventDefault();
            committedRef.current = true;
            onCancel();
          } else if (key === 'ArrowDown' && event.altKey) {
            event.preventDefault();
            finish('down');
          } else if (key === 'ArrowUp' && event.altKey) {
            event.preventDefault();
            finish('up');
          }
        }}
        onBlur={() => {
          if (editing) finish(null);
        }}
        onClick={(event) => {
          event.stopPropagation();
          onSelect(row.id, column);
        }}
        onDoubleClick={(event) => {
          event.stopPropagation();
          if (editable && !editing) onBeginEdit(row.id, column, 'prefill');
        }}
      />
      {editing && column !== 'qty' && <SuggestionList column={column} listId={listId} />}
      {editing &&
        (error ? (
          <span className="editor-error" role="alert">
            {error}
          </span>
        ) : (
          <span className="editor-hint">
            {column === 'qty'
              ? '整数 · Enter 下移 · Tab 右移 · Esc 取消'
              : 'Enter 下移 · Tab 右移 · Esc 取消'}
          </span>
        ))}
    </span>
  );
}

function SuggestionList({ column, listId }: { column: ColumnKey; listId: string }) {
  const values =
    column === 'paper'
      ? ['胶版纸 80g', '铜版纸 128g', '哑粉纸 157g', '白卡纸 250g', '新闻纸 45g']
      : column === 'spec'
        ? ['787×1092', '889×1194', '880×1230', '700×1000']
        : column === 'color'
          ? ['单黑', '双色', '四色', '四色+专金', '五色']
          : [];
  return (
    <datalist id={listId}>
      {values.map((value) => (
        <option key={value} value={value} />
      ))}
    </datalist>
  );
}

function columnLabel(column: ColumnKey): string {
  return COLUMNS.find((item) => item.key === column)?.label ?? column;
}

export function cellId(rowId: string, column: ColumnKey): string {
  return `cell-${rowId}-${column}`;
}

interface Run {
  batchId: string;
  code: string;
  rows: SheetRow[];
}

/** 当前页里连续同批次的行段；跨页时同一批次会出现多段。 */
function splitRuns(pageRows: SheetRow[], template: SheetTemplate): Run[] {
  const runs: Run[] = [];
  let current: Run | null = null;
  for (const row of pageRows) {
    if (!current || current.batchId !== row.batchId) {
      current = { batchId: row.batchId, code: batchCode(template, row.batchId), rows: [] };
      runs.push(current);
    }
    current.rows.push(row);
  }
  return runs;
}

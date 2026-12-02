import { useMemo, useRef } from 'react';
import type { AppState } from '../store';
import { pageInfo } from '../store';
import { analyze, formatQty, visibleRows } from '../model';
import { COLUMNS, type SortKey } from '../types';
import { TEMPLATES } from '../data/templates';
import { PAGE_SIZES } from '../model';

interface ToolbarProps {
  state: AppState;
  onSort: (sort: SortKey) => void;
  onFilter: (patch: Partial<AppState['sheet']['filter']>) => void;
  onPage: (page: number) => void;
  onPageSize: (size: number) => void;
  onUndo: () => void;
  onRedo: () => void;
  onPaste: () => void;
  onCorrection: () => void;
  onLoadTemplate: (id: string) => void;
  onReset: () => void;
  canUndo: boolean;
  canRedo: boolean;
  undoLabel: string | null;
  redoLabel: string | null;
  savedAt: string | null;
  onExportDraft: () => void;
  onImportDraft: (text: string) => void;
}

const SORT_OPTIONS: { value: SortKey; label: string }[] = [
  { value: 'sheet', label: '单据顺序' },
  { value: 'batch', label: '按批次' },
  { value: 'job', label: '按印件' },
  { value: 'qtyDesc', label: '数量降序' },
  { value: 'qtyAsc', label: '数量升序' },
];

export function Toolbar({
  state,
  onSort,
  onFilter,
  onPage,
  onPageSize,
  onUndo,
  onRedo,
  onPaste,
  onCorrection,
  onLoadTemplate,
  onReset,
  canUndo,
  canRedo,
  undoLabel,
  redoLabel,
  savedAt,
  onExportDraft,
  onImportDraft,
}: ToolbarProps) {
  const draftInputRef = useRef<HTMLInputElement | null>(null);
  const { sheet, template } = state;
  const analysis = useMemo(() => analyze(sheet, template), [sheet, template]);
  const rows = useMemo(() => visibleRows(sheet, template), [sheet, template]);
  const info = pageInfo(state);
  const pageStart = rows.length === 0 ? 0 : (info.page - 1) * sheet.pageSize + 1;
  const pageEnd = Math.min(rows.length, info.page * sheet.pageSize);
  const selection = sheet.selection;
  const selectedRow = rows.find((row) => row.id === selection?.rowId);
  const selectedBatch = selectedRow
    ? template.batches.find((batch) => batch.id === selectedRow.batchId)
    : null;

  return (
    <div className="toolbar">
      <div className="toolbar-row toolbar-top">
        <div className="sheet-identity">
          <label className="template-picker">
            <span>模板</span>
            <select
              value={template.id}
              onChange={(event) => onLoadTemplate(event.target.value)}
              aria-label="选择单据模板"
            >
              {TEMPLATES.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.title}
                </option>
              ))}
            </select>
          </label>
          <div className="identity-text">
            <b>{template.sheetNo}</b>
            <span>
              {template.sheetDate} · {template.company}
            </span>
          </div>
          <button type="button" className="ghost tiny" onClick={onReset}>
            重置本单
          </button>
        </div>

        <div className="toolbar-actions">
          <button type="button" className="secondary" onClick={onPaste} title="Ctrl/Cmd + V">
            粘贴数据
          </button>
          <button
            type="button"
            className="secondary"
            onClick={onCorrection}
            disabled={!selectedBatch}
            title="为选中行所属批次登记更正"
          >
            登记更正
          </button>
          <span className="divider" />
          <button
            type="button"
            className="ghost"
            onClick={onUndo}
            disabled={!canUndo}
            title={undoLabel ? `撤销：${undoLabel}` : '没有可撤销的操作'}
          >
            撤销{undoLabel ? ` · ${undoLabel}` : ''}
          </button>
          <button
            type="button"
            className="ghost"
            onClick={onRedo}
            disabled={!canRedo}
            title={redoLabel ? `重做：${redoLabel}` : '没有可重做的操作'}
          >
            重做
          </button>
        </div>
      </div>

      <div className="toolbar-row toolbar-filters">
        <label className="filter-field">
          <span>排序</span>
          <select value={sheet.sort} onChange={(event) => onSort(event.target.value as SortKey)}>
            {SORT_OPTIONS.map((option) => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field">
          <span>批次</span>
          <select
            value={sheet.filter.batchId}
            onChange={(event) => onFilter({ batchId: event.target.value })}
          >
            <option value="all">全部批次</option>
            {template.batches.map((batch) => (
              <option key={batch.id} value={batch.id}>
                {batch.code} · {batch.customer}
              </option>
            ))}
          </select>
        </label>
        <label className="filter-field search">
          <span>搜索</span>
          <input
            type="search"
            value={sheet.filter.text}
            placeholder="印件 / 纸张 / 备注 / 批次"
            onChange={(event) => onFilter({ text: event.target.value })}
          />
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={sheet.filter.onlyCorrected}
            onChange={(event) => onFilter({ onlyCorrected: event.target.checked })}
          />
          <span>仅更正行</span>
        </label>
        <label className="check">
          <input
            type="checkbox"
            checked={sheet.filter.onlyNegative}
            onChange={(event) => onFilter({ onlyNegative: event.target.checked })}
          />
          <span>仅负数批次</span>
        </label>
        <span className="filter-summary">
          {rows.length} / {sheet.rows.length} 行可见
          {analysis.negatives.length > 0 && (
            <b className="bad"> · {analysis.negatives.length} 处负数</b>
          )}
        </span>
        <div className="draft-file">
          <span>草稿文件</span>
          <button
            type="button"
            className="ghost tiny"
            onClick={onExportDraft}
            title="把当前修改与更正存成 JSON，可换机器继续"
          >
            导出 JSON
          </button>
          <button
            type="button"
            className="ghost tiny"
            onClick={() => draftInputRef.current?.click()}
            title="导入之前导出的草稿 JSON"
          >
            导入
          </button>
          <input
            ref={draftInputRef}
            type="file"
            accept="application/json,.json"
            hidden
            aria-label="选择草稿 JSON 文件"
            onChange={async (event) => {
              const file = event.target.files?.[0];
              event.target.value = '';
              if (!file) return;
              const text = await file.text();
              onImportDraft(text);
            }}
          />
        </div>
      </div>

      <div className="toolbar-row toolbar-status">
        <div className="pager">
          <button
            type="button"
            className="ghost tiny"
            onClick={() => onPage(info.page - 1)}
            disabled={info.page <= 1}
            aria-label="上一页"
          >
            ‹ 上一页
          </button>
          <span className="page-label" aria-live="polite">
            第 <b>{info.page}</b> / {info.total} 页
            <small>
              {pageStart}–{pageEnd} / {rows.length}
            </small>
          </span>
          <button
            type="button"
            className="ghost tiny"
            onClick={() => onPage(info.page + 1)}
            disabled={info.page >= info.total}
            aria-label="下一页"
          >
            下一页 ›
          </button>
          <label className="page-size">
            <span>每页</span>
            <select
              value={sheet.pageSize}
              onChange={(event) => onPageSize(Number(event.target.value))}
            >
              {PAGE_SIZES.map((size) => (
                <option key={size} value={size}>
                  {size}
                </option>
              ))}
            </select>
          </label>
        </div>

        <div className="selection-readout">
          {selection && selectedRow ? (
            <>
              <span className="sel-batch">{selectedBatch?.code}</span>
              <span className="sel-line">行 {selectedRow.lineNo}</span>
              <span className="sel-cell">{COLUMNS.find((column) => column.key === selection.column)?.label ?? selection.column}</span>
            </>
          ) : (
            <span className="muted">未选中</span>
          )}
        </div>

        <div className="status-right">
          <span className="totals-mini">
            原 {formatQty(analysis.grandBase)} · 差额 {formatQty(analysis.grandDelta)} · 合计{' '}
            <b className={analysis.grandNet < 0 ? 'neg' : ''}>{formatQty(analysis.grandNet)}</b>
          </span>
          <span className={`save-state ${savedAt ? 'saved' : ''}`}>
            {savedAt ? `草稿已存 ${formatClock(savedAt)}` : '草稿未保存'}
          </span>
        </div>
      </div>
    </div>
  );
}

function formatClock(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return iso;
  return new Intl.DateTimeFormat('zh-CN', {
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
  }).format(date);
}

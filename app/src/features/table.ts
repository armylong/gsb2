/**
 * 凭证表格渲染与排序表头状态（纯 DOM，无 innerHTML）。
 */

import {
  STATUS_LABELS,
  STATUS_BADGE_CLASS,
  type SortDirection,
  type SortKey,
  type VoucherRecord,
} from '../../../shared/vouchers';
import { h } from '../lib/dom.js';

const SORT_KEYS: readonly SortKey[] = [
  'voucherNo',
  'borrower',
  'archiveCode',
  'archiveTitle',
  'borrowDate',
  'dueDate',
  'status',
];

export function buildRow(record: VoucherRecord): HTMLTableRowElement {
  const statusBadge = h(
    'span',
    { class: `badge ${STATUS_BADGE_CLASS[record.status]}`, dataset: { testid: 'status-badge' } },
    [STATUS_LABELS[record.status]],
  );

  return h('tr', { dataset: { voucherNo: record.voucherNo, status: record.status }, testid: 'voucher-row' }, [
    h('td', { class: 'cell-voucher' }, [record.voucherNo]),
    h('td', {}, [record.borrower, h('span', { class: 'cell-sub' }, [record.department])]),
    h('td', { class: 'cell-voucher' }, [record.archiveCode]),
    h('td', { class: 'cell-title' }, [
      record.archiveTitle,
      h('span', { class: 'cell-sub' }, [`${record.category} · 管理员 ${record.keeper}`]),
    ]),
    h('td', { class: 'cell-date' }, [record.borrowDate]),
    h('td', { class: 'cell-date' }, [record.dueDate]),
    h('td', {}, [statusBadge]),
  ]);
}

export function renderRows(tbody: HTMLElement, rows: readonly VoucherRecord[]): void {
  tbody.replaceChildren(...rows.map(buildRow));
}

/** 同步所有可排序表头的箭头与 aria-sort 状态。 */
export function syncSortIndicators(activeKey: SortKey, direction: SortDirection): void {
  const headers = document.querySelectorAll<HTMLTableCellElement>('th.sortable[data-sort]');
  headers.forEach((th) => {
    const key = th.dataset.sort as SortKey;
    const indicator = th.querySelector<HTMLSpanElement>('.sort-indicator');
    if (key !== activeKey) {
      th.setAttribute('aria-sort', 'none');
      if (indicator) indicator.textContent = '↕';
      return;
    }
    th.setAttribute('aria-sort', direction === 'asc' ? 'ascending' : 'descending');
    if (indicator) indicator.textContent = direction === 'asc' ? '▲' : '▼';
  });
}

export function isSortKey(value: string | undefined): value is SortKey {
  return !!value && (SORT_KEYS as readonly string[]).includes(value);
}

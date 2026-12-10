/**
 * 统计看板（异步按需 chunk：chunks/stats.js）。
 * 首次切换到「统计看板」标签时由 main.ts 动态 import，验证异步按需模块加载。
 * 全部 DOM 经 h()/textContent 构造。
 */

import { VOUCHERS, STATUS_LABELS, type VoucherStatus } from '../../../shared/vouchers';
import { h } from '../lib/dom';

export const STATS_CHUNK_MARKER = 'stats-chunk-loaded';

function countBy<T>(items: readonly T[], key: (item: T) => string): Map<string, number> {
  const map = new Map<string, number>();
  for (const item of items) {
    const k = key(item);
    map.set(k, (map.get(k) ?? 0) + 1);
  }
  return map;
}

function barBlock(title: string, entries: Array<[string, number]>, total: number): HTMLElement {
  const rows = entries.map(([label, n]) => {
    const fill = h('div', { class: 'bar-fill' });
    // 宽度由已授权外部脚本经 CSSOM（element.style.width）设置：这不是 HTML style=""
    // 属性或 <style> 块，严格 style-src 'self' 不拦截脚本发起的 CSSOM 变更，也不产生违规报告。
    fill.style.width = `${Math.round((n / Math.max(total, 1)) * 100)}%`;
    return h('div', { class: 'bar-row' }, [
      h('span', { class: 'bar-label', text: label }),
      h('div', { class: 'bar-track' }, [fill]),
      h('span', { class: 'bar-value', text: String(n) }),
    ]);
  });
  return h('div', { class: 'stats-block' }, [h('h3', { text: title }), ...rows]);
}

export function renderStats(mount: HTMLElement): void {
  const statusCounts = countBy(VOUCHERS, (r) => r.status as VoucherStatus);
  const categoryCounts = countBy(VOUCHERS, (r) => r.category);
  const monthCounts = countBy(VOUCHERS, (r) => r.borrowDate.slice(0, 7));
  const borrowerCounts = countBy(VOUCHERS, (r) => r.borrower);
  const topBorrowers = [...borrowerCounts.entries()].sort((a, b) => b[1] - a[1]).slice(0, 6);

  const statusCards: Array<{ label: string; value: number; note: string }> = [
    { label: STATUS_LABELS.borrowing, value: statusCounts.get('borrowing') ?? 0, note: '尚未归还' },
    { label: STATUS_LABELS.returned, value: statusCounts.get('returned') ?? 0, note: '已完成归还' },
    { label: STATUS_LABELS.overdue, value: statusCounts.get('overdue') ?? 0, note: '超过应还日期' },
    { label: '凭证总量', value: VOUCHERS.length, note: '当前模拟数据集' },
  ];

  const cards = h(
    'div',
    { class: 'stats-grid', dataset: { testid: 'stats-cards' } },
    statusCards.map((c) =>
      h('div', { class: 'stat-card' }, [
        h('div', { class: 'stat-label', text: c.label }),
        h('div', { class: 'stat-value', dataset: { testid: 'stat-value' }, text: String(c.value) }),
        h('div', { class: 'stat-note', text: c.note }),
      ]),
    ),
  );

  const statusBars = barBlock(
    '按状态分布',
    (['borrowing', 'returned', 'overdue'] as VoucherStatus[]).map((s) => [
      STATUS_LABELS[s],
      statusCounts.get(s) ?? 0,
    ]),
    VOUCHERS.length,
  );
  const categoryBars = barBlock('按档案门类分布', [...categoryCounts.entries()].sort((a, b) => b[1] - a[1]), VOUCHERS.length);
  const monthBars = barBlock(
    '按借阅月份分布',
    [...monthCounts.entries()].sort((a, b) => a[0].localeCompare(b[0])),
    VOUCHERS.length,
  );
  const borrowerBars = barBlock('高频借阅人 TOP6', topBorrowers, topBorrowers[0]?.[1] ?? 1);

  const chunkTag = h('span', {
    class: 'chunk-tag',
    dataset: { testid: 'stats-chunk-tag' },
    text: `动态 chunk 已加载 · ${STATS_CHUNK_MARKER}`,
  });

  mount.replaceChildren(
    h('div', { class: 'stats-header' }, [h('h2', { text: '借阅统计看板' }), chunkTag]),
    cards,
    h(
      'div',
      { class: 'stats-bars', dataset: { testid: 'stats-bars' } },
      [statusBars, categoryBars, monthBars, borrowerBars],
    ),
  );

  // 供 E2E / 控制台确认按需模块确实执行。
  (window as unknown as Record<string, boolean>)[STATS_CHUNK_MARKER] = true;
}

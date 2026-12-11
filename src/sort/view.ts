import type { ScanRegistry } from '../scan/scanner';

function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  node.append(...children);
  return node;
}

/** 普通班组视图：当前班次的回执流。只依赖本地 ScanRegistry，无任何网络请求。 */
export class SortView {
  readonly root: HTMLElement;
  private list: HTMLElement;
  private summary: HTMLElement;
  private registry: ScanRegistry;
  private timer: number;

  constructor(registry: ScanRegistry) {
    this.registry = registry;
    this.root = h('div', { class: 'sort-view' });
    this.summary = h('div', { class: 'sort-summary' });
    this.list = h('div', { class: 'receipt-list', role: 'log', 'aria-label': '回执列表' });
    this.root.append(
      h('h2', {}, '分拣回执 · 当前班次'),
      this.summary,
      h('p', { class: 'hint' }, '箱号规则：2 位字母 + 6~12 位数字，例如 BX100234。支持扫码枪回车连输，也支持一次粘贴多个箱号。'),
      this.list,
    );
    this.refresh();
    // 每秒刷新一次统计；回执本身在提交时立即上屏，不等定时器
    this.timer = window.setInterval(() => this.refresh(), 1000);
  }

  refresh(): void {
    const s = this.registry.active;
    const p95 = s.tracker.percentile(95);
    const max = s.tracker.max();
    this.summary.textContent =
      `班次 ${s.shiftId} · 已扫 ${s.acceptedCount + s.rejectedCount} 件` +
      `（通过 ${s.acceptedCount} / 拒收 ${s.rejectedCount}）· ` +
      `录入→可见 P95 ${p95 === null ? '—' : p95.toFixed(1) + ' ms'}` +
      `（样本 ${s.tracker.count}，最大 ${max === null ? '—' : max.toFixed(1) + ' ms'}）`;

    const receipts = [...s.list()].reverse();
    this.list.replaceChildren();
    for (const r of receipts) {
      const row = h('div', { class: `receipt-row ${r.accepted ? 'ok' : 'bad'}` },
        h('span', { class: 'seq' }, `#${r.seq}`),
        h('span', { class: 'box' }, r.boxId),
        h('span', { class: 'chute' }, r.accepted ? `滑槽 ${r.chute}` : '拒收'),
        h('span', { class: 'reason' }, r.reason ?? ''),
        h('span', { class: 'time' }, new Date(r.at).toLocaleTimeString('zh-CN', { hour12: false })),
      );
      this.list.append(row);
    }
  }

  dispose(): void {
    clearInterval(this.timer);
  }
}

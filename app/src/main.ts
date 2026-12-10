/**
 * 档案室借阅凭证 · 合规重构版主入口。
 *
 * 架构要点（对应严格 CSP）：
 *  - 本文件是外部 ES Module（<script type="module" src="./assets/main.js">），无内联脚本；
 *  - 查询 / 排序 / 渲染为静态主包逻辑，全部使用安全 DOM API；
 *  - 导出器、统计看板、注入演练实验室均为动态 import 的独立 chunk（真实按需加载）；
 *  - 打印版式仅切换 body[data-print-layout] 与 class，打印调用 window.print()；
 *  - 不使用 eval / new Function / 字符串定时器 / 内联事件 / 内联样式属性。
 */

import {
  VOUCHERS,
  DEFAULT_QUERY,
  queryVouchers,
  type QueryState,
  type SortKey,
} from '../../shared/vouchers';
import { h } from './lib/dom';
import { renderRows, syncSortIndicators, isSortKey } from './features/table';

const $ = <T extends HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`缺少必需元素: ${selector}`);
  return node;
};

const searchInput = $<HTMLInputElement>('[data-testid="search-input"]');
const statusFilter = $<HTMLSelectElement>('[data-testid="status-filter"]');
const queryBtn = $<HTMLButtonElement>('[data-testid="query-btn"]');
const resetBtn = $<HTMLButtonElement>('[data-testid="reset-btn"]');
const tbody = $<HTMLElement>('[data-testid="voucher-tbody"]');
const resultCount = $<HTMLElement>('[data-testid="result-count"]');
const emptyHint = $<HTMLElement>('[data-testid="empty-hint"]');
const exportBtn = $<HTMLButtonElement>('[data-testid="export-btn"]');
const printBtn = $<HTMLButtonElement>('[data-testid="print-btn"]');
const layoutStandardBtn = $<HTMLButtonElement>('[data-testid="layout-standard"]');
const layoutCompactBtn = $<HTMLButtonElement>('[data-testid="layout-compact"]');
const tabVouchers = $<HTMLButtonElement>('[data-testid="tab-vouchers"]');
const tabStats = $<HTMLButtonElement>('[data-testid="tab-stats"]');
const viewVouchers = $<HTMLElement>('#view-vouchers');
const viewStats = $<HTMLElement>('#view-stats');
const statsMount = $<HTMLElement>('[data-testid="stats-mount"]');
const cspBadge = $<HTMLElement>('[data-testid="csp-badge"]');
const labGrid = $<HTMLElement>('[data-testid="lab-grid"]');
const labLog = $<HTMLElement>('[data-testid="lab-log"]');

const state: QueryState = { ...DEFAULT_QUERY };
let currentRows = queryVouchers(VOUCHERS, state);

// ---------------- 轻量 toast（反馈按需模块加载 / 导出结果） ----------------
let toastTimer = 0;
function showToast(message: string, kind: 'info' | 'ok' | 'error' = 'info'): void {
  let toast = document.querySelector<HTMLElement>('[data-testid="app-toast"]');
  if (!toast) {
    toast = h('div', { class: 'toast', dataset: { testid: 'app-toast' }, role: 'status', 'aria-live': 'polite' });
    document.body.appendChild(toast);
  }
  toast.textContent = message;
  toast.className = `toast toast-${kind} is-visible`;
  window.clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast?.classList.remove('is-visible'), 3200);
}

// ---------------- 列表渲染 ----------------
function render(): void {
  currentRows = queryVouchers(VOUCHERS, state);
  renderRows(tbody, currentRows);
  resultCount.replaceChildren(
    h('strong', { text: String(currentRows.length) }),
    document.createTextNode(` / ${VOUCHERS.length} 条凭证`),
  );
  emptyHint.hidden = currentRows.length > 0;
  syncSortIndicators(state.sortKey, state.sortDirection);
}

function applyQueryFromControls(): void {
  state.keyword = searchInput.value;
  state.status = statusFilter.value as QueryState['status'];
  render();
}

queryBtn.addEventListener('click', applyQueryFromControls);
searchInput.addEventListener('keydown', (event) => {
  if (event.key === 'Enter') applyQueryFromControls();
});
statusFilter.addEventListener('change', applyQueryFromControls);

resetBtn.addEventListener('click', () => {
  searchInput.value = '';
  statusFilter.value = 'all';
  state.keyword = '';
  state.status = 'all';
  state.sortKey = DEFAULT_QUERY.sortKey;
  state.sortDirection = DEFAULT_QUERY.sortDirection;
  render();
  searchInput.focus();
});

// ---------------- 排序（表头点击 / 键盘） ----------------
function toggleSort(key: SortKey): void {
  if (state.sortKey === key) {
    state.sortDirection = state.sortDirection === 'asc' ? 'desc' : 'asc';
  } else {
    state.sortKey = key;
    // 日期类默认升序（最早在前），其余也默认升序。
    state.sortDirection = 'asc';
  }
  render();
}

document.querySelectorAll<HTMLTableCellElement>('th.sortable[data-sort]').forEach((th) => {
  const key = th.dataset.sort;
  if (!isSortKey(key)) return;
  th.addEventListener('click', () => toggleSort(key));
  th.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ' ') {
      event.preventDefault();
      toggleSort(key);
    }
  });
});

// ---------------- 视图切换 + 统计看板按需模块 ----------------
let statsLoaded = false;
async function openStatsView(): Promise<void> {
  tabVouchers.classList.remove('is-active');
  tabStats.classList.add('is-active');
  tabVouchers.setAttribute('aria-selected', 'false');
  tabStats.setAttribute('aria-selected', 'true');
  viewVouchers.hidden = true;
  viewStats.hidden = false;

  if (!statsLoaded) {
    statsMount.replaceChildren(h('p', { class: 'loading-hint', text: '正在通过动态 import 加载统计模块 chunks/stats.js …' }));
    try {
      const statsModule = await import('./features/stats');
      statsModule.renderStats(statsMount);
      statsLoaded = true;
      showToast('统计看板 chunk 按需加载完成', 'ok');
    } catch (err) {
      statsMount.replaceChildren(
        h('p', { class: 'loading-hint', text: `统计模块加载失败：${err instanceof Error ? err.message : String(err)}` }),
      );
    }
  }
}

function openVouchersView(): void {
  tabStats.classList.remove('is-active');
  tabVouchers.classList.add('is-active');
  tabStats.setAttribute('aria-selected', 'false');
  tabVouchers.setAttribute('aria-selected', 'true');
  viewStats.hidden = true;
  viewVouchers.hidden = false;
}

tabStats.addEventListener('click', () => void openStatsView());
tabVouchers.addEventListener('click', openVouchersView);

// ---------------- 模板导出（导出器按需 chunk） ----------------
exportBtn.addEventListener('click', async () => {
  exportBtn.disabled = true;
  const originalText = exportBtn.textContent;
  exportBtn.textContent = '模块加载中…';
  try {
    const exporter = await import('./features/exporter');
    exportBtn.textContent = '正在生成 CSV…';
    // 确保导出的是当前查询 + 排序结果。
    const rows = queryVouchers(VOUCHERS, state);
    const result = exporter.exportVoucherCsv(rows);
    showToast(`已导出 ${rows.length} 条凭证模板：${result.fileName}（${result.bytes} 字节）`, 'ok');
  } catch (err) {
    showToast(`导出失败：${err instanceof Error ? err.message : String(err)}`, 'error');
  } finally {
    exportBtn.disabled = false;
    exportBtn.textContent = originalText;
  }
});

// ---------------- 打印版式切换 + 打印 ----------------
function setPrintLayout(layout: 'standard' | 'compact'): void {
  document.body.dataset.printLayout = layout;
  const standardActive = layout === 'standard';
  layoutStandardBtn.classList.toggle('is-active', standardActive);
  layoutCompactBtn.classList.toggle('is-active', !standardActive);
  layoutStandardBtn.setAttribute('aria-pressed', String(standardActive));
  layoutCompactBtn.setAttribute('aria-pressed', String(!standardActive));
}

layoutStandardBtn.addEventListener('click', () => setPrintLayout('standard'));
layoutCompactBtn.addEventListener('click', () => setPrintLayout('compact'));
printBtn.addEventListener('click', () => {
  // 打印样式由 main.css 的 @media print + body[data-print-layout] 控制。
  window.print();
});

// ---------------- CSP 状态徽章（读取服务端实际下发策略） ----------------
async function refreshCspBadge(): Promise<void> {
  try {
    const res = await fetch('/api/csp/policy');
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const policy = (await res.json()) as { header: string; strict: boolean };
    cspBadge.dataset.state = policy.strict ? 'strict' : 'error';
    cspBadge.textContent = policy.strict ? '严格 CSP 生效中（无 unsafe-inline / unsafe-eval）' : 'CSP 策略异常';
    cspBadge.title = policy.header;
  } catch {
    cspBadge.dataset.state = 'error';
    cspBadge.textContent = 'CSP 策略读取失败';
  }
}
void refreshCspBadge();

// ---------------- 注入演练实验室（实验室 chunk 按需加载） ----------------
type LabModule = typeof import('./security/injection-lab');
let labModulePromise: Promise<LabModule> | null = null;
function loadLabModule(): Promise<LabModule> {
  if (!labModulePromise) labModulePromise = import('./security/injection-lab');
  return labModulePromise;
}

labGrid.addEventListener('click', (event) => {
  const target = event.target as HTMLElement;
  const scenarioButton = target.closest<HTMLButtonElement>('[data-lab]');
  const runAllButton = target.closest<HTMLButtonElement>('#lab-run-all');

  if (runAllButton) {
    runAllButton.disabled = true;
    void loadLabModule()
      .then((lab) => lab.runAll(labLog))
      .finally(() => {
        runAllButton.disabled = false;
      });
    return;
  }

  if (scenarioButton?.dataset.lab) {
    const scenario = scenarioButton.dataset.lab;
    scenarioButton.disabled = true;
    void loadLabModule()
      .then((lab) => lab.runScenario(scenario, labLog))
      .finally(() => {
        scenarioButton.disabled = false;
      });
  }
});

// ---------------- 启动渲染 ----------------
render();

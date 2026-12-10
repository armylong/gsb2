/**
 * CSP 违规审计台前端（外部 ES Module，零内联）。
 * 消费本地服务审计 API：汇总卡片、多维筛选、记录表格、处置流转、自动刷新、Markdown 导出链接。
 */

import { CATEGORY_LABELS, CATEGORY_ORDER, type ViolationCategory } from '../../shared/csp-policy';

interface AuditRecordDTO {
  id: string;
  at: string;
  category: ViolationCategory;
  status: 'open' | 'resolved';
  note?: string;
  docUri: string;
  docPath: string;
  directive: string;
  effectiveDirective: string;
  blockedUri: string;
  lineNumber?: number;
  columnNumber?: number;
  scenario?: string;
  scenarioLabel?: string;
  correlation: 'csp-only' | 'probe-linked';
}

interface AuditSummaryDTO {
  total: number;
  open: number;
  resolved: number;
  probeCount: number;
  byCategory: Record<string, number>;
  byDoc: Record<string, number>;
  byDirective: Record<string, number>;
}

const $ = <T extends HTMLElement>(selector: string): T => {
  const node = document.querySelector<T>(selector);
  if (!node) throw new Error(`缺少元素 ${selector}`);
  return node;
};

const tbody = $<HTMLTableSectionElement>('[data-testid="audit-table-body"]');
const docSelect = $<HTMLSelectElement>('[data-testid="audit-filter-doc"]');
const categorySelect = $<HTMLSelectElement>('[data-testid="audit-filter-category"]');
const statusSelect = $<HTMLSelectElement>('[data-testid="audit-filter-status"]');
const refreshBtn = $<HTMLButtonElement>('[data-testid="audit-refresh"]');
const autoRefresh = $<HTMLInputElement>('[data-testid="audit-auto"]');
const countLine = $<HTMLParagraphElement>('[data-testid="audit-count-line"]');

function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return (await res.json()) as T;
}

function formatTime(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('zh-CN', { hour12: false, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });
}

function buildCategoryOptions(): void {
  for (const cat of CATEGORY_ORDER) {
    const opt = el('option', undefined, `${CATEGORY_LABELS[cat]}（${cat}）`);
    opt.value = cat;
    categorySelect.appendChild(opt);
  }
}

function renderSummary(s: AuditSummaryDTO): void {
  $('[data-testid="summary-total"]').textContent = String(s.total);
  $('[data-testid="summary-open"]').textContent = String(s.open);
  $('[data-testid="summary-resolved"]').textContent = String(s.resolved);
  $('[data-testid="summary-probes"]').textContent = String(s.probeCount);

  // 文档筛选选项（保留当前选择）。
  const currentDoc = docSelect.value;
  docSelect.replaceChildren(el('option', undefined, '全部文档'));
  docSelect.querySelector('option')!.value = '';
  for (const [doc, n] of Object.entries(s.byDoc).sort((a, b) => b[1] - a[1])) {
    const opt = el('option', undefined, `${doc}（${n}）`);
    opt.value = doc;
    docSelect.appendChild(opt);
  }
  docSelect.value = currentDoc;
}

function renderRows(items: AuditRecordDTO[]): void {
  tbody.replaceChildren();
  if (items.length === 0) {
    const tr = el('tr');
    const td = el('td', 'audit-loading-row', '当前筛选条件下没有审计记录。');
    td.colSpan = 8;
    tr.appendChild(td);
    tbody.appendChild(tr);
    countLine.textContent = '0 条记录';
    return;
  }

  for (const r of items) {
    const tr = el('tr');
    tr.dataset.recordId = r.id;

    tr.appendChild(el('td', 'cell-time', formatTime(r.at)));
    tr.appendChild(el('td', 'cell-doc', r.docPath || '(unknown)'));

    const catTd = el('td');
    const badge = el('span', `cat-badge cat-${r.category}`, CATEGORY_LABELS[r.category] ?? r.category);
    badge.title = r.category;
    catTd.appendChild(badge);
    tr.appendChild(catTd);

    const dirTd = el('td');
    dirTd.appendChild(el('div', 'mono', r.effectiveDirective || r.directive || '-'));
    if (r.blockedUri) dirTd.appendChild(el('div', 'mono', `blocked: ${r.blockedUri}`));
    tr.appendChild(dirTd);

    tr.appendChild(el('td', 'mono', r.lineNumber ? `${r.lineNumber}:${r.columnNumber ?? ''}` : '-'));
    tr.appendChild(el('td', 'cell-scenario', r.scenarioLabel ?? (r.correlation === 'probe-linked' ? '探针关联' : '—')));

    const statusTd = el('td');
    statusTd.appendChild(
      el('span', `status-pill ${r.status === 'resolved' ? 'status-resolved' : 'status-open'}`, r.status === 'resolved' ? '已处置' : '待处置'),
    );
    tr.appendChild(statusTd);

    const actionTd = el('td');
    const btn = el('button', `link-btn ${r.status === 'resolved' ? 'reopen' : 'resolve'}`, r.status === 'resolved' ? '重新打开' : '标记已处置') as HTMLButtonElement;
    btn.type = 'button';
    btn.dataset.testid = 'resolve-btn';
    btn.dataset.id = r.id;
    btn.dataset.action = r.status === 'resolved' ? 'reopen' : 'resolve';
    actionTd.appendChild(btn);
    tr.appendChild(actionTd);

    tbody.appendChild(tr);
  }
  countLine.textContent = `显示 ${items.length} 条（最多 2000）· 数据来自本地事件流，处置状态实时持久化`;
}

async function loadAll(): Promise<void> {
  try {
    const [summary, records] = await Promise.all([
      fetchJson<AuditSummaryDTO>('/api/csp-reports/summary'),
      fetchJson<{ items: AuditRecordDTO[] }>(
        `/api/csp-reports?${new URLSearchParams({
          doc: docSelect.value,
          category: categorySelect.value,
          status: statusSelect.value,
          limit: '500',
        })}`,
      ),
    ]);
    renderSummary(summary);
    renderRows(records.items);
  } catch (err) {
    tbody.replaceChildren();
    const tr = el('tr');
    const td = el('td', 'audit-loading-row', `审计数据加载失败：${err instanceof Error ? err.message : String(err)}`);
    td.colSpan = 8;
    tr.appendChild(td);
    tbody.appendChild(tr);
  }
}

async function patchStatus(id: string, status: 'open' | 'resolved'): Promise<void> {
  await fetchJson(`/api/csp-reports/${encodeURIComponent(id)}/status`, {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ status, note: status === 'resolved' ? '审计台人工复核处置' : '重新打开' }),
  });
  await loadAll();
}

// 事件委托：处置 / 重新打开
tbody.addEventListener('click', (event) => {
  const btn = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-testid="resolve-btn"]');
  if (!btn || !btn.dataset.id) return;
  const next = btn.dataset.action === 'resolve' ? 'resolved' : 'open';
  btn.disabled = true;
  void patchStatus(btn.dataset.id, next).catch((err) => {
    btn.disabled = false;
    window.alert(`处置失败：${err instanceof Error ? err.message : String(err)}`);
  });
});

for (const sel of [docSelect, categorySelect, statusSelect]) {
  sel.addEventListener('change', () => void loadAll());
}
refreshBtn.addEventListener('click', () => void loadAll());

let timer = 0;
autoRefresh.addEventListener('change', () => {
  window.clearInterval(timer);
  if (autoRefresh.checked) timer = window.setInterval(() => void loadAll(), 5000);
});
timer = window.setInterval(() => void loadAll(), 5000);

buildCategoryOptions();
void loadAll();

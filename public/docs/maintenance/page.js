/* 保养说明页逻辑：时间范围筛选 + 排程条 + 耗材与点检。 */
const $ = (sel) => document.querySelector(sel);
const t0 = performance.now();
// 与安装页一致：记录“加载占位可见”的绝对时间，供实测换算点击→加载态延迟。
document.documentElement.dataset.docShownAt = String(Date.now());
const state = { data: null, period: 'all', ledgerAction: 'all' };

const el = {
  loading: $('#loading-note'),
  timeline: $('#timeline'),
  timelineSub: $('#timeline-sub'),
  strip: $('#timeline-strip'),
  list: $('#timeline-list'),
  cards: $('#cards'),
  consumeGrid: $('#consume-grid'),
  route: $('#route'),
  figures: $('#figures'),
  notesBlock: $('#notes-block'),
  notes: $('#notes'),
  periodBtns: $('#period-btns'),
  ledgerBlock: $('#ledger-block'),
  ledgerFilter: $('#ledger-filter'),
  ledgerBody: $('#ledger-body'),
};

const PERIODS = [
  ['all', '全年'],
  ['monthly', '月度'],
  ['quarterly', '季度'],
];

function inPeriod(task) {
  if (state.period === 'all') return true;
  if (state.period === 'quarterly') return task.interval === '季度';
  return task.interval === '每日' || task.interval === '每周';
}

function renderTimeline() {
  const rows = state.data.tasks.filter(inPeriod);
  el.timelineSub.textContent = `共 ${rows.length} 项任务；含季度耗材更换的周用深色标记。`;
  el.strip.innerHTML = state.data.tasks
    .filter((t) => t.interval === '每日' || t.interval === '每班')
    .slice(0, 52)
    .map((t, i) => {
      const h = 18 + (i % 6) * 9;
      const kind = t.interval === '季度' ? 'quarter' : i % 7 === 0 ? 'mid' : '';
      return `<div class="week-bar ${kind}" style="height:${h}px" title="第 ${t.week} 周"></div>`;
    }).join('');
  el.list.innerHTML = rows.map((t) => `
    <div class="task">
      <span class="task-week">W${t.week}</span>
      <div class="task-body">
        <strong>${t.task}</strong>
        <p>${t.detail}</p>
        <div class="task-meta">
          <span>${t.date}</span>
          <span>${t.minutes} min</span>
          <span>${t.owner}</span>
          <span class="pill ${t.interval === '季度' ? 'quarter' : ''}">${t.interval}</span>
          ${t.result === '顺延' ? '<span class="pill skip">顺延</span>' : ''}
        </div>
      </div>
    </div>`).join('');
}

function renderLedger() {
  const rows = state.data.ledger.filter((r) => state.ledgerAction === 'all' || r.action === state.ledgerAction);
  el.ledgerBody.innerHTML = rows.slice(0, 120).map((r) => `
    <tr>
      <td>${r.batch}</td>
      <td>${r.item}</td>
      <td>${r.code}</td>
      <td>${r.qty}</td>
      <td><span class="pill ${r.action === '领用' ? 'quarter' : ''}">${r.action}</span></td>
      <td>${r.date}</td>
      <td>${r.operator}</td>
      <td>${r.location}</td>
    </tr>`).join('') + (rows.length > 120
    ? `<tr><td colspan="8" class="more-note">仅显示最近 120 条，共 ${rows.length} 条；按动作筛选可缩小范围。</td></tr>` : '');
}

function render(data) {
  state.data = data;
  el.loading.hidden = true;

  el.periodBtns.innerHTML = PERIODS.map(([key, label]) =>
    `<button class="period-btn" type="button" data-period="${key}" aria-pressed="${key === state.period}">${label}</button>`).join('');

  el.consumeGrid.innerHTML = data.consumables.map((c) => `
    <div class="consume">
      <span class="consume-name">${c.name} <span class="pill">${c.code}</span></span>
      <span class="consume-stock">库存 ${c.stock} / 下限 ${c.min}</span>
      <span class="consume-rule">${c.rule} · 寿命 ${c.lifeDays} 天 · ${c.status}</span>
    </div>`).join('');

  el.route.innerHTML = data.inspections.map((p) => `
    <li><strong>${p.order}. ${p.point}</strong> <span>（${p.zone} · ${p.method} · 约 ${p.minutes} min）</span><br>
      <span>判定：${p.criterion}</span></li>`).join('');

  el.notes.innerHTML = data.notes.map((n) => `<li>${n}</li>`).join('');

  el.ledgerFilter.innerHTML = ['all', '入库', '领用'].map((a) =>
    `<button class="period-btn" type="button" data-action="${a}" aria-pressed="${a === state.ledgerAction}">${a === 'all' ? '全部动作' : a}</button>`).join('');
  el.ledgerFilter.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.period-btn');
    if (!btn) return;
    state.ledgerAction = btn.dataset.action;
    for (const b of el.ledgerFilter.querySelectorAll('.period-btn')) b.setAttribute('aria-pressed', String(b === btn));
    renderLedger();
  });
  renderLedger();

  renderTimeline();
  el.timeline.hidden = false;
  el.ledgerBlock.hidden = false;
  el.cards.hidden = false;
  el.figures.hidden = false;
  el.notesBlock.hidden = false;

  el.periodBtns.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.period-btn');
    if (!btn) return;
    state.period = btn.dataset.period;
    for (const b of el.periodBtns.querySelectorAll('.period-btn')) b.setAttribute('aria-pressed', String(b === btn));
    renderTimeline();
  });

  document.documentElement.dataset.readyAt = String(Math.round(performance.now() - t0));
  window.dispatchEvent(new CustomEvent('doc:ready', {
    detail: { doc: 'maintenance', elapsedMs: Math.round(performance.now() - t0) },
  }));
}

function showError(err) {
  el.loading.textContent = `保养数据加载失败：${err.message}。请稍后重试或返回目录。`;
  el.loading.style.borderColor = '#fecaca';
  el.loading.style.background = '#fef2f2';
  el.loading.style.color = '#991b1b';
  document.documentElement.dataset.readyAt = 'error';
  window.dispatchEvent(new CustomEvent('doc:error', {
    detail: { doc: 'maintenance', message: String(err.message || err) },
  }));
}

(async () => {
  try {
    const res = await fetch('/docs/maintenance/data.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    render(await res.json());
  } catch (err) {
    showError(err);
  }
})();

window.__doc = {
  name: 'maintenance',
  ready: () => document.documentElement.dataset.readyAt !== undefined && document.documentElement.dataset.readyAt !== 'error',
  shownAt: () => Number(document.documentElement.dataset.docShownAt || 0),
};

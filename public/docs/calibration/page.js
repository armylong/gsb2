/* 校准说明页逻辑：独立加载 + 量程筛选 + 漂移表。 */
const $ = (sel) => document.querySelector(sel);
const t0 = performance.now();
// 与安装页一致：记录“加载占位可见”的绝对时间，供实测换算点击→加载态延迟。
document.documentElement.dataset.docShownAt = String(Date.now());
const state = { data: null, range: 'all' };

const el = {
  loading: $('#loading-note'),
  summary: $('#summary-grid'),
  board: $('#board'),
  pointsBody: $('#points-body'),
  rangeTabs: $('#range-tabs'),
  standardsBlock: $('#standards-block'),
  stdCards: $('#std-cards'),
  driftBlock: $('#drift-block'),
  driftHead: $('#drift-head'),
  driftBody: $('#drift-body'),
  uncertaintyList: $('#uncertainty-list'),
  decisionRule: $('#decision-rule'),
  notesBlock: $('#notes-block'),
  notes: $('#notes'),
  stampDate: $('#stamp-date'),
  stampVerdict: $('#stamp-verdict'),
  sumStandards: $('#sum-standards'),
  sumPoints: $('#sum-points'),
  sumOut: $('#sum-out'),
  sumU: $('#sum-u'),
};

const pct = (n) => `${n > 0 ? '+' : ''}${n.toFixed(2)}%`;

function renderPoints() {
  const rows = state.data.points.filter((p) => state.range === 'all' || String(p.range) === state.range);
  el.pointsBody.innerHTML = rows.map((p) => `
    <tr>
      <td>${p.id}</td>
      <td>${p.range}</td>
      <td>${p.reference}</td>
      <td>${p.reading}</td>
      <td>${pct(p.errorPct)}</td>
      <td>${p.repeatability}</td>
      <td>${p.temperatureC}</td>
      <td>${p.verdict === '合格' ? '<span class="tag ok">合格</span>' : '<span class="tag bad">超差</span>'}</td>
    </tr>`).join('');
}

function render(data) {
  state.data = data;
  el.loading.hidden = true;

  el.stampDate.textContent = data.meta.updated;
  const out = data.points.filter((p) => p.verdict === '超差').length;
  el.stampVerdict.textContent = out > 0 ? `${out} 个点超差` : '全部合格';
  el.stampVerdict.style.color = out > 0 ? '#b45309' : '#166534';

  el.sumStandards.textContent = `${data.standardLeaks.length} 件`;
  el.sumPoints.textContent = String(data.points.length);
  el.sumOut.textContent = String(out);
  el.sumU.textContent = `±${data.uncertainty.expanded}%`;
  el.summary.hidden = false;

  const ranges = [...new Set(data.points.map((p) => p.range))];
  el.rangeTabs.innerHTML = `<button class="range-tab" type="button" aria-pressed="true" data-range="all">全部量程</button>` +
    ranges.map((r) => `<button class="range-tab" type="button" aria-pressed="false" data-range="${r}">${r}</button>`).join('');

  el.uncertaintyList.innerHTML = data.uncertainty.components.map((c) => `
    <li>
      <span>${c.source}<span class="type">${c.type}</span></span>
      <span>±${c.value}%</span>
    </li>`).join('');
  el.decisionRule.textContent = `${data.uncertainty.decisionRule}（扩展不确定度 ±${data.uncertainty.expanded}%，k = ${data.uncertainty.coverageFactor}）`;

  el.stdCards.innerHTML = data.standardLeaks.map((s) => `
    <div class="std-card">
      <div class="std-id">${s.id}</div>
      <div class="std-nom">${s.nominal} ${s.unit}</div>
      <p class="std-meta">证书 ${s.certificate}<br>有效期至 ${s.validUntil}<br>包含因子 k = ${s.k}</p>
    </div>`).join('');
  el.standardsBlock.hidden = false;

  el.driftHead.innerHTML = `<tr><th>日期</th>${data.drift.references.map((r) => `<th>${r} 偏差 %</th>`).join('')}<th>零点 Pa</th><th>跨度 %</th></tr>`;
  el.driftBody.innerHTML = data.drift.rows.map((row) => `
    <tr>
      <td>${row.date}</td>
      ${data.drift.references.map((r) => `<td>${row[r] > 0 ? '+' : ''}${row[r]}</td>`).join('')}
      <td>${row.zeroDriftPa > 0 ? '+' : ''}${row.zeroDriftPa}</td>
      <td>${row.spanDriftPct > 0 ? '+' : ''}${row.spanDriftPct}</td>
    </tr>`).join('');
  el.driftBlock.hidden = false;

  el.notes.innerHTML = data.notes.map((n) => `<div class="note">${n}</div>`).join('');
  el.notesBlock.hidden = false;

  renderPoints();
  el.board.hidden = false;

  el.rangeTabs.addEventListener('click', (ev) => {
    const btn = ev.target.closest('.range-tab');
    if (!btn) return;
    state.range = btn.dataset.range;
    for (const b of el.rangeTabs.querySelectorAll('.range-tab')) b.setAttribute('aria-pressed', String(b === btn));
    renderPoints();
  });

  document.documentElement.dataset.readyAt = String(Math.round(performance.now() - t0));
  window.dispatchEvent(new CustomEvent('doc:ready', {
    detail: { doc: 'calibration', elapsedMs: Math.round(performance.now() - t0) },
  }));
}

function showError(err) {
  el.loading.textContent = `校准数据加载失败：${err.message}。请稍后重试或返回目录。`;
  el.loading.style.borderColor = '#fecaca';
  el.loading.style.background = '#fef2f2';
  el.loading.style.color = '#991b1b';
  document.documentElement.dataset.readyAt = 'error';
  window.dispatchEvent(new CustomEvent('doc:error', {
    detail: { doc: 'calibration', message: String(err.message || err) },
  }));
}

(async () => {
  try {
    const res = await fetch('/docs/calibration/data.json', { cache: 'no-cache' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    render(await res.json());
  } catch (err) {
    showError(err);
  }
})();

window.__doc = {
  name: 'calibration',
  ready: () => document.documentElement.dataset.readyAt !== undefined && document.documentElement.dataset.readyAt !== 'error',
  shownAt: () => Number(document.documentElement.dataset.docShownAt || 0),
};

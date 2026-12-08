// 尺寸分级区：首屏关键路径，静态 import，窄屏冷开即可用。
import { GRADES } from './grading-data.js';
import { store, FILTERS, setFilter, subscribe } from './store.js';

let root = null;

function renderTable() {
  return GRADES.map(
    (g) => `
    <tr data-grade="${g.grade}">
      <td><span class="grade-dot" style="--tone:${g.tone}"></span><strong>${g.grade}</strong></td>
      <td>${g.min === 0 ? `< ${g.max + 1}` : `${g.min}–${g.max}`} mm</td>
      <td>${g.weight}</td>
      <td class="note">${g.note}</td>
    </tr>`
  ).join('');
}

function syncSelection() {
  root.querySelectorAll('.filter-chip').forEach((chip) => {
    chip.classList.toggle('is-active', chip.dataset.grade === store.filter);
    chip.setAttribute('aria-pressed', String(chip.dataset.grade === store.filter));
  });
  root.querySelectorAll('tbody tr').forEach((tr) => {
    tr.classList.toggle('row-dim', store.filter !== '全部' && tr.dataset.grade !== store.filter);
  });
}

export function mountSizing(host) {
  if (root) {
    host.appendChild(root); // 单例：布局切换时只搬节点，不重建
    return root;
  }
  root = document.createElement('section');
  root.className = 'panel sizing-panel';
  root.setAttribute('aria-label', '尺寸分级');
  root.innerHTML = `
    <header class="panel-head">
      <h2>尺寸分级标准</h2>
      <p class="sub">按果径（mm）划分，筛选条件会同步到例图区</p>
    </header>
    <div class="panel-scroll">
      <div class="chips" role="group" aria-label="按等级筛选">
        ${FILTERS.map(
          (f) =>
            `<button class="filter-chip" data-grade="${f}" aria-pressed="false">${f}</button>`
        ).join('')}
      </div>
      <table class="grade-table">
        <thead><tr><th>等级</th><th>果径</th><th>参考单果重</th><th>说明</th></tr></thead>
        <tbody>${renderTable()}</tbody>
      </table>
    </div>`;
  root.addEventListener('click', (e) => {
    const chip = e.target.closest('.filter-chip');
    if (chip) setFilter(chip.dataset.grade);
  });
  subscribe(syncSelection);
  host.appendChild(root);
  syncSelection();
  return root;
}

export function isSizingMounted() {
  return root !== null;
}

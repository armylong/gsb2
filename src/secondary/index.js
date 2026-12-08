// 二级页路由壳：挂载导入检测与批量复核两个面板，并提供最小导航。
// 单独进入二级页时（不经一级页）也应能工作。
import { mount as mountImport, getState as importState } from './import.js';
import { mount as mountReview, loadRecords, getState as reviewState } from './review.js';
import { h, q } from '../app/dom.js';

// BUOY: secondary-mount
export function mount(root, options = {}) {
  root.innerHTML = '';
  const importPane = h('div', { class: 'panel', id: 'pane-import' });
  const reviewPane = h('div', { class: 'panel', id: 'pane-review' });
  root.append(
    h('h1', {}, ['导入与复核']),
    h('p', { class: 'sub' }, ['二级页 · 导入检测 / 批量复核']),
    h('div', { class: 'route-bar' }, [
      h('button', { type: 'button', class: 'secondary', id: 'tab-import' }, ['导入']),
      h('button', { type: 'button', class: 'secondary', id: 'tab-review' }, ['复核']),
      h('button', { type: 'button', class: 'secondary', id: 'back-entry' }, ['返回录入']),
    ]),
    importPane,
    reviewPane,
  );
  mountImport(importPane);
  mountReview(reviewPane);
  loadSampleIfRequested(options);
  q('#tab-import').addEventListener('click', () => showPane('import'));
  q('#tab-review').addEventListener('click', () => showPane('review'));
  const back = q('#back-entry');
  if (back) {
    back.addEventListener('click', () => {
      if (options.onBack) options.onBack();
    });
  }
  showPane(options.pane ?? 'import');
  window.__secondaryState = () => ({ import: importState(), review: reviewState() });
}

// BUOY: secondary-pane
function showPane(which) {
  const importPane = q('#pane-import');
  const reviewPane = q('#pane-review');
  if (!importPane || !reviewPane) return;
  importPane.style.display = which === 'import' ? '' : 'none';
  reviewPane.style.display = which === 'review' ? '' : 'none';
}

// BUOY: secondary-sample
// 允许 URL 携带 ?sample=review|import 直接进入对应面板，便于单独验证第二入口。
function loadSampleIfRequested(options) {
  if (options.sample === 'review' && options.records) loadRecords(options.records);
  if (options.sample === 'import' && options.csv) {
    const box = q('#import-input');
    if (box) box.value = options.csv;
  }
}


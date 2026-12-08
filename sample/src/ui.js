// ui.js —— 页面共享交互（三种构建都包含；拆包前会被打进 app.js）
// 检修步骤本身使用原生 <details>，即使本文件或 chunk 全部失败，文本仍可逐节展开。

export function initChrome() {
  const steps = Array.from(document.querySelectorAll('details.step'));
  const expandAllBtn = document.getElementById('expand-all');
  const collapseAllBtn = document.getElementById('collapse-all');

  if (expandAllBtn) {
    expandAllBtn.addEventListener('click', () => {
      for (const d of steps) d.open = true;
      if (window.__mark) window.__mark('user:expand-all', { count: steps.length });
    });
  }
  if (collapseAllBtn) {
    collapseAllBtn.addEventListener('click', () => {
      for (const d of steps) d.open = false;
      if (window.__mark) window.__mark('user:collapse-all', { count: steps.length });
    });
  }

  // 记录用户逐节展开（Puppeteer 点击 summary 也会触发 toggle）
  for (const d of steps) {
    d.addEventListener('toggle', () => {
      if (d.open && window.__mark) {
        window.__mark('user:step-expand', { step: d.getAttribute('data-step') });
      }
    });
  }

  if (window.__mark) window.__mark('chrome:ready', { steps: steps.length });
}

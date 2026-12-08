// main.js —— 页面入口（拆包构建中为初始 chunk；拆包前构建由 tools/build.mjs
// 把 @@PARTS_BOOT@@ 标记块整体替换为同步的 initPartsDiagram(partsSlot)，
// 并把 ui.js / parts-diagram.js 拼进同一个 app.js，首帧即终态）。

import { initChrome } from './ui.js';

initChrome();
if (window.__mark) window.__mark('main:boot');

const partsSlot = document.getElementById('parts-slot');

/* @@PARTS_BOOT:START@@ */
function loadPartsModule() {
  // 拆包构建：浏览器在入口执行后才请求独立的 parts-diagram.js（本地服务器可对其加延迟）
  return import('./parts-diagram.js');
}

(async function bootParts() {
  if (window.__mark) window.__mark('parts:request-start');
  try {
    const partsModule = await loadPartsModule();
    if (window.__mark) window.__mark('parts:chunk-resolved');
    partsModule.initPartsDiagram(partsSlot);
  } catch (err) {
    partsSlot.innerHTML =
      '<div class="parts-error" role="alert">零件示意图模块未能加载：' +
      String((err && err.message) || err) + '</div>';
    if (window.__mark) window.__mark('parts:error', { error: String(err && err.message || err) });
  }
})();
/* @@PARTS_BOOT:END@@ */

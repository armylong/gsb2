// 延迟版入口：正文是静态 HTML，本入口体积很小；仅在出现点击/深链/bfcache 恢复等
// 真实需求时，才动态下载交互块 chunk（React + RiskIsland）并注水。
import '../shared/styles.css';

const RISK_HASH = '#sec-risk';
let islandLoading = null;

performance.mark('entry:eval-start');

function loadIsland() {
  if (islandLoading) return islandLoading;
  performance.mark('island:load-start');
  islandLoading = import('./island.jsx')
    .then((mod) => {
      performance.mark('island:load-end');
      return mod.mountIsland();
    })
    .catch((err) => {
      islandLoading = null;
      console.error('交互块加载失败', err);
      throw err;
    });
  return islandLoading;
}

function needsIslandNow() {
  return location.hash === RISK_HASH || (window.__riskQueue || []).length > 0;
}

// 深链首屏即需要交互块
if (needsIslandNow()) {
  loadIsland();
}

// 最早一次点击：排队脚本在捕获时派发 risk:intent；即使 chunk 仍在下载，
// 意图也已在队列里，注水 effect 会兑现且只展开一次
document.addEventListener('risk:intent', () => loadIsland(), { once: false });

window.addEventListener('hashchange', () => {
  if (location.hash === RISK_HASH) loadIsland();
});

// bfcache 返回：若之前已加载过 island，React 状态随堆保留；
// 若从未加载且带 hash，补加载
window.addEventListener('pageshow', (event) => {
  performance.mark(event.persisted ? 'entry:bfcache-persisted' : 'entry:pageshow');
  if (needsIslandNow()) loadIsland();
});

requestAnimationFrame(() => performance.mark('entry:first-frame-after-entry'));

// 首屏内联排队脚本（纯 vanilla，无依赖）：在 React 交互块代码加载完成前，
// 先把“最早一次点击”和深链意图记进队列，等 island 激活后兑现。只记录、不展开，
// 避免与 React 注水产生 DOM 状态竞争；按钮给出 aria-busy 反馈。
(function () {
  if (window.__riskQueueInstalled) return;
  window.__riskQueueInstalled = true;
  window.__riskQueue = window.__riskQueue || [];

  function boot() {
    var toggle = document.querySelector('[data-risk-toggle]');
    var island = document.querySelector('[data-risk-island]');
    if (!toggle || !island) return;

    performance.mark('queue:ready');

    function hydrated() {
      return document.getElementById('root')?.getAttribute('data-hydrated') === 'true';
    }
    function enqueue(intent) {
      var exists = window.__riskQueue.some(function (item) {
        return item.type === intent.type;
      });
      if (!exists) {
        window.__riskQueue.push({ type: intent.type, at: performance.now() });
        document.dispatchEvent(new CustomEvent('risk:intent'));
      }
    }

    // 直接打开深链接：先排队，island 激活后展开并落焦
    if (location.hash === '#sec-risk') enqueue({ type: 'deep-link' });

    toggle.addEventListener('click', function () {
      if (hydrated()) return; // 已激活，交给 React
      // busy 状态挂在 <html> 上，不改动 React 将要注水的 DOM 属性，避免注水不一致
      enqueue({ type: 'click' });
      document.documentElement.setAttribute('data-risk-busy', 'true');
    });

    window.addEventListener('hashchange', function () {
      if (!hydrated() && location.hash === '#sec-risk') enqueue({ type: 'deep-link' });
    });
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})();

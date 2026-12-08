// router.js —— hash 路由；每次导航一个 token + AbortController
// 规则：加载完成后若 token 已过期，直接丢弃结果，绝不渲染（快速互切的核心保护）
import { newNavToken, isStale, loadRouteScope } from './loader.js';
import { logEvent } from './telemetry.js';
import { MANIFEST } from './manifest.js';

const viewEl = () => document.getElementById('view');

function parseHash() {
  const hash = location.hash || '#/';
  if (hash === '#/' || hash === '#/intro') return 'intro';
  const m = hash.match(/^#\/(demo\/(?:flat|corrugated))/);
  return m ? m[1] : null;
}

let currentCleanup = null;
let currentController = null;

async function navigate() {
  const routeId = parseHash();
  const token = newNavToken();
  const controller = new AbortController();

  // 新导航接管：中止上一次导航尚未完成的材料图下载（模块 import 不可中止，但会被缓存复用）
  if (currentController) currentController.abort();
  currentController = controller;

  // 先拆掉旧视图（释放 rAF、画布、事件监听）
  if (currentCleanup) {
    try { currentCleanup(); } catch (err) { logEvent('view:cleanup-error', { error: String(err) }); }
    currentCleanup = null;
  }

  if (!routeId) {
    viewEl().innerHTML = '<p class="intro">未识别的地址，已回到说明页。</p>';
    location.hash = '#/';
    return;
  }

  logEvent('navigate:start', { routeId, token });
  document.getElementById('footer-status').textContent =
    `当前路由：${MANIFEST[routeId].title}（#${token}）`;

  if (routeId === 'intro') {
    const { mountIntro } = await import('./views/intro.js');
    if (isStale(token)) { logEvent('navigate:stale-drop', { routeId, token }); return; }
    currentCleanup = mountIntro(viewEl());
    logEvent('navigate:commit', { routeId, token });
    return;
  }

  // demo 路由：先渲染加载占位，再按 MANIFEST 范围拉取
  const { mountLoading } = await import('./views/loading.js');
  if (isStale(token)) { logEvent('navigate:stale-drop', { routeId, token }); return; }
  currentCleanup = mountLoading(viewEl(), MANIFEST[routeId]);

  let scope;
  try {
    scope = await loadRouteScope(routeId, token, controller.signal);
  } catch (err) {
    if (err.name === 'AbortError' || isStale(token)) {
      logEvent('navigate:aborted', { routeId, token });
      return; // 已有新导航接管，界面不归我们管
    }
    const { mountError } = await import('./views/error.js');
    if (isStale(token)) return;
    currentCleanup = mountError(viewEl(), err, routeId);
    return;
  }

  if (isStale(token)) {
    // 关键防线：先到的初始化已过期，丢弃，不接管界面
    logEvent('navigate:stale-drop', { routeId, token, waitedMs: Math.round(scope.waitedMs) });
    controller.abort();
    return;
  }

  const { mountDemo } = await import('./views/demo-view.js');
  if (isStale(token)) { logEvent('navigate:stale-drop', { routeId, token, stage: 'view-module' }); return; }

  currentCleanup = mountDemo(viewEl(), {
    routeId,
    token,
    scope,
    manifest: MANIFEST[routeId],
    demoModule: routeId === 'demo/flat'
      ? await import('./demos/flat.js')
      : await import('./demos/corrugated.js'),
  });
  logEvent('navigate:commit', { routeId, token, waitedMs: Math.round(scope.waitedMs) });
}

export function startRouter() {
  window.addEventListener('hashchange', () => {
    logEvent('hashchange', { hash: location.hash });
    navigate();
  });
  navigate();
}

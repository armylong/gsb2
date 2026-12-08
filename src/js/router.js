/**
 * 极简路由：同时支持两种加载路径
 *   - path 模式：/symbol/chalk-ember?explain=1（依赖服务器 SPA 回退）
 *   - hash 模式：/#/symbol/chalk-ember?explain=1（纯静态也可深链接）
 * 入口与深链接在两种模式下渲染同一份内容。
 */

function readMode() {
  return window.location.hash.startsWith('#/') ? 'hash' : 'path';
}

function rawPath() {
  return readMode() === 'hash'
    ? window.location.hash.slice(1)
    : window.location.pathname + window.location.search;
}

export function getRoute() {
  const mode = readMode();
  const path = rawPath();
  const [pathname, queryString = ''] = path.split('?');
  const query = new URLSearchParams(queryString);
  const parts = pathname.split('/').filter((p) => p && p !== 'index.html');

  let name = 'home';
  const params = {};
  if (parts.length === 0) {
    name = 'home';
  } else if (parts[0] === 'symbol' && parts[1]) {
    name = 'detail';
    params.id = decodeURIComponent(parts[1]);
  } else {
    name = 'notfound';
  }
  return { name, params, query, mode };
}

export function navigate(to) {
  if (readMode() === 'hash') {
    window.location.hash = `#${to}`; // 触发 hashchange
  } else {
    window.history.pushState({}, '', to);
    window.dispatchEvent(new CustomEvent('app:nav'));
  }
}

/** 在不新增历史记录的前提下同步查询参数（搜索框用） */
export function replaceQuery(pathWithoutQuery, query) {
  const qs = query.toString();
  const target = qs ? `${pathWithoutQuery}?${qs}` : pathWithoutQuery;
  if (readMode() === 'hash') {
    window.location.replace(`${window.location.pathname}#${target}`);
  } else {
    window.history.replaceState({}, '', target);
  }
}

export function subscribe(handler) {
  window.addEventListener('popstate', handler);
  window.addEventListener('hashchange', handler);
  window.addEventListener('app:nav', handler);
}

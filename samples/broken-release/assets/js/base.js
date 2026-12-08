/*
 * base.js —— 发布基路径运行时（唯一的路径真相来源）
 *
 * 每个 HTML 页面在加载模块前注入：
 *   <script>window.FLORA_BASE = "/flora/";</script>
 * 根目录构建时为 "/"，子目录构建时为 "/archive/flora/"（均以 / 结尾）。
 *
 * 所有「按需资源」（动态 import 的脚本、注入的样式、fetch 的数据、图片）
 * 都必须经过 asset() 解析，禁止再写 "/assets/..." 这样的站点根绝对路径——
 * 那正是子目录部署时「首页正常、一点图解就 404」的根因。
 */

function normalizeBase(raw) {
  if (typeof raw !== 'string' || raw.length === 0) return '/';
  let b = raw;
  if (!b.startsWith('/')) b = '/' + b;
  if (!b.endsWith('/')) b = b + '/';
  return b;
}

export const FLORA_BASE = normalizeBase(
  (typeof globalThis !== 'undefined' && globalThis.FLORA_BASE) || '/'
);

/** 把相对资源路径（如 "assets/js/diagram.js"）解析为带挂载前缀的完整站点路径。 */
export function asset(rel) {
  const clean = String(rel).replace(/^\/+/, '');
  return FLORA_BASE + clean;
}

/** 解析站内页面 URL（用于导航/链接兜底）。 */
export function pageUrl(rel) {
  return asset(rel);
}

/** 读取当前页面 <body data-*> 上下文。 */
export function pageContext() {
  const body = document.body;
  return {
    category: body?.dataset.category || '',
    feature: body?.dataset.feature || '',
    spec: new URLSearchParams(location.search).get('spec') || body?.dataset.spec || ''
  };
}

/** 按需注入一个样式表，返回 link 元素（已加载完成）。 */
export function injectCss(href) {
  const existing = document.querySelector(`link[data-flora-css="${href}"]`);
  if (existing) return existing;
  const link = document.createElement('link');
  link.rel = 'stylesheet';
  link.href = href;
  link.dataset.floraCss = href;
  link.dataset.featureCss = '1';
  document.head.appendChild(link);
  return link;
}

/** 极简事件委托绑定。 */
export function on(selector, event, handler, root = document) {
  root.addEventListener(event, (e) => {
    const el = e.target.closest(selector);
    if (el && root.contains(el)) handler(e, el);
  });
}

/** 把字符串转义后插入 innerHTML，防止数据中的特殊字符破坏 markup。 */
export function escapeHtml(value) {
  return String(value ?? '')
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/** 日志带统一前缀，便于浏览器控制台与检查器归因。 */
export function lazyLog(feature, url, extra = '') {
  // eslint-disable-next-line no-console
  console.info(`[flora:lazy] feature=${feature} url=${url}${extra ? ' ' + extra : ''}`);
}

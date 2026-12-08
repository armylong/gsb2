/**
 * 页面交互层（阅读内容自己的脚本，不属于记账区）
 *
 * - data-soft 链接：站内软切页（pushState + 替换正文），不整页重载
 * - 体验记账开关：首次点击时动态加载面板包
 * - 慢输入样例：键入时故意占用主线程
 * - 退到站内软切页条目（popstate）时恢复正文
 *
 * 该脚本是“阅读本身”的一部分，记账区若变贵不能影响它。
 */
import { READING_API } from '../reading/index.js';

/* 开关用委托监听：软切页会换掉整段正文和页头，静态绑定的按钮会失效 */
function syncToggleState() {
  const open = READING_API.isLedgerOpen();
  for (const toggle of document.querySelectorAll('[data-ledger-toggle]')) {
    toggle.setAttribute('aria-expanded', String(open));
    toggle.dataset.open = String(open);
  }
}

document.addEventListener('click', async (event) => {
  const toggle = event.target.closest?.('[data-ledger-toggle]');
  if (!toggle) return;
  await READING_API.toggleLedger();
  syncToggleState();
});

/* 慢输入样例：每次 input 同步忙等 45ms，模拟真实页面里的重渲染。
   用委托监听，软切页替换正文后新出现的注释框依然生效。 */
const SLOW_INPUT_BUDGET_MS = 45;
document.addEventListener('input', (event) => {
  const field = event.target;
  if (!field || !field.matches?.('[data-slow-input]')) return;
  const until = performance.now() + SLOW_INPUT_BUDGET_MS;
  while (performance.now() < until) {
    /* 样例负载 */
  }
}, { passive: true, capture: true });

/* 软切页：抓取目标页、替换正文、更新 URL；由阅读包开新的访问编号 */
async function softNavigateTo(url) {
  const response = await fetch(url);
  const html = await response.text();
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const nextMain = doc.querySelector('main.content');
  const nextNav = doc.querySelector('header.masthead');
  if (!nextMain || !nextNav) {
    location.href = url;
    return;
  }
  READING_API.softNavigate(url, { title: doc.title });
  /* 页头与索引区在索引页里被包在一起，章节页里只有页头；按整块替换 */
  const currentTop = document.querySelector('.page-top');
  const nextTop = doc.querySelector('.page-top');
  if (currentTop && nextTop) {
    currentTop.replaceWith(nextTop);
  } else {
    document.querySelector('header.masthead')?.replaceWith(nextNav);
  }
  document.querySelector('main.content').replaceWith(nextMain);
  document.title = doc.title;
  syncToggleState();
  /* 新正文里的图片需要重新发起请求；这与真实站内切页一致。
     带 data-defer-ms 的图按延迟投放，不在这里立即加载。 */
  for (const img of document.querySelectorAll('main.content img[data-deferred-src]')) {
    if (img.dataset.deferMs) continue;
    img.src = img.dataset.deferredSrc;
  }
  /* 换入正文里的样式相同的脚本不会执行；样例页的延迟逻辑用 data-defer-ms 表达 */
  for (const img of document.querySelectorAll('main.content img[data-defer-ms]')) {
    const ms = Number(img.dataset.deferMs);
    if (!Number.isFinite(ms)) continue;
    setTimeout(() => {
      if (img.isConnected) img.src = img.dataset.deferredSrc;
    }, ms);
  }
}

syncToggleState();

document.addEventListener('click', (event) => {
  const link = event.target.closest('a[data-soft]');
  if (!link) return;
  if (event.metaKey || event.ctrlKey || event.shiftKey || event.button !== 0) return;
  event.preventDefault();
  softNavigateTo(link.href);
});

/* 同文档内的后退/前进：lifecycle 已经按 popstate 开了新访问，
   这里只负责把正文恢复成对应路径 */
window.addEventListener('popstate', async () => {
  try {
    const response = await fetch(location.href);
    if (!response.ok) return;
    const html = await response.text();
    const doc = new DOMParser().parseFromString(html, 'text/html');
    const nextMain = doc.querySelector('main.content');
    const nextTop = doc.querySelector('.page-top');
    if (nextMain && nextTop) {
      document.querySelector('.page-top')?.replaceWith(nextTop);
      document.querySelector('main.content')?.replaceWith(nextMain);
      document.title = doc.title;
      syncToggleState();
    }
  } catch {
    /* 正文恢复失败不影响阅读以外的东西 */
  }
});

/* 首图延迟样例：用 data-deferred 标记的图在首次渲染后才发起请求 */
document.querySelectorAll('main img[data-deferred-src]').forEach((img) => {
  if (img.dataset.deferMs) {
    setTimeout(() => {
      img.src = img.dataset.deferredSrc;
    }, Number(img.dataset.deferMs));
  }
});

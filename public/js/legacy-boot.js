// 旧模式引导：两个区都用静态 import，页面一打开就全部构建。
// 窄屏下例图抽屉关闭，仅靠 CSS display 规则隐藏 —— 资源与主线程开销已经发生。
import { mountSizing } from './sizing.js';
import { mountExamples } from './examples.js';
import { store, setDrawerOpen, subscribe } from './store.js';

const BREAKPOINT = '(min-width: 760px)';
const mql = window.matchMedia(BREAKPOINT);
const wideGrid = document.getElementById('wide-grid');
const wideSizingSlot = document.getElementById('wide-sizing-slot');
const wideExamplesSlot = document.getElementById('wide-examples-slot');
const narrowSizingSlot = document.getElementById('narrow-sizing-slot');
const narrowExamplesSlot = document.getElementById('narrow-examples-slot');
const drawer = document.getElementById('drawer');
const backdrop = document.getElementById('drawer-backdrop');

function syncDrawerUI() {
  const open = store.drawerOpen;
  drawer.classList.toggle('is-open', open);
  backdrop.classList.toggle('is-open', open);
  document.body.classList.toggle('drawer-lock', open);
}

function applyLayout() {
  const wide = mql.matches;
  document.body.classList.toggle('layout-wide', wide);
  document.body.classList.toggle('layout-narrow', !wide);
  // 旧模式：无论宽窄，两个区在启动时就已 mount，这里只搬节点
  mountSizing(wide ? wideSizingSlot : narrowSizingSlot);
  mountExamples(wide ? wideExamplesSlot : narrowExamplesSlot, { eager: true });
  if (wide) setDrawerOpen(false);
  syncDrawerUI();
}

document.getElementById('open-examples').addEventListener('click', () => {
  setDrawerOpen(true);
  syncDrawerUI();
});
document.getElementById('close-drawer').addEventListener('click', () => {
  setDrawerOpen(false);
  syncDrawerUI();
});
backdrop.addEventListener('click', () => setDrawerOpen(false));
mql.addEventListener('change', applyLayout);
applyLayout();

window.__demo = { mql, store, getExamplesNode: () => narrowExamplesSlot.firstChild };

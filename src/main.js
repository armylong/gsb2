// 优化版入口：首屏只装载“光谱动画”这一实际立即使用的阶段。
// 抽屉（外壳 + 短稿 + 长图文 + 插图）全部延迟到首次打开或深链直达时加载。
import './styles/app.css';
import './styles/optimized.css';
import { createStage } from './ui/createStage.js';

const stage = createStage({ variant: 'optimized' });

// 抽屉模块只加载一次；重复打开复用同一个控制器与已缓存文稿，不叠加任务。
let drawerPromise = null;
function getDrawer() {
  if (!drawerPromise) {
    drawerPromise = import('./drawer/drawer-loader.js').then((m) => {
      const shell = m.mountOptimizedDrawer();
      window.__app.drawer = shell;
      window.__app.drawerReady = Promise.resolve(shell);
      return shell;
    });
  }
  return drawerPromise;
}

function openDrawer(docId) {
  return getDrawer().then((shell) => shell.open(docId));
}

document.getElementById('open-short').addEventListener('click', () => openDrawer('short'));
document.getElementById('open-long').addEventListener('click', () => openDrawer('long'));

// 深链直达故障稿：#fault=short / #fault=long
const deep = location.hash.match(/fault=(short|long)/);
if (deep) {
  // 直达场景下抽屉资源属于“首屏后立即使用”的阶段，照常触发加载
  openDrawer(deep[1]);
}

// ---- 供 CDP 证据脚本 / 对齐脚本调用的稳定调试面 ----
window.__app = {
  variant: 'optimized',
  ready: true,
  stage,
  drawer: null,
  drawerReady: null,
  openDrawer,
};

window.__lab = {
  variant: 'optimized',
  stage,
  async openDoc(id) {
    return openDrawer(id);
  },
  drawerState() {
    return window.__app.drawer ? window.__app.drawer.getState() : null;
  },
  setSpeed(v) {
    stage.setSpeed(v);
  },
  freezeForAlignment() {
    stage.freezeForAlignment();
  },
  alignmentSnapshot() {
    return stage.alignmentSnapshot();
  },
  setFrame(n) {
    return stage.view.setFrame(n);
  },
  // 并发场景的往返滚动驱动（由采集脚本按节拍调用）
  scrollStep() {
    const el = document.getElementById('drawer-scroll');
    const max = Math.max(0, el.scrollHeight - el.clientHeight);
    if (this._dir == null) this._dir = 1;
    let y = el.scrollTop + this._dir * 260;
    if (y >= max) {
      y = max;
      this._dir = -1;
    } else if (y <= 0) {
      y = 0;
      this._dir = 1;
    }
    el.scrollTop = y;
    return { scrollTop: y, max, dir: this._dir };
  },
  resetScrollDir() {
    this._dir = 1;
  },
  setScroll(y) {
    const el = document.getElementById('drawer-scroll');
    el.scrollTop = y;
    return el.scrollTop;
  },
  async warmScroll() {
    const el = document.getElementById('drawer-scroll');
    const max = el.scrollHeight - el.clientHeight;
    for (let y = 0; y <= max; y += 120) {
      el.scrollTop = y;
      await new Promise((r) => setTimeout(r, 24));
    }
    el.scrollTop = 0;
    await new Promise((r) => setTimeout(r, 120));
    return el.scrollHeight;
  },
  wait(ms) {
    return new Promise((r) => setTimeout(r, ms));
  },
};

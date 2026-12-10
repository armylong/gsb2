// 基线（故障复现）入口：与优化版相同的页面、数据与文案，
// 但渲染器是每帧整幅重建的 full 模式，抽屉与长图文全部首屏打包，
// 抽屉滚动使用读写交替的朴素联动策略。
import '../styles/app.css';
import '../styles/baseline.css';
import { createStage } from '../ui/createStage.js';
import { mountBaselineDrawer } from './baseline-drawer.js';

const stage = createStage({ variant: 'baseline' });

const shell = mountBaselineDrawer();
window.__app = {
  variant: 'baseline',
  ready: true,
  stage,
  drawer: shell,
  drawerReady: Promise.resolve(shell),
  openDrawer: (id) => shell.open(id),
};

document.getElementById('open-short').addEventListener('click', () => shell.open('short'));
document.getElementById('open-long').addEventListener('click', () => shell.open('long'));

const deep = location.hash.match(/fault=(short|long)/);
if (deep) {
  shell.open(deep[1]);
}

window.__lab = {
  variant: 'baseline',
  stage,
  async openDoc(id) {
    return shell.open(id);
  },
  drawerState() {
    return shell.getState();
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

// 浅览入口脚本：index.html 只静态加载本文件及 overview/photo-card/lazy-loader。
// 批次全看的视图代码（batch-view.js）在点击“展开”时才动态 import，
// 因此浅览阶段的脚本请求清单里不会出现批次视图代码。
import { getState, setManifest, subscribe, openBatch, backToOverview, setStrategy } from './store.js';
import { renderOverview } from './overview.js';
import { emit, mark } from './debug.js';
import './hud.js';

// 测量脚本可通过 ?strategy=lazy|eager、?batch=batch-a 预设场景
const params = new URLSearchParams(location.search);
const presetStrategy = params.get('strategy') === 'eager' ? 'eager' : 'lazy';
const presetBatch = params.get('batch');

async function boot() {
  mark('app:boot');
  if (presetStrategy === 'eager') setStrategy('eager');
  const res = await fetch('data/manifest.json');
  const manifest = await res.json();
  mark('manifest:loaded');
  setManifest(manifest);

  if (presetBatch && manifest.batches.some((b) => b.id === presetBatch)) {
    openBatch(presetBatch);
  }

  document.getElementById('strategy-switch').hidden = false;
  document.querySelectorAll('#strategy-switch button').forEach((btn) => {
    btn.addEventListener('click', () => {
      const s = btn.dataset.strategy;
      setStrategy(s);
      document
        .querySelectorAll('#strategy-switch button')
        .forEach((b) => b.classList.toggle('is-active', b === btn));
      const st = getState();
      if (st.view === 'batch') openBatch(st.activeBatchId); // 重挂载当前批次以套用新策略
    });
  });
}

let mountedToken = -1;
subscribe((state) => {
  if (!state.manifest || state.renderToken === mountedToken) return;
  mountedToken = state.renderToken;
  const app = document.getElementById('app');

  if (state.view === 'overview') {
    renderOverview(app, state.manifest, state.renderToken);
  } else {
    // 展开时才加载批次视图代码
    import('./batch-view.js').then(({ renderBatchView }) => {
      if (state.renderToken !== getState().renderToken) return; // 导入期间已切走
      renderBatchView(app, state.manifest, state.activeBatchId, state.strategy, state.renderToken);
    });
  }
});

// 供测量脚本驱动的稳定 API
window.__pick.api = {
  openBatch,
  backToOverview,
  setStrategy,
  getState,
  emit,
};

boot().catch((err) => emit('app:error', { message: String(err) }));

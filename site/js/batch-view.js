// 批次全看视图：一次渲染全部缩略图的卡片骨架（带固定宽高比），
// 但图片请求按 strategy 分流：
//   lazy  -> 卡片只占位，进入“视口前后一屏”才 startLoad()
//   eager -> 卡片创建即 startLoad()（对照版：未滚动就请求/解码整页）
import { createPhotoCard } from './photo-card.js';
import { LazyLoader } from './lazy-loader.js';
import { backToOverview } from './store.js';
import { mark } from './debug.js';
import { updateHud } from './hud.js';

export function renderBatchView(container, manifest, batchId, strategy, token) {
  mark('render:batch:start');
  const batch = manifest.batches.find((b) => b.id === batchId);
  container.innerHTML = '';

  const head = document.createElement('div');
  head.className = 'batch-head';
  const back = document.createElement('button');
  back.className = 'btn ghost';
  back.textContent = '← 返回浅览';
  back.addEventListener('click', () => backToOverview());
  const h = document.createElement('h2');
  h.textContent = `${batch.title}（${strategy === 'lazy' ? '懒加载' : '全量立即加载'}，${batch.photos.length} 张）`;
  head.append(back, h);

  const grid = document.createElement('div');
  grid.className = 'photo-grid';

  const loader = strategy === 'lazy' ? new LazyLoader('150%') : null;
  mark(strategy === 'lazy' ? 'lazy:grid:mount' : 'eager:grid:mount');

  for (const photo of batch.photos) {
    const pc = createPhotoCard(photo, token, strategy);
    grid.appendChild(pc);
    if (loader) loader.watch(pc);
  }

  container.append(head, grid);
  mark('render:batch:end');
  updateHud({ phase: 'grid-mounted', strategy, total: batch.photos.length, token });
}

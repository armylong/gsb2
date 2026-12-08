// 浅览视图：每个批次一张卡，只渲染前 4 张封面（同样是懒加载），
// 不创建其余缩略图的任何 DOM，也不会发起它们的图片请求。
import { createPhotoCard } from './photo-card.js';
import { LazyLoader } from './lazy-loader.js';
import { openBatch } from './store.js';
import { mark } from './debug.js';

export function renderOverview(container, manifest, token) {
  mark('render:overview:start');
  container.innerHTML = '';
  const wrap = document.createElement('section');
  wrap.className = 'overview';

  for (const batch of manifest.batches) {
    const card = document.createElement('article');
    card.className = 'batch-card';

    const h = document.createElement('h2');
    h.textContent = batch.title;
    const sub = document.createElement('div');
    sub.className = 'sub';
    sub.textContent = `${batch.photos.length} 张 · 含 ${batch.photos.filter((p) => p.kind === 'missing').length} 张缺图、${batch.photos.filter((p) => p.kind === 'flaky').length} 张抖动失败样例`;

    const strip = document.createElement('div');
    strip.className = 'cover-strip';
    const loader = new LazyLoader(200);
    for (const photo of batch.photos.slice(0, batch.coverCount)) {
      const pc = createPhotoCard(photo, token, 'lazy');
      strip.appendChild(pc);
      loader.watch(pc);
    }

    const actions = document.createElement('div');
    actions.className = 'batch-actions';
    const btn = document.createElement('button');
    btn.className = 'btn';
    btn.textContent = '展开本批全看 →';
    btn.addEventListener('click', () => openBatch(batch.id));
    actions.appendChild(btn);

    card.append(h, sub, strip, actions);
    wrap.appendChild(card);
  }

  container.appendChild(wrap);
  mark('render:overview:end');
}

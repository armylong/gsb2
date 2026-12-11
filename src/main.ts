import './ui/styles.css';
import { generateSeedSample, generateJob, type SyntheticJob } from './core/synthetic';
import { ReviewStore } from './core/store';
import { h } from './ui/dom';
import { createReviewView } from './ui/review-view';

type Route = 'review' | 'import' | 'reports';

const app = document.querySelector<HTMLDivElement>('#app')!;

// 冷开只用内嵌的微型样例（24 条），单条复核立即可用；
// 50,000 条合成工单、整批 worker、报告页全部按需加载。
const seed: SyntheticJob = generateSeedSample();
let store = new ReviewStore(seed);
let fullLoaded = false;
let route: Route = location.hash.replace('#/', '') as Route;
if (!['review', 'import', 'reports'].includes(route)) route = 'review';

const statsEl = h('div', { class: 'stats' });
const jobEl = h('span', { class: 'hint mono' });

function renderStats(): void {
  const c = store.getStats();
  statsEl.replaceChildren(
    h('span', { class: 'stat pass' }, `正常 ${c.pass}`),
    h('span', { class: 'stat fail' }, `超差 ${c.fail}`),
    h('span', { class: 'stat missing' }, `缺测 ${c.missing}`),
    h('span', { class: 'stat stale' }, `过期 ${c.stale}`)
  );
  jobEl.textContent = `${store.job.jobId} · ${store.job.points.length.toLocaleString()} 测点 · ${store.job.frames.length} 窗框`;
}
store.subscribe(renderStats);

const tabs: Array<{ route: Route; label: string }> = [
  { route: 'review', label: '单条复核' },
  { route: 'import', label: '批量导入' },
  { route: 'reports', label: '报告核对' }
];
const nav = h('nav', { class: 'tabs' });
for (const t of tabs) {
  const a = h('a', { href: `#/${t.route}` }, t.label);
  if (t.route === route) a.classList.add('active');
  nav.append(a);
}

const loadBigBtn = h('button', {}, '载入 50,000 条合成工单（懒加载）');
loadBigBtn.addEventListener('click', async () => {
  if (fullLoaded) return;
  loadBigBtn.disabled = true;
  loadBigBtn.textContent = '正在生成合成工单…';
  // 让按钮先渲染
  await new Promise((r) => setTimeout(r, 30));
  const big = generateJob();
  store = new ReviewStore(big);
  store.subscribe(renderStats);
  fullLoaded = true;
  loadBigBtn.textContent = '已载入 50,000 条工单';
  renderStats();
  go('review');
});

const header = h(
  'header',
  { class: 'topbar' },
  h('h1', {}, '窗框测量复核台'),
  nav,
  loadBigBtn,
  jobEl,
  statsEl
);
app.append(header);
const viewHost = h('main');
app.append(viewHost);

async function go(next: Route): Promise<void> {
  route = next;
  location.hash = `/${next}`;
  nav.querySelectorAll('a').forEach((a, i) => a.classList.toggle('active', tabs[i]!.route === next));
  viewHost.replaceChildren(h('div', { class: 'hint' }, '加载中…'));
  if (next === 'review') {
    viewHost.replaceChildren(createReviewView(store));
  } else if (next === 'import') {
    const { createImportView } = await import('./ui/import-view');
    viewHost.replaceChildren(createImportView(store));
  } else {
    const { createReportsView } = await import('./ui/reports-view');
    viewHost.replaceChildren(createReportsView(store));
  }
  renderStats();
}

window.addEventListener('hashchange', () => {
  const next = location.hash.replace('#/', '') as Route;
  if (tabs.some((t) => t.route === next)) void go(next);
});

renderStats();
void go(route);

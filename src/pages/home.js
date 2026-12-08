// 首页（路由 /home）。
// 注意：这里对 DetailPanel 用的是静态 import —— 这正是需求里
// 「会把明细提前加载的构建」：明细 chunk 进首页首屏闭包，
// 构建后 index.html 里还能看到 Rollup 自动注入的 modulepreload。
import DetailPanel from '../components/DetailPanel.js';
import { SHARED_COPY, today } from '../shared/common.js';
// 构建期生成的首页专属大模块，只属于 /home 这条访问路径
import { homeExtra_size } from '../gen/home-extra.js';

export function mount(container) {
  container.innerHTML = `
    <nav class="card">
      <a href="#/home">首页</a> | <a href="#/tools">工具页</a>
    </nav>
    <section class="card">
      <h2>首页概览（${today()}）</h2>
      <p class="muted">明细组件被静态引入，首屏就会下载，点按钮只是切换显示。</p>
      <div id="detail-slot"></div>
    </section>
    <section class="card">
      <h3>共享文案</h3>
      <p class="muted">${SHARED_COPY.slice(0, 120)}…</p>
      <p class="muted">首页专属模块声明体积：${homeExtra_size} 字节</p>
    </section>
  `;

  const panel = new DetailPanel('home');
  panel.mount(container.querySelector('#detail-slot'));
  // 模拟真实产品：明细数据首屏不渲染，但组件代码已经在包里了
  panel.hide();

  const btn = document.createElement('button');
  btn.id = 'open-detail';
  btn.textContent = '查看明细';
  btn.style.marginTop = '10px';
  btn.addEventListener('click', () => panel.toggle());
  container.querySelector('#detail-slot').before(btn);
}

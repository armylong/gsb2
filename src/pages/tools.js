// 工具页（路由 /tools）。
// DetailPanel 用动态 import()，只有用户点「查看明细」时才发请求，
// 是首页那种「提前加载」写法的对照组。
import { formatBytes, SHARED_COPY } from '../shared/common.js';
// 构建期生成的工具页专属模块，首屏（首页路径）不应计入
import { toolsExtra1_size } from '../gen/tools-extra-1.js';
import { toolsExtra2_size } from '../gen/tools-extra-2.js';

export async function mount(container) {
  container.innerHTML = `
    <nav class="card">
      <a href="#/home">首页</a> | <a href="#/tools">工具页</a>
    </nav>
    <section class="card">
      <h2>工具页</h2>
      <p class="muted">明细组件按需加载，第一次点击会产生增量下载。</p>
      <button id="open-detail">查看明细（按需加载）</button>
      <div id="detail-slot"></div>
    </section>
    <section class="card">
      <h3>本页工具</h3>
      <p>格式化示例：${formatBytes(204800)}</p>
      <p class="muted">工具页专属模块：${toolsExtra1_size + toolsExtra2_size} 字节</p>
      <p class="muted">${SHARED_COPY.slice(0, 80)}…</p>
    </section>
  `;

  let panel = null;
  container.querySelector('#open-detail').addEventListener('click', async () => {
    if (!panel) {
      const { default: DetailPanel } = await import('../components/DetailPanel.js');
      panel = new DetailPanel('tools');
      panel.mount(container.querySelector('#detail-slot'));
    } else {
      panel.toggle();
    }
  });
}

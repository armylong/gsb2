// 风向故事页入口：介绍 + 常用图例 + 用户点击后才动态加载的动画。
import { layout, mount } from '../shared/layout.js';
import { legendHTML } from '../shared/legend.js';
import { INTRO } from '../shared/intro.js';
import './wind.css';

document.body.insertAdjacentHTML(
  'afterbegin',
  layout('wind'),
);

mount(`
  <section class="card" data-testid="intro">
    <h1>${INTRO.heading}</h1>
    <p>${INTRO.body}</p>
    <p class="tagline">${INTRO.tagline}</p>
  </section>
  ${legendHTML()}
  <section class="card">
    <h2>风向动画（点击后才加载）</h2>
    <p class="hint">动画代码被拆成独立 chunk，只有用户点开时才会发起下载。</p>
    <button id="play-btn" type="button">▶ 播放风向动画</button>
    <div id="anim-slot"></div>
  </section>
`);

let loaded = null;
document.querySelector('#play-btn').addEventListener('click', async () => {
  // 真正的按需加载：回访时若此前从未点开过，这里会产生一次全新的 200 下载
  const { renderWindAnimation } = await import('./animation.js');
  loaded = renderWindAnimation;
  renderWindAnimation(document.querySelector('#anim-slot'));
  document.querySelector('#play-btn').textContent = '↻ 重播风向动画';
});

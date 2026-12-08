// views/intro.js —— 静态说明页（首屏，零动画资源）
import { MANIFEST, scopeOf } from '../manifest.js';
import { getSnapshot } from '../settings.js';
import { preloadStatus } from '../preload.js';

export function mountIntro(root) {
  const snap = getSnapshot();
  const status = preloadStatus();
  const statusOf = (id) => status.find((s) => s.id === id);

  root.innerHTML = `
    <article class="intro">
      <h2>一张纸能承受多重？——纸桥承压示范</h2>
      <p class="lead">
        同样的一张纸，平铺时轻轻一压就弯；改变结构（折成瓦楞、拱起）后，承压能力可以相差数倍。
        本页先阅读静态说明，再任选下方两个示范，点击后才会加载对应的动画与材料图。
      </p>

      <div class="intro-grid">
        <section class="card" data-demo="demo/flat">
          <div class="thumb"><img src="./assets/flat-thumb.svg" alt="平板纸桥结构示意" width="320" height="160" /></div>
          <h3><span class="tag">示范一</span>平板纸桥（无筋）</h3>
          <p>纸张平搭在两个支座之间，荷载集中在跨中。薄板几乎没有抗弯刚度，
             随砝码增加挠度快速增大，最终下垂失稳。</p>
          <div class="card-actions">
            <a class="btn btn-primary" href="#/demo/flat">进入示范</a>
            <span class="load-hint" data-hint="demo/flat"></span>
          </div>
        </section>

        <section class="card" data-demo="demo/corrugated">
          <div class="thumb"><img src="./assets/corrugated-thumb.svg" alt="瓦楞纸桥结构示意" width="320" height="160" /></div>
          <h3><span class="tag">示范二</span>瓦楞纸桥（拱形加强）</h3>
          <p>纸面折成连续瓦楞并微微拱起，荷载被分解为沿纸面的压应力向两侧传递，
             相同纸质下临界荷载显著提高，变形更小、更晚失稳。</p>
          <div class="card-actions">
            <a class="btn btn-primary" href="#/demo/corrugated">进入示范</a>
            <span class="load-hint" data-hint="demo/corrugated"></span>
          </div>
        </section>
      </div>

      <section class="intro-notes">
        <h3>加载范围与策略说明（可在右上角“加载核对面板”核对）</h3>
        <ul>
          <li>说明页只加载入口脚本与两张缩略 SVG，<code>demo/flat</code>、<code>demo/corrugated</code> 的动画 chunk 与材料图均不在首屏范围。</li>
          <li><strong>即时预载</strong>：进入本页立即准备两个动画 —— 首次点击零等待，代价是冷开就多下载两个分包的全部字节。</li>
          <li><strong>空闲预载</strong>：等浏览器空闲（<code>requestIdleCallback</code>，2 秒兜底）再准备 —— 不抢说明页渲染，代价是若空闲未到就点击，仍需等待。</li>
          <li><strong>按需加载（基线）</strong>：点击时才拉取，额外消耗为零、首交互等待最长。三种策略的额外字节与等待均可在核对面板和测试结果中查询。</li>
          <li>可直接打开示范链接：<code>#/demo/flat</code> 与 <code>#/demo/corrugated</code>，刷新后仍只加载该路由声明的范围。</li>
          <li>系统开启“减弱动态效果”（或手动勾选）后，连续动画替换为四个关键阶段的定格，仍可完整观察加载→承压→失稳。</li>
        </ul>
        <p class="load-hint" style="margin-top:8px">
          当前策略：<strong>${snap.strategy}</strong>；
          预载状态：平板 ${statusOf('demo/flat').loaded}/${statusOf('demo/flat').total}，
          瓦楞 ${statusOf('demo/corrugated').loaded}/${statusOf('demo/corrugated').total}
        </p>
        <p class="load-hint" id="scope-lines"></p>
      </section>
    </article>
  `;

  const scopeLines = root.querySelector('#scope-lines');
  scopeLines.innerHTML = ['demo/flat', 'demo/corrugated']
    .map((id) => `${MANIFEST[id].title} 加载范围：<code>${scopeOf(id).join('</code>、<code>')}</code>`)
    .join('<br>');

  const refreshHints = () => {
    const st = preloadStatus();
    st.forEach(({ id, loaded, total, complete }) => {
      const el = root.querySelector(`[data-hint="${id}"]`);
      if (el) el.textContent = complete ? '资源已就绪，点击即开' : `已准备 ${loaded}/${total} 项`;
    });
  };
  refreshHints();

  const onPreloadDone = () => refreshHints();
  document.addEventListener('preload:complete', onPreloadDone);
  const timer = setInterval(refreshHints, 500);

  return () => {
    document.removeEventListener('preload:complete', onPreloadDone);
    clearInterval(timer);
  };
}

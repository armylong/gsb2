// views/demo-view.js —— 动画宿主：播放/暂停/复位/返回，减弱动效下的阶段定格导航
import { createEngine } from '../demos/engine.js';
import { getSnapshot, subscribe } from '../settings.js';
import { logEvent } from '../telemetry.js';

export function mountDemo(root, { routeId, token, scope, manifest, demoModule }) {
  root.innerHTML = `
    <div class="demo">
      <div class="demo-head">
        <h2>${manifest.title}</h2>
        <a class="btn" href="#/">← 返回纸桥说明</a>
      </div>

      <div class="demo-stage">
        <canvas width="800" height="360"></canvas>
      </div>

      <div class="demo-controls">
        <button class="btn btn-primary" data-act="play" type="button">▶ 开始加压</button>
        <button class="btn" data-act="pause" type="button" disabled>⏸ 暂停</button>
        <button class="btn" data-act="reset" type="button">↺ 复位</button>
        <div class="stage-nav" data-role="stages" hidden></div>
        <span class="spacer"></span>
        <span class="readout" data-role="readout"></span>
      </div>

      <div class="demo-info">
        <h3>观察要点</h3>
        <p data-role="desc"></p>
        <p class="stage-caption" data-role="stage-caption"></p>
      </div>
    </div>
  `;

  const canvas = root.querySelector('canvas');
  const btnPlay = root.querySelector('[data-act="play"]');
  const btnPause = root.querySelector('[data-act="pause"]');
  const btnReset = root.querySelector('[data-act="reset"]');
  const stageNav = root.querySelector('[data-role="stages"]');
  const readout = root.querySelector('[data-role="readout"]');
  const caption = root.querySelector('[data-role="stage-caption"]');
  const desc = root.querySelector('[data-role="desc"]');

  desc.textContent = routeId === 'demo/flat'
    ? '平板纸桥抗弯刚度低：注意跨中挠度随砝码近似线性快速增长，越过临界荷载后出现大变形下垂。'
    : '瓦楞拱桥把荷载分解为沿纸面的压应力传向支座：相同荷载下挠度小得多，临界荷载更高，临近失稳时拱脚外扩。';

  let engine;
  let unsubSettings;
  let disposed = false;

  // 资源异步就绪前先锁定控件，避免点击落空；减弱动效下播放键永久禁用
  btnPlay.disabled = true;
  btnPause.disabled = true;
  btnReset.disabled = true;
  readout.textContent = '正在准备画布与本地材料图…';

  function renderStagePills() {
    const reduced = getSnapshot().reducedMotion;
    stageNav.hidden = !reduced;
    btnPlay.disabled = reduced;
    if (!reduced) return;
    stageNav.innerHTML = engine.stages
      .map((s, i) => `<button class="stage-pill" type="button" data-stage="${i}">${i + 1}. ${s.name}</button>`)
      .join('');
    const snap = engine.snapshot();
    syncActivePill(snap.stage);
  }

  function syncActivePill(active) {
    stageNav.querySelectorAll('.stage-pill').forEach((el, i) =>
      el.classList.toggle('active', i === active));
    const s = engine.stages[active];
    caption.textContent = `关键阶段 ${active + 1}/${engine.stages.length}：${s.name}`;
  }

  function refreshReadout() {
    const s = engine.snapshot();
    readout.innerHTML =
      `进度 <strong>${(s.progress * 100).toFixed(0)}%</strong> · ` +
      `帧 <strong>${s.frames.frames}</strong> · 长帧(>32ms) <strong>${s.frames.longFrames}</strong> · ` +
      `帧等待 <strong>${s.frames.avgDeltaMs}ms</strong> · ` +
      `逐帧计算 <strong>${s.frames.avgWorkMs}ms</strong>(峰值 ${s.frames.maxWorkMs}ms)`;
  }

  (async () => {
    await demoModule.demoDef.prepare(scope.assets);
    if (disposed) return;
    logEvent('demo:assets-ready', { routeId, token });

    engine = createEngine(canvas, demoModule.demoDef, {
      onStageChange: (_stage, idx) => {
        if (getSnapshot().reducedMotion) syncActivePill(idx);
        else caption.textContent = `关键阶段 ${idx + 1}/${engine.stages.length}：${engine.stages[idx].name}`;
      },
      onFrameStats: refreshReadout,
    });
    engine.reset();
    renderStagePills();
    refreshReadout();
    btnReset.disabled = false;

    // 播放过程中按 rAF 节拍实时刷新读数（阶段变化 + 每 ~250ms 一次）
    let readoutTimer = 0;
    const liveRefresh = () => {
      readoutTimer = requestAnimationFrame(liveRefresh);
      refreshReadout();
    };
    readoutTimer = requestAnimationFrame(liveRefresh);

    // 挂载后若处于连续模式，需要用户点一次才启动（要求：按一次才启动动画）
    unsubSettings = subscribe(() => {
      if (disposed) return;
      engine.pause();
      engine.reset();
      renderStagePills();
      refreshReadout();
    });
    engine._liveRefreshTimer = readoutTimer;
  })();

  btnPlay.addEventListener('click', () => {
    if (!engine) return;
    engine.play();
    btnPlay.disabled = true;
    btnPause.disabled = false;
    logEvent('ui:play-click', { routeId, token });
    setTimeout(refreshReadout, 0);
  });
  btnPause.addEventListener('click', () => {
    if (!engine) return;
    engine.pause();
    btnPlay.disabled = false;
    btnPause.disabled = true;
    refreshReadout();
  });
  btnReset.addEventListener('click', () => {
    if (!engine) return;
    engine.reset();
    btnPlay.disabled = getSnapshot().reducedMotion;
    btnPause.disabled = true;
    refreshReadout();
  });
  stageNav.addEventListener('click', (e) => {
    const pill = e.target.closest('[data-stage]');
    if (!pill || !engine) return;
    engine.gotoStage(Number(pill.dataset.stage));
    syncActivePill(Number(pill.dataset.stage));
    refreshReadout();
  });

  return () => {
    disposed = true;
    if (unsubSettings) unsubSettings();
    if (engine) {
      if (engine._liveRefreshTimer) cancelAnimationFrame(engine._liveRefreshTimer);
      engine.destroy();
    }
  };
}

// 主页光谱舞台：创建渲染器、接线速度/暂停控件与 FPS 表，
// 并提供证据脚本使用的确定性对齐快照接口。不依赖抽屉模块，
// 因此动画核心始终在首屏入口包里，与抽屉资源分阶段。
import { SpectrogramView } from '../core/SpectrogramView.js';

const ALIGN_SELECTORS = [
  '.topbar',
  '.brand__name',
  '.topbar__actions',
  '#open-short',
  '#open-long',
  '.stage-card',
  '.stage-card__head',
  '.stage-card__title',
  '.controls',
  '#speed',
  '#speed-value',
  '#pause-btn',
  '#fps',
  '.spectro',
  '.spectro__plot',
  '.spectro__yaxis',
  '.spectro__frame',
  '#color-canvas',
  '.spectro__xaxis-labels',
  '.spectro__legend',
  '.scale-bar',
  '.meta-strip',
  '.stage-card__caption',
  '#drawer',
  '#drawer-backdrop',
  '.drawer__head',
  '#drawer-title',
  '#drawer-close',
  '.drawer__tabs',
  '.drawer__doc-tab',
  '.drawer__progress',
  '#drawer-progress-bar',
  '#drawer-scroll',
  '#drawer-body',
  '.doc-section',
  '.doc-section h3',
  '.doc-figure',
  '.doc-table',
];

function rectOf(el) {
  const r = el.getBoundingClientRect();
  return { x: r.x, y: r.y, w: r.width, h: r.height };
}

export function createStage({ variant }) {
  const canvas = document.getElementById('color-canvas');
  const speedInput = document.getElementById('speed');
  const speedValue = document.getElementById('speed-value');
  const pauseBtn = document.getElementById('pause-btn');
  const fpsEl = document.getElementById('fps');
  const liveDot = document.getElementById('live-dot');

  const view = new SpectrogramView(canvas, {
    mode: variant === 'baseline' ? 'full' : 'incremental',
    speed: 1,
  });
  view.start();

  function syncSpeedLabel() {
    const v = parseFloat(speedInput.value);
    view.setSpeed(v);
    speedValue.textContent = `${v.toFixed(2)}×`;
  }
  speedInput.addEventListener('input', syncSpeedLabel);
  syncSpeedLabel();

  let frozen = false;
  function renderFps(text) {
    fpsEl.innerHTML = text;
  }
  pauseBtn.addEventListener('click', () => {
    if (view.isRunning) {
      view.pause();
      pauseBtn.textContent = '继续';
      liveDot.classList.add('is-paused');
    } else {
      view.start();
      pauseBtn.textContent = '暂停';
      liveDot.classList.remove('is-paused');
    }
  });

  // 轻量 FPS 表（500ms 窗口）。CDP 侧另有独立 rAF 监测器采集长帧。
  let lastFrames = view.stats.frames;
  let lastT = performance.now();
  setInterval(() => {
    if (frozen) {
      renderFps('<b>60</b> fps');
      return;
    }
    const now = performance.now();
    const df = view.stats.frames - lastFrames;
    const dt = now - lastT;
    const fps = dt > 0 ? Math.round((df / dt) * 1000) : 0;
    renderFps(`<b>${fps}</b> fps`);
    lastFrames = view.stats.frames;
    lastT = now;
  }, 500);

  function setSpeed(v) {
    speedInput.value = String(v);
    speedInput.dispatchEvent(new Event('input', { bubbles: true }));
  }

  function freezeForAlignment() {
    frozen = true;
    view.pause();
    pauseBtn.textContent = '继续';
    liveDot.classList.add('is-paused');
    renderFps('<b>60</b> fps');
  }

  // 几何 + 计算样式 + 文案快照，供两个变体逐项比对
  function alignmentSnapshot() {
    const boxes = {};
    const styles = {};
    const text = {};
    for (const sel of ALIGN_SELECTORS) {
      const el = document.querySelector(sel);
      if (!el) {
        boxes[sel] = null;
        continue;
      }
      boxes[sel] = rectOf(el);
      const cs = getComputedStyle(el);
      styles[sel] = {
        display: cs.display,
        position: cs.position,
        fontSize: cs.fontSize,
        color: cs.color,
        borderWidth: [
          cs.borderTopWidth,
          cs.borderRightWidth,
          cs.borderBottomWidth,
          cs.borderLeftWidth,
        ].join(' '),
        borderColor: cs.borderTopColor,
        borderRadius: cs.borderRadius,
        background: cs.backgroundColor,
        transform: cs.transform === 'none' ? 'none' : cs.transform.slice(0, 80),
        contentVisibility: cs.contentVisibility,
        contain: cs.contain,
      };
      // 用 textContent 做文字一致性核对：content-visibility:auto 会让离屏
      // 章节不参与渲染，innerText 可能取不到其文本，但 DOM 文案必须完全一致。
      text[sel] = (el.textContent || '').replace(/\s+/g, ' ').trim();
    }
    // 长稿全文与每个章节标题，验证文字内容一致
    const body = document.getElementById('drawer-body');
    const sectionTitles = Array.from(body.querySelectorAll('.doc-section h3'))
      .map((h) => (h.textContent || '').replace(/\s+/g, ' ').trim());
    const figureCount = body.querySelectorAll('.doc-figure').length;
    const svgNodeCount = body.querySelectorAll('.doc-figure svg *').length;
    return {
      variant,
      viewport: { w: window.innerWidth, h: window.innerHeight, dpr: window.devicePixelRatio },
      canvas: {
        width: canvas.width,
        height: canvas.height,
        rect: rectOf(canvas),
        hash: view.hash(),
        state: view.snapshot(),
      },
      boxes,
      styles,
      text,
      drawerText: (body.textContent || '').replace(/\s+/g, ' ').trim(),
      drawerInnerText: body.innerText,
      sectionTitles,
      figureCount,
      svgNodeCount,
    };
  }

  return {
    variant,
    view,
    setSpeed,
    freezeForAlignment,
    alignmentSnapshot,
    syncSpeedLabel,
  };
}

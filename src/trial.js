// 试姿视图控制器：权限状态机（请求中 / 允许 / 拒绝 / 设备不可用）、
// 摄像头与本地样片互切、中途返回与重复开启的资源回收。
// 本模块只在用户点击明确发起动作后才被 explain.js 动态 import。
import { AlignmentStage } from './alignment.js';
import { CameraSource, CameraPermissionError } from './camera.js';
import { SampleSource } from './sample-source.js';
import { settings } from './store.js';
import { recommendWithAlignment } from './recommend.js';
import { paintResult } from './result-view.js';
import { mark, registry } from './telemetry.js';

const PILL_TEXT = {
  requesting: '等待浏览器授权…',
  denied: '权限被拒绝',
  unavailable: '设备不可用',
  live: '姿势对齐中',
  sample: '本地样片回放中',
};

const PANEL_IDS = {
  requesting: 'fsm-requesting',
  denied: 'fsm-denied',
  unavailable: 'fsm-unavailable',
  live: 'fsm-live',
  sample: 'fsm-sample',
};

function $(id) {
  return document.getElementById(id);
}

export async function launchTrial(entry) {
  const viewTrial = $('view-trial');
  const viewExplain = $('view-explain');
  viewExplain.hidden = true;
  viewTrial.hidden = false;
  document.body.dataset.view = 'trial';
  window.scrollTo({ top: 0 });

  const controller = createTrialController();
  mark('trial:launch', { entry });
  if (entry === 'sample') {
    void controller.openSample();
  } else {
    void controller.openCamera();
  }
  return controller;
}

function createTrialController() {
  const els = {
    viewTrial: $('view-trial'),
    viewExplain: $('view-explain'),
    video: $('stage-video'),
    canvas: $('overlay-canvas'),
    back: $('btn-back-explain'),
    sourceCamera: $('source-camera'),
    sourceSample: $('source-sample'),
    phasePill: $('phase-pill'),
    spinner: $('stage-spinner'),
    placeholder: $('stage-placeholder'),
    placeholderText: $('stage-placeholder-text'),
    elapsed: $('request-elapsed'),
    deniedMessage: $('denied-message'),
    unavailableMessage: $('unavailable-message'),
    cameraTrackInfo: $('camera-track-info'),
    sampleInfo: $('sample-info'),
    cancel: $('btn-cancel-camera'),
    retry: $('btn-retry-camera'),
    sampleFallback: $('btn-use-sample-fallback'),
    height: $('trial-height'),
    distance: $('trial-distance'),
    purposeRadios: document.querySelectorAll('input[name="trial-purpose"]'),
    result: $('trial-result'),
    statusText: $('align-status-text'),
    score: $('align-score'),
    scoreBar: $('score-bar'),
    metricCoverage: $('metric-coverage'),
    metricCenter: $('metric-center'),
    metricTop: $('metric-top'),
    scoreInline: $('metric-score-inline'),
    timingList: $('timing-list'),
  };

  const abort = new AbortController();
  const signal = abort.signal;

  const stage = new AlignmentStage({
    video: els.video,
    canvas: els.canvas,
    onMetrics: handleMetrics,
  });
  stage.start();

  let camera = null;
  let sample = null;
  let currentSource = null; // 'camera' | 'sample'
  let gen = 0; // 异步世代：切换/关闭使旧回调失效
  let closed = false;
  let elapsedTimer = null;
  let elapsedStart = 0;
  let timingTimer = null;
  let lastAlignment = null;
  let lastResultKey = '';

  const unsubscribeSettings = settings.subscribe((s) => {
    syncSettingsInputs(s);
    renderRecommendation(lastAlignment, true);
  });

  timingTimer = setInterval(paintTimingList, 600);

  // ---------- DOM 接线 ----------
  els.back.addEventListener('click', () => close('back-explain'), { signal });
  els.cancel.addEventListener('click', () => close('cancel-while-requesting'), { signal });
  els.retry.addEventListener('click', () => void openCamera(), { signal });
  els.sampleFallback.addEventListener('click', () => void switchTo('sample'), { signal });
  els.sourceCamera.addEventListener('click', () => void switchTo('camera'), { signal });
  els.sourceSample.addEventListener('click', () => void switchTo('sample'), { signal });

  // 拒绝 / 不可用面板里的返回按钮（面板会切换，但按钮始终在试姿视图内）
  els.viewTrial.addEventListener(
    'click',
    (event) => {
      const backBtn = event.target.closest('[data-action="back-explain-top"]');
      if (backBtn) close('back-explain-from-panel');
    },
    { signal },
  );

  els.height.addEventListener(
    'input',
    () => settings.update({ heightCm: els.height.value }, { source: 'trial-height' }),
    { signal },
  );
  els.distance.addEventListener(
    'input',
    () => settings.update({ distanceCm: els.distance.value }, { source: 'trial-distance' }),
    { signal },
  );
  els.purposeRadios.forEach((radio) => {
    radio.addEventListener(
      'change',
      () => {
        if (radio.checked) settings.update({ purpose: radio.value }, { source: 'trial-purpose' });
      },
      { signal },
    );
  });

  // 结果卡片里的「采用建议距离」按钮（卡片会重绘，用事件委托）
  els.result.addEventListener(
    'click',
    (event) => {
      const btn = event.target.closest('[data-action="apply-suggested-distance"]');
      if (!btn) return;
      const distance = Number(btn.dataset.distance);
      if (Number.isFinite(distance)) settings.update({ distanceCm: distance }, { source: 'alignment-suggest' });
    },
    { signal },
  );

  window.addEventListener('pagehide', () => close('pagehide'), { signal });

  syncSettingsInputs(settings.get());
  setFsm('requesting' );
  els.placeholderText.textContent = '点击「用本机视频试一下」后，画面会出现在这里';
  els.placeholder.hidden = false;
  els.spinner.hidden = true;
  renderRecommendation(null, true);
  paintTimingList();

  // ---------- 状态展示 ----------
  function setFsm(state) {
    for (const [key, id] of Object.entries(PANEL_IDS)) {
      const panel = $(id);
      if (panel) panel.hidden = key !== state;
    }
    els.phasePill.textContent = PILL_TEXT[state] || state;
    els.phasePill.dataset.state = state;
    registry.phase = state;
    els.sourceCamera.classList.toggle('active', currentSource === 'camera');
    els.sourceSample.classList.toggle('active', currentSource === 'sample');
  }

  function startElapsed() {
    stopElapsed();
    elapsedStart = performance.now();
    els.elapsed.textContent = '0.0s';
    elapsedTimer = setInterval(() => {
      els.elapsed.textContent = `${((performance.now() - elapsedStart) / 1000).toFixed(1)}s`;
    }, 100);
  }

  function stopElapsed() {
    if (elapsedTimer) {
      clearInterval(elapsedTimer);
      elapsedTimer = null;
    }
  }

  function syncSettingsInputs(s) {
    if (document.activeElement !== els.height) els.height.value = s.heightCm;
    if (document.activeElement !== els.distance) els.distance.value = s.distanceCm;
    els.purposeRadios.forEach((radio) => {
      radio.checked = radio.value === s.purpose;
    });
  }

  function handleMetrics(m) {
    if (closed) return;
    lastAlignment = m;
    els.statusText.textContent = m.statusText;
    els.score.textContent = String(m.score);
    els.score.className = `align-score score-${m.status}`;
    els.scoreBar.style.width = `${m.score}%`;
    els.metricCoverage.textContent = `${Math.round(m.coverage * 100)}%`;
    els.metricCenter.textContent = `${Math.round(m.cx * 100)}%`;
    els.metricTop.textContent = `${Math.round(m.top * 100)}%`;
    if (els.scoreInline) els.scoreInline.textContent = String(m.score);
    renderRecommendation(m, false);
  }

  function renderRecommendation(alignment, force) {
    const s = settings.get();
    const key = `${s.heightCm}|${s.distanceCm}|${s.purpose}|${alignment?.status || '-'}|${
      alignment ? Math.round(alignment.score / 5) : '-'
    }`;
    if (!force && key === lastResultKey) return;
    lastResultKey = key;
    const r = recommendWithAlignment(s, alignment);
    paintResult(els.result, r, { compact: true });
  }

  function paintTimingList() {
    if (!els.timingList) return;
    const wanted = new Set([
      'trial:launch',
      'camera:request-start',
      'camera:request-ok',
      'camera:request-error',
      'camera:first-frame',
      'camera:stopped',
      'sample:load-start',
      'sample:loaded-metadata',
      'sample:playing',
      'sample:first-frame',
      'alignment:loop-start',
    ]);
    const rows = registry.events
      ? window.__mirrorLab.events.filter((e) => wanted.has(e.name)).slice(-8)
      : [];
    els.timingList.innerHTML = rows
      .map(
        (e) =>
          `<li><span class="timing-name">${e.name}</span><span class="timing-t">${Math.round(
            e.t,
          )} ms</span></li>`,
      )
      .join('');
  }

  // ---------- 来源生命周期 ----------
  function teardownSources(reason) {
    try {
      camera?.stop(reason);
    } catch (err) {
      mark('camera:stop-error', { message: err?.message || String(err) });
    }
    try {
      sample?.stop(els.video, reason);
    } catch (err) {
      mark('sample:stop-error', { message: err?.message || String(err) });
    }
    // 解除媒体元素对已停止流的引用，帮助解码器立即释放
    try {
      if (els.video.srcObject) els.video.srcObject = null;
    } catch {
      /* ignore */
    }
    camera = null;
    sample = null;
  }

  async function openCamera() {
    const myGen = ++gen;
    currentSource = 'camera';
    stage.setSourceKind('camera');
    els.placeholder.hidden = true;
    els.spinner.hidden = false;
    setFsm('requesting');
    startElapsed();
    mark('ui:camera-start', { gen: myGen });

    const source = new CameraSource();
    camera = source;

    try {
      const stream = await source.start({ isCancelled: () => closed || myGen !== gen });
      if (closed || myGen !== gen) {
        source.stop('stale-generation');
        return;
      }
      await source.attachTo(els.video);
      if (closed || myGen !== gen) {
        source.stop('stale-after-attach');
        return;
      }
      const ff = await stage.waitForFirstFrame(15000);
      if (closed || myGen !== gen) return;

      stopElapsed();
      mark('camera:first-frame', { how: ff.how });
      els.spinner.hidden = true;
      els.placeholder.hidden = true;
      const track = stream.getVideoTracks()[0];
      els.cameraTrackInfo.textContent = `${track?.label || '本机摄像头'} · ${
        stream.getVideoTracks().length
      } 条视频轨道 · 画面仅在本机处理`;
      setFsm('live');
      renderRecommendation(lastAlignment, true);
    } catch (err) {
      stopElapsed();
      if (closed || myGen !== gen) return;
      if (err instanceof CameraPermissionError && err.kind === 'cancelled') return;
      els.spinner.hidden = true;
      if (err instanceof CameraPermissionError && err.kind === 'denied') {
        els.deniedMessage.textContent =
          err.message || '浏览器或系统拒绝了摄像头权限，网页无法读取画面。';
        els.placeholderText.textContent = '摄像头权限未开启，可返回说明页用手动尺寸出建议';
        els.placeholder.hidden = false;
        setFsm('denied');
      } else {
        els.unavailableMessage.textContent =
          err?.message || '摄像头暂时不可用，可以改用内置本地样片演练同一套对齐。';
        els.placeholderText.textContent = '摄像头不可用，可切换到本地样片';
        els.placeholder.hidden = false;
        setFsm('unavailable');
      }
      renderRecommendation(lastAlignment, true);
    }
  }

  async function openSample() {
    const myGen = ++gen;
    currentSource = 'sample';
    stage.setSourceKind('sample');
    els.placeholder.hidden = true;
    els.spinner.hidden = false;
    setFsm('sample');
    mark('ui:sample-start', { gen: myGen });

    const source = new SampleSource();
    sample = source;
    try {
      const url = await source.attachTo(els.video);
      if (closed || myGen !== gen) return;
      const ff = await stage.waitForFirstFrame(8000);
      if (closed || myGen !== gen) return;
      mark('sample:first-frame', { how: ff.how, url });
      els.spinner.hidden = true;
      els.placeholder.hidden = true;
      const manifest = source.manifest;
      els.sampleInfo.textContent = manifest
        ? `${manifest.width}×${manifest.height} · ${manifest.fps}fps · ${manifest.frameCount} 帧 / ${manifest.durationSec}s，循环返放`
        : '内置合成样片，循环回放';
      setFsm('sample');
      renderRecommendation(lastAlignment, true);
    } catch (err) {
      if (closed || myGen !== gen) return;
      els.spinner.hidden = true;
      els.unavailableMessage.textContent = `本地样片播放失败：${err?.message || err}`;
      setFsm('unavailable');
      mark('sample:start-error', { message: err?.message || String(err) });
    }
  }

  async function switchTo(kind) {
    if (kind === currentSource && registry.phase !== 'requesting') {
      // 已在该来源且已出状态时无需重启；请求中重复点击则忽略。
      if (registry.phase === 'live' || registry.phase === 'sample') return;
    }
    mark('source:switch-request', { from: currentSource, to: kind });
    gen += 1; // 使任何在途的旧启动回调失效
    teardownSources(`switch-to-${kind}`);
    lastAlignment = null;
    // 切换瞬间先把 HUD 回到中性，避免旧来源的指标残留在新画面上
    els.statusText.textContent = '正在切换画面来源…';
    els.score.textContent = '--';
    els.score.className = 'align-score';
    els.scoreBar.style.width = '0%';
    els.metricCoverage.textContent = '--';
    els.metricCenter.textContent = '--';
    els.metricTop.textContent = '--';
    if (els.scoreInline) els.scoreInline.textContent = '--';
    if (kind === 'camera') {
      await openCamera();
    } else {
      await openSample();
    }
    mark('source:switch-done', { to: kind });
  }

  function close(reason) {
    if (closed) return;
    closed = true;
    gen += 1;
    stopElapsed();
    if (timingTimer) clearInterval(timingTimer);
    teardownSources(reason);
    stage.stop(reason);
    unsubscribeSettings();
    abort.abort();

    els.viewTrial.hidden = true;
    els.viewExplain.hidden = false;
    document.body.dataset.view = 'explain';
    window.scrollTo({ top: 0 });

    const snap = window.__mirrorLab.snapshot();
    mark('trial:closed', {
      reason,
      registry: {
        activeStreams: registry.activeStreams,
        liveTracks: registry.liveTracks,
        rafLoops: registry.rafLoops,
        stagesAlive: registry.stagesAlive,
        rafLoopStarts: registry.rafLoopStarts,
        rafLoopStops: registry.rafLoopStops,
      },
      lastEvents: snap.lastEvents.map((e) => e.name),
    });
  }

  return { openCamera, openSample, close };
}

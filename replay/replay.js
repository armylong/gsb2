/**
 * replay.js —— 回放场景引导与 DOM 接线。
 *
 * 本模块只被 replay.html 的内联模块动态 import，概况页 index.html
 * 永远不会请求它。画布渲染器（render/canvas-renderer.js）与画布底图
 * SVG 在本模块内再按需动态加载 / Image 拉取，形成清晰的拆包瀑布。
 */
import { ReplaySession, STATE } from './session.js';
import { formatClock, parseTimeInput, sampleAt } from '../shared/flight-data.js';

const STATE_UI = {
  [STATE.LOADING]: { badge: 'loading', text: '资源加载中…', btn: '加载中…' },
  [STATE.PLAYING]: { badge: 'playing', text: '播放中', btn: '❚❚ 暂停' },
  [STATE.PAUSED]: { badge: 'paused', text: '已暂停', btn: '▶ 播放' },
  [STATE.BG_PAUSED]: { badge: 'background-paused', text: '后台暂停 · 待继续', btn: '▶ 继续播放' },
  [STATE.ENDED]: { badge: 'ended', text: '回放结束', btn: '↺ 重播' },
};

const $ = (id) => document.getElementById(id);

export async function bootReplay() {
  if (window.__replaySession) {
    console.warn('[replay] session already exists, skip boot');
    return window.__replaySession;
  }

  const loadingLayer = $('loading-layer');
  const loadingText = $('loading-text');
  const canvas = $('profile-canvas');

  const showFatal = (err) => {
    console.error('[replay] boot failed:', err);
    window.__replayBootError = String(err?.stack || err?.message || err);
    loadingLayer.hidden = false;
    loadingLayer.innerHTML =
      `<div class="load-error"><strong>回放场景初始化失败</strong><br>` +
      `${escapeHtml(String(err?.message || err))}<br><br>` +
      `<a class="btn" href="./index.html">← 返回数据概况</a> ` +
      `<button class="btn" type="button" id="retry-load">重新加载</button></div>`;
    $('retry-load')?.addEventListener('click', () => location.reload());
  };

  let session;
  try {
    loadingText.textContent = '正在读取同源数据…';
    const dataRes = await fetch('./data/flight-session.json', { cache: 'no-store' });
    if (!dataRes.ok) throw new Error(`数据请求失败 HTTP ${dataRes.status}`);
    const dataset = await dataRes.json();
    window.__replayDataset = dataset;

    loadingText.textContent = '正在加载画布渲染模块与底图资源…';
    const { CanvasRenderer } = await import('./render/canvas-renderer.js');
    const renderer = new CanvasRenderer(canvas, './replay/assets/profile-backdrop.svg');
    await renderer.init();
    renderer.setDataset(dataset);

    const els = collectEls();
    let lastEventSeq = 0;
    let scrubDragging = false;

    session = new ReplaySession({ dataset, renderer });
    window.__replaySession = session; // 构造器内也会挂一次，这里保持同一引用

    wireControls(session, els, () => scrubDragging, (v) => { scrubDragging = v; });
    renderPhaseChips(dataset, els.phaseChips, session);
    bindKeyboard(session);

    // 10Hz UI 推送（会话内部定时器驱动，回调收到 session，这里取快照）
    session.onUiPush = (sess) => {
      const snap = sess.snapshot();
      pushUi(snap, els, scrubDragging);
      lastEventSeq = appendNewEvents(snap.events, els.eventLog, lastEventSeq);
      if (session.ready) {
        loadingLayer.hidden = true;
        els.playBtn.disabled = false;
        els.speedSelect.disabled = false;
        els.seekInput.disabled = false;
        els.seekGo.disabled = false;
        els.scrub.disabled = false;
        els.phaseChips.querySelectorAll('.phase-chip').forEach((b) => { b.disabled = false; });
      }
    };

    await session.initFromQuery();
    window.__replayReady = true;
    console.info('[replay] boot complete', session.instanceId, 'asset=', renderer.assetLoaded);
    return session;
  } catch (err) {
    showFatal(err);
    throw err;
  }
}

function collectEls() {
  return {
    badge: $('state-badge'),
    stateText: $('state-text'),
    playBtn: $('play-toggle'),
    speedSelect: $('speed-select'),
    seekInput: $('seek-input'),
    seekGo: $('seek-go'),
    scrub: $('scrub'),
    timeCurrent: $('time-current'),
    timeDuration: $('time-duration'),
    phaseChips: $('phase-chips'),
    notice: $('notice-bar'),
    autoResume: $('auto-resume'),
    hud: {
      time: $('hud-time'), alt: $('hud-alt'), vs: $('hud-vs'),
      ias: $('hud-ias'), hdg: $('hud-hdg'), phase: $('hud-phase'),
    },
    diag: {
      t: $('diag-t'), state: $('diag-state'), speed: $('diag-speed'),
      fps: $('diag-fps'), drift: $('diag-drift'), seek: $('diag-seek'),
      instance: $('diag-instance'), spark: $('gap-spark'),
    },
    cycleLog: $('cycle-log'),
    cycleCount: $('cycle-count'),
    eventLog: $('event-log'),
  };
}

/* ---------------- 控件接线 ---------------- */

function wireControls(session, els, isDragging, setDragging) {
  els.timeDuration.textContent = formatClock(session.clock.duration);
  els.scrub.max = String(session.clock.duration);

  els.playBtn.addEventListener('click', () => session.togglePlay());

  els.speedSelect.addEventListener('change', () => {
    session.setSpeed(Number(els.speedSelect.value), 'select');
  });

  const commitSeekInput = () => {
    const v = parseTimeInput(els.seekInput.value);
    if (Number.isNaN(v)) {
      els.seekInput.classList.add('invalid');
      els.seekInput.title = '请输入秒数（如 750）或 mm:ss（如 12:30）';
      return;
    }
    els.seekInput.classList.remove('invalid');
    session.seekTo(v, 'input');
    els.seekInput.blur();
  };
  els.seekGo.addEventListener('click', commitSeekInput);
  els.seekInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') { e.preventDefault(); commitSeekInput(); }
    if (e.key === 'Escape') { els.seekInput.value = ''; els.seekInput.classList.remove('invalid'); els.seekInput.blur(); }
  });

  els.scrub.addEventListener('pointerdown', () => setDragging(true));
  els.scrub.addEventListener('input', () => {
    setDragging(true);
    session.seekTo(Number(els.scrub.value), 'scrub', { log: false });
  });
  els.scrub.addEventListener('change', () => {
    session.seekTo(Number(els.scrub.value), 'scrub-commit');
    setDragging(false);
  });
  els.scrub.addEventListener('pointerup', () => setTimeout(() => setDragging(false), 0));
  els.scrub.addEventListener('blur', () => setDragging(false));

  els.autoResume.addEventListener('change', () => session.setAutoResume(els.autoResume.checked));
}

function renderPhaseChips(dataset, container, session) {
  container.innerHTML = '';
  for (const p of dataset.phases) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'phase-chip';
    btn.dataset.phaseId = p.id;
    btn.disabled = true;
    btn.textContent = `${p.label} ${formatClock(p.start, false)}`;
    btn.title = `跳到 ${formatClock(p.start)} 并播放`;
    btn.addEventListener('click', () => {
      session.seekTo(p.start, 'phase-chip');
      session.startPlayback('phase-chip');
    });
    container.appendChild(btn);
  }
}

function bindKeyboard(session) {
  document.addEventListener('keydown', (e) => {
    const target = e.target;
    if (target && target.closest && target.closest('input, select, textarea, button, a, [contenteditable="true"]')) return;
    if (e.code === 'Space') {
      e.preventDefault();
      session.togglePlay();
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      session.seekTo(session.clock.t - (e.shiftKey ? 10 : 5), 'keyboard');
    } else if (e.key === 'ArrowRight') {
      e.preventDefault();
      session.seekTo(session.clock.t + (e.shiftKey ? 10 : 5), 'keyboard');
    } else if (e.key === 'Home') {
      e.preventDefault();
      session.seekTo(0, 'keyboard');
    } else if (e.key === 'End') {
      e.preventDefault();
      session.seekTo(session.clock.duration, 'keyboard');
    }
  });
}

/* ---------------- 10Hz UI 推送 ---------------- */

function pushUi(snap, els, scrubDragging) {
  const ui = STATE_UI[snap.state] || STATE_UI[STATE.LOADING];

  els.badge.dataset.state = snap.state;
  els.stateText.textContent = ui.text;
  els.playBtn.textContent = ui.btn;
  els.playBtn.disabled = snap.state === STATE.LOADING;

  const sample = sampleAt(window.__replayDataset.samples, snap.t);
  if (sample) {
    const phase = window.__replayDataset.phases[sample.phaseIndex];
    els.hud.time.textContent = formatClock(snap.t);
    els.hud.alt.textContent = `${sample.alt.toFixed(1)} m`;
    els.hud.vs.textContent = `${sample.vs > 0 ? '+' : ''}${sample.vs.toFixed(2)} m/s`;
    els.hud.ias.textContent = `${sample.ias.toFixed(0)} km/h`;
    els.hud.hdg.textContent = `${Math.round(sample.hdg)}°`;
    els.hud.phase.textContent = phase ? phase.label : '—';
    els.timeCurrent.textContent = formatClock(snap.t);
  }

  if (document.activeElement !== els.scrub && !scrubDragging) {
    els.scrub.value = String(snap.t);
  }

  els.diag.t.textContent = `${snap.t.toFixed(1)} s · ${formatClock(snap.t)}`;
  els.diag.state.textContent = ui.text + (snap.activeLoop ? ' · rAF 运行中' : ' · rAF 已停止');
  els.diag.speed.textContent = `${snap.speed}×`;
  els.diag.fps.textContent = `${snap.fps ? snap.fps.toFixed(0) : '—'}fps · 峰${snap.gapMaxRecent.toFixed(0)}ms · 帧耗${snap.renderMsEma.toFixed(2)}ms`;
  const drift = snap.driftMs;
  els.diag.drift.textContent = `${drift > 0 ? '+' : ''}${drift.toFixed(1)} ms（绝对锚点 − 逐帧累加）`;
  els.diag.drift.style.color = Math.abs(drift) > 100 ? 'var(--critical)' : 'var(--ink)';
  els.diag.seek.textContent = snap.lastSeek
    ? `${snap.lastSeek.requested.toFixed(1)} → ${snap.lastSeek.actual.toFixed(1)}s${snap.lastSeek.clamped ? ' · 已钳制' : ''}（${snap.lastSeek.source}）`
    : '—';
  els.diag.instance.textContent = `1 个实例 / 活动循环 ${snap.activeLoop}`;

  drawGapSpark(els.diag.spark, snap.recentGaps);
  renderCycleLog(els.cycleLog, els.cycleCount, snap.cycles);
  updateNotice(els.notice, snap);
  updateActiveChip(els.phaseChips, snap.t, window.__replayDataset.phases);
}

function appendNewEvents(events, logEl, lastSeq) {
  let seq = lastSeq;
  for (const ev of events) {
    if (ev.seq <= seq) continue;
    const li = document.createElement('li');
    li.className = `ev-${ev.kind}`;
    li.dataset.seq = ev.seq;
    li.innerHTML = `<span class="ev-time">${escapeHtml(ev.wall)}</span>${escapeHtml(ev.message)}`;
    logEl.appendChild(li);
    seq = ev.seq;
  }
  while (logEl.children.length > 80) logEl.removeChild(logEl.firstChild);
  logEl.scrollTop = logEl.scrollHeight;
  return seq;
}

function renderCycleLog(logEl, countEl, cycles) {
  countEl.textContent = String(cycles.length);
  if (cycles.length === 0) {
    const placeholder = logEl.querySelector('.muted');
    if (!placeholder) logEl.innerHTML = '<li class="muted">尚未发生隐藏/恢复周期。切换到其他标签页再切回，这里会记录每个周期的冻结时刻、后台时长与恢复帧停顿。</li>';
    return;
  }
  const sig = cycles.map((c) =>
    `${c.index}:${c.hideDurationMs}:${c.firstFrameAfterRestoreMs}:${c.maxGapFirst2sMs}:${c.frames}:${c.autoResumed ? 1 : 0}:${c.manualResumeAtPerf != null ? 1 : 0}`).join('|');
  if (logEl.dataset.sig === sig) return;
  logEl.dataset.sig = sig;
  logEl.innerHTML = '';
  for (const c of cycles) {
    const li = document.createElement('li');
    li.className = c.restoreAtPerf != null ? 'cycle-restored' : 'cycle-hidden';
    const resumed = c.autoResumed
      ? '<span class="cycle-state ok">已自动续播</span>'
      : c.manualResumeAtPerf != null
        ? '<span class="cycle-state ok">已手动继续</span>'
        : c.restoreAtPerf != null
          ? '<span class="cycle-state warn">保持暂停</span>'
          : '<span class="cycle-state warn">后台中…</span>';
    const cell = (label, value) =>
      `<span class="m-cell"><span>${label}</span><b>${value}</b></span>`;
    li.innerHTML =
      `<div class="cycle-title"><span>周期 #${c.index} · 隐藏于 ${escapeHtml(c.hiddenWall)}</span>${resumed}</div>` +
      `<div class="cycle-metrics">` +
      cell('冻结 t', `${c.tAtHide?.toFixed(1) ?? '—'}s`) +
      cell('恢复 t', c.tAtRestore != null ? `${c.tAtRestore.toFixed(1)}s` : '—') +
      cell('后台时长', c.hideDurationMs != null ? `${c.hideDurationMs}ms` : '—') +
      cell('恢复首帧', c.autoResumed
        ? (c.firstFrameAfterRestoreMs != null ? `${c.firstFrameAfterRestoreMs}ms` : '—')
        : (c.manualResumeAtPerf != null && c.restoreAtPerf != null
          ? `手动+${Math.round(c.manualResumeAtPerf - c.restoreAtPerf)}ms`
          : '未续播')) +
      cell('前2s峰隔', c.maxGapFirst2sMs ? `${c.maxGapFirst2sMs}ms` : '—') +
      cell('最大帧隔', `${c.maxGapMs ?? 0}ms`) +
      cell('可见帧', String(c.frames)) +
      cell('长帧/长任务', `${c.longGaps.length} / ${c.longTasks.length}`) +
      `</div>`;
    logEl.appendChild(li);
  }
}

function updateNotice(notice, snap) {
  if (snap.state === STATE.BG_PAUSED) {
    const c = snap.cycles[snap.cycles.length - 1];
    const dwell = c?.hideDurationMs != null ? `后台停留 ${(c.hideDurationMs / 1000).toFixed(1)}s` : '标签页在后台';
    notice.hidden = false;
    notice.className = 'notice-bar warn';
    notice.textContent =
      `标签页切到后台期间，视觉更新已暂停：逻辑时间冻结在 ${formatClock(snap.t)}（${dwell}，不计入回放）。` +
      `重新可见后状态为「后台暂停」，时间与暂停原因见右侧周期记录；点「▶ 继续播放」恢复，或勾选「切回前台后自动继续」。`;
  } else if (snap.state === STATE.PAUSED) {
    notice.hidden = false;
    notice.className = 'notice-bar info';
    notice.textContent = `已手动暂停在 ${formatClock(snap.t)}；可拖动时间轴、输入时刻或点击阶段 chips 跳转。`;
  } else if (snap.state === STATE.ENDED) {
    notice.hidden = false;
    notice.className = 'notice-bar info';
    notice.textContent = '本次回放已到达终点；点「↺ 重播」从头开始，或拖回任意时刻。';
  } else {
    notice.hidden = true;
    notice.textContent = '';
  }
}

function updateActiveChip(container, t, phases) {
  let activeId = null;
  for (const p of phases) if (t >= p.start && t < p.end) activeId = p.id;
  if (t >= phases[phases.length - 1].end) activeId = phases[phases.length - 1].id;
  container.querySelectorAll('.phase-chip').forEach((b) => {
    b.classList.toggle('active', b.dataset.phaseId === activeId);
  });
}

/* ---------------- 帧间隔火花线 ---------------- */

function drawGapSpark(canvas, gaps) {
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const w = canvas.clientWidth || 260;
  const h = canvas.clientHeight || 44;
  if (canvas.width !== Math.round(w * dpr)) {
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);
  ctx.fillStyle = '#f4f3ee';
  ctx.fillRect(0, 0, w, h);

  const threshold = 50;
  const maxV = Math.max(threshold * 1.4, ...(gaps.length ? gaps : [16]));
  const yOf = (v) => h - 6 - (Math.min(v, maxV) / maxV) * (h - 12);

  ctx.strokeStyle = 'rgba(208,59,59,0.55)';
  ctx.lineWidth = 1;
  ctx.setLineDash([3, 3]);
  ctx.beginPath();
  ctx.moveTo(0, yOf(threshold));
  ctx.lineTo(w, yOf(threshold));
  ctx.stroke();
  ctx.setLineDash([]);

  if (gaps.length < 2) {
    ctx.fillStyle = '#898781';
    ctx.font = '10px system-ui';
    ctx.textAlign = 'center';
    ctx.fillText('帧间隔采样中…', w / 2, h / 2 + 3);
    return;
  }
  const stepX = w / 59;
  ctx.beginPath();
  gaps.forEach((g, i) => {
    const x = w - (gaps.length - 1 - i) * stepX;
    const y = yOf(g);
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#2a78d6';
  ctx.lineWidth = 1.6;
  ctx.stroke();
  gaps.forEach((g, i) => {
    if (g > threshold) {
      const x = w - (gaps.length - 1 - i) * stepX;
      ctx.beginPath();
      ctx.arc(x, yOf(g), 2.4, 0, Math.PI * 2);
      ctx.fillStyle = '#d03b3b';
      ctx.fill();
    }
  });
}

function escapeHtml(s) {
  return String(s).replace(/[&<>"']/g, (ch) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[ch]));
}

window.bootReplay = bootReplay;

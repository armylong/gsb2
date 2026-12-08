// Page orchestrator. The first screen only requests the course list; the player
// module, the cue helpers and every subtitle file are fetched on demand, after a
// short is opened.

// --- event probe -----------------------------------------------------------
// The same timing record the page uses for its inspector is exposed on
// window.__probe, so the real-Chrome flow test can read exactly what happened.
const probeStart = performance.now();
const probeEvents = [];
const probe = {
  push(kind, detail = {}) {
    probeEvents.push({
      seq: probeEvents.length + 1,
      kind,
      wallMs: Math.round((performance.now() - probeStart) * 10) / 10,
      wallAbsMs: Math.round(performance.now() * 10) / 10,
      ...detail,
    });
  },
  reset() { probeEvents.length = 0; },
  snapshot() { return { startMark: probeStart, events: probeEvents.map((e) => ({ ...e })) }; },
  get events() { return probeEvents; },
};
window.__probe = probe;

// Cue helpers are loaded together with the player, not on the first screen.
let cueFns = null;

const $ = (id) => document.getElementById(id);

const ui = {
  catalog: $('catalog'),
  courseList: $('course-list'),
  catalogHint: $('catalog-hint'),
  playerSection: $('player-section'),
  playerTitle: $('player-title'),
  playerMeta: $('player-meta'),
  back: $('btn-back'),
  video: $('video'),
  captionLayer: $('caption-layer'),
  stageBadge: $('stage-badge'),
  play: $('btn-play'),
  pause: $('btn-pause'),
  seek: $('seek'),
  timeReadout: $('time-readout'),
  toggleSubtitles: $('toggle-subtitles'),
  toggleTranscript: $('toggle-transcript'),
  langRow: $('lang-row'),
  transcriptPanel: $('transcript-panel'),
  transcriptStatus: $('transcript-status'),
  transcriptList: $('transcript-list'),
  subtitleStatus: $('subtitle-status'),
  retry: $('btn-retry'),
  inspectorTime: $('inspector-time'),
  inspectorLang: $('inspector-lang'),
  inspectorCue: $('inspector-cue'),
  inspectorLoad: $('inspector-load'),
  inspectorFirst: $('inspector-first'),
  netLabel: $('net-label'),
  netFast: $('btn-fast'),
  netSlow: $('btn-slow'),
  loadNote: $('load-note'),
  frameClock: $('frame-clock'),
  replayPanel: $('replay-panel'),
  replayBtn: $('btn-replay'),
  replayLog: $('replay-log'),
};

const app = {
  courses: null,
  course: null,
  player: null,
  subs: null,
  unsubTick: null,
  unsubState: null,
  unsubPlayerState: null,
  renderedCueKey: '',
  cuesCacheKey: '',
  firstCorrect: null,
  langStartedAt: null,
  langButtons: new Map(),
  disposed: false,
};

/* ------------------------------------------------------------------ utils */

function formatClock(t) {
  const total = Math.max(0, Number.isFinite(t) ? t : 0);
  const m = Math.floor(total / 60);
  const s = total - m * 60;
  return `${m}:${s < 10 ? '0' : ''}${s.toFixed(1)}`;
}

function formatDuration(seconds) {
  const s = Math.round(Number(seconds) || 0);
  const m = Math.floor(s / 60);
  const rest = s % 60;
  return `${m}:${rest < 10 ? '0' : ''}${rest}`;
}

function setBadge(text, tone = '') {
  if (!text) {
    ui.stageBadge.hidden = true;
    ui.stageBadge.textContent = '';
    return;
  }
  ui.stageBadge.hidden = false;
  ui.stageBadge.textContent = text;
  ui.stageBadge.className = `stage-badge ${tone}`.trim();
}

/* ---------------------------------------------------------------- catalog */

async function loadCourses() {
  probe.push('catalog.request');
  const res = await fetch('/api/courses', { cache: 'no-store' });
  if (!res.ok) throw new Error(`course list failed: HTTP ${res.status}`);
  const data = await res.json();
  probe.push('catalog.loaded', { courses: Array.isArray(data.courses) ? data.courses.length : 0 });
  return data.courses ?? [];
}

function renderCatalog(courses) {
  ui.courseList.innerHTML = '';
  ui.courseList.setAttribute('aria-busy', 'false');
  if (!courses.length) {
    const li = document.createElement('li');
    li.className = 'placeholder';
    li.textContent = '课程列表为空。';
    ui.courseList.append(li);
    return;
  }
  for (const course of courses) {
    const li = document.createElement('li');
    li.className = 'course-card';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'course-open';
    btn.dataset.courseId = course.id;
    btn.innerHTML = `
      <span class="course-main">
        <span class="course-name"></span>
      </span>
      <span class="course-side">
        <span class="course-dur"></span>
        <span class="course-enter">进入短片 →</span>
      </span>`;
    btn.querySelector('.course-name').textContent = course.title;
    btn.querySelector('.course-dur').textContent = formatDuration(course.duration);
    btn.addEventListener('click', () => openCourse(course));
    li.append(btn);
    ui.courseList.append(li);
  }
  probe.push('catalog.rendered', { courses: courses.length });
}

/* ----------------------------------------------------------------- opening */

async function openCourse(course) {
  if (app.course && app.course.id === course.id) return;
  closeCourse({ silent: true });

  app.course = course;
  probe.push('course.open', { courseId: course.id, title: course.title });
  ui.catalog.hidden = true;
  ui.playerSection.hidden = false;
  ui.playerTitle.textContent = course.title;
  ui.playerMeta.textContent = `${course.title} · 时长 ${formatDuration(course.duration)}`;
  ui.loadNote.textContent = '已进入短片：开始分时加载播放器与字幕';
  ui.captionLayer.hidden = !ui.toggleSubtitles.checked;
  ui.captionLayer.innerHTML = '';
  app.renderedCueKey = '';

  // Staged loading: the player module and the media come first. Only after
  // metadata is in hand does the proofreading module load, and only after that
  // is the selected language's subtitle file requested.
  probe.push('module.player.import');
  const [{ createPlayer }, helpers] = await Promise.all([
    import('./player.js'),
    import('./misc.js'),
  ]);
  cueFns = helpers;
  probe.push('module.player.ready', {});

  app.player = createPlayer({ video: ui.video, probe });

  let meta;
  try {
    meta = await app.player.load(`/media/${course.id}.mp4`);
    probe.push('player.ready', { courseId: course.id, duration: Math.round(meta.duration * 100) / 100 });
  } catch (err) {
    probe.push('player.loadFailed', { message: err.message });
    setBadge('短片文件加载失败', 'error');
    ui.subtitleStatus.textContent = '短片无法播放，字幕暂不可用';
    ui.subtitleStatus.className = 'foot-status error';
    return;
  }

  probe.push('module.subtitles.import');
  const { createSubtitleController } = await import('./subtitles.js');
  probe.push('module.subtitles.ready', {});

  renderLanguageButtons(course);

  app.subs = createSubtitleController({
    courseId: course.id,
    languages: course.languages,
    initialLang: course.languages[0].code,
    probe,
    getVideoTime: () => ui.video.currentTime,
  });

  app.unsubState = app.subs.onState((state, evt) => onSubtitleState(state, evt));
  app.unsubTick = app.player.onTick(onPlayerTick);
  app.unsubPlayerState = app.player.onState(onPlayerState);

  app.firstCorrect = null;
  app.firstCorrectLog = [];
  app.langStartedAt = performance.now();
  ui.inspectorFirst.textContent = '等待首次正确显示…';
  ui.inspectorFirst.className = 'inspector-value mono';
  ui.replayLog.innerHTML = '<li class="placeholder">尚未重放。</li>';
  ui.replayBtn.disabled = false;
  app.replaying = false;
  app.lastCueKey = null;

  wireTransport();

  const first = course.languages[0];
  probe.push('language.initial', { lang: first.code, label: first.label });
  setBadge(`正在加载 ${first.label} 字幕…`, 'loading');
}

function closeCourse({ silent = false } = {}) {
  if (app.unsubTick) app.unsubTick();
  if (app.unsubState) app.unsubState();
  if (app.unsubPlayerState) app.unsubPlayerState();
  app.unsubTick = null;
  app.unsubState = null;
  app.unsubPlayerState = null;
  if (app.subs) app.subs.dispose();
  if (app.player) app.player.dispose();
  app.subs = null;
  app.player = null;
  app.course = null;
  app.firstCorrect = null;
  app.langButtons.clear();
  ui.langRow.querySelectorAll('.lang-btn').forEach((b) => b.remove());
  ui.captionLayer.innerHTML = '';
  ui.transcriptList.innerHTML = '';
  ui.retry.hidden = true;
  if (!silent) probe.push('course.close', {});
}

function renderLanguageButtons(course) {
  ui.langRow.querySelectorAll('.lang-btn').forEach((b) => b.remove());
  app.langButtons.clear();
  for (const lang of course.languages) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'lang-btn';
    btn.dataset.lang = lang.code;
    btn.setAttribute('aria-pressed', 'false');
    btn.innerHTML = `<span class="lang-label"></span><span class="lang-state"></span>`;
    btn.querySelector('.lang-label').textContent = lang.label;
    btn.querySelector('.lang-state').textContent = '待加载';
    btn.addEventListener('click', () => {
      app.langStartedAt = performance.now();
      app.firstCorrect = null;
      ui.inspectorFirst.textContent = '等待该语言首次正确显示…';
      probe.push('language.click', { lang: lang.code, label: lang.label, videoTime: round3(ui.video.currentTime) });
      app.subs?.select(lang.code);
    });
    app.langButtons.set(lang.code, btn);
    ui.langRow.append(btn);
  }
}

/* --------------------------------------------------------------- transport */

let transportWired = false;

function wireTransport() {
  if (transportWired) return;
  transportWired = true;

  ui.play.disabled = false;
  ui.pause.disabled = false;
  ui.seek.disabled = false;

  ui.play.addEventListener('click', () => {
    probe.push('ui.play.click', { videoTime: round3(ui.video.currentTime) });
    app.player?.play();
  });
  ui.pause.addEventListener('click', () => {
    probe.push('ui.pause.click', { videoTime: round3(ui.video.currentTime) });
    app.player?.pause();
  });
  ui.seek.addEventListener('input', () => {
    const value = Number(ui.seek.value);
    if (!Number.isFinite(value)) return;
    app.player?.seek(value);
  });
  ui.toggleSubtitles.addEventListener('change', () => {
    probe.push('ui.subtitles.toggle', { visible: ui.toggleSubtitles.checked });
    ui.captionLayer.hidden = !ui.toggleSubtitles.checked;
  });
  ui.toggleTranscript.addEventListener('change', () => {
    probe.push('ui.transcript.toggle', { visible: ui.toggleTranscript.checked });
    ui.transcriptPanel.hidden = !ui.toggleTranscript.checked;
  });
  ui.retry.addEventListener('click', () => {
    app.langStartedAt = performance.now();
    app.firstCorrect = null;
    probe.push('ui.retry.click', { videoTime: round3(ui.video.currentTime) });
    ui.inspectorFirst.textContent = '重试中，等待字幕回到当前秒…';
    app.subs?.retry();
  });
  ui.replayBtn.addEventListener('click', () => {
    if (app.replaying) return;
    runReplay().catch((err) => {
      probe.push('replay.error', { message: err.message });
      app.replaying = false;
      ui.replayBtn.disabled = false;
    });
  });
  ui.back.addEventListener('click', () => {
    closeCourse();
    ui.playerSection.hidden = true;
    ui.catalog.hidden = false;
    ui.loadNote.textContent = '已返回课程列表';
    probe.push('nav.back', {});
  });
}

function onPlayerState(state) {
  if (!app.player) return;
  const duration = Number.isFinite(state.duration) ? state.duration : 0;
  ui.seek.max = String(duration);
  if (document.activeElement !== ui.seek) ui.seek.value = String(state.time);
  ui.timeReadout.textContent = `${formatClock(state.time)} / ${formatClock(duration)}`;
  ui.play.disabled = !state.ready || !state.paused;
  ui.pause.disabled = !state.ready || state.paused;
}

/* ---------------------------------------------------------------- captions */

function onPlayerTick(state) {
  const subs = app.subs;
  if (!subs) return;
  const info = subs.getState();

  ui.inspectorTime.textContent = `${round3(state.time).toFixed(3)} s`;
  ui.frameClock.textContent = `${round3(state.time).toFixed(2)} s`;
  ui.inspectorLang.textContent = info.activeLang
    ? `${info.activeLabel}（${info.activeLang}）`
    : info.desiredLang
      ? `已选 ${info.desiredLabel}，尚未显示`
      : '—';
  ui.seek.max = String(state.duration || app.course?.duration || 0);
  if (document.activeElement !== ui.seek) {
    ui.seek.value = String(state.time);
  }
  ui.timeReadout.textContent = `${formatClock(state.time)} / ${formatClock(state.duration || app.course?.duration || 0)}`;

  ui.captionLayer.hidden = !ui.toggleSubtitles.checked;
  const cues = info.cues;
  const active = cueFns ? cueFns.activeCuesAt(cues, state.time) : [];
  const primary = cueFns ? cueFns.primaryCueAt(cues, state.time) : null;
  renderCaption(active, info);
  markTranscriptCurrent(primary ? primary.id : null, info);
  updateInspectorCue(info, primary);

  // The milestone: a cue from exactly the selected language is on screen at the
  // current playhead, after every earlier selection has been cleared away.
  if (
    app.firstCorrect == null &&
    ui.toggleSubtitles.checked &&
    info.activeLang === info.desiredLang &&
    info.status === 'ready' &&
    primary
  ) {
    noteFirstCorrect(info, primary, state.time);
  }
}

function round3(n) {
  return Math.round(n * 1000) / 1000;
}

function renderCaption(cues, info) {
  const key = cues.length
    ? `${info.activeLang}|${cues.map((c) => `${c.id}@${c.start}`).join(',')}|${cues.map((c) => c.text).join('¶')}`
    : '';
  if (key === app.renderedCueKey) return;
  app.renderedCueKey = key;
  if (!cues.length) {
    ui.captionLayer.innerHTML = '';
    if (info.desiredLang && info.activeLang !== info.desiredLang) {
      // Loading/error states are surfaced by the badge; keep the frame caption-free
      // rather than showing another language's text.
    }
    return;
  }
  ui.captionLayer.innerHTML = '';
  for (const cue of cues) {
    const line = document.createElement('span');
    line.className = 'caption-line';
    line.textContent = cue.text;
    ui.captionLayer.append(line);
  }
}

function noteFirstCorrect(info, cue, videoTime) {
  const nowMs = performance.now();
  app.firstCorrect = {
    lang: info.activeLang,
    label: info.activeLabel,
    cueId: cue.id,
    text: cue.text,
    videoTime: round3(videoTime),
    atWallMs: Math.round(nowMs * 10) / 10,
    sinceLangSelectMs:
      app.langStartedAt == null ? null : Math.round((nowMs - app.langStartedAt) * 10) / 10,
    sinceLoadedMs:
      app.langLoadedAt == null ? null : Math.round((nowMs - app.langLoadedAt) * 10) / 10,
  };
  (app.firstCorrectLog ??= []).push({ ...app.firstCorrect });
  probe.push('caption.firstCorrect', { ...app.firstCorrect });
  const latency = app.firstCorrect.sinceLangSelectMs;
  ui.inspectorFirst.textContent = `${latency == null ? '—' : `${latency} ms`} · ${info.activeLabel} · ${cue.text}`;
  ui.inspectorFirst.className = 'inspector-value mono ok';
  setBadge(null);
}

/* ---------------------------------------------------------- subtitle state */

function onSubtitleState(info, evt) {
  for (const [code, entry] of Object.entries(info.langStatus)) {
    const btn = app.langButtons.get(code);
    if (!btn) continue;
    btn.setAttribute('aria-pressed', String(code === info.desiredLang));
    const stateEl = btn.querySelector('.lang-state');
    stateEl.textContent = entry === 'ready' ? '已载入' : entry === 'loading' ? '加载中' : entry === 'error' ? '失败' : '待加载';
  }
  ui.inspectorLang.textContent = info.activeLang
    ? `${info.activeLabel}（${info.activeLang}）`
    : info.desiredLang
      ? `已选 ${info.desiredLabel}，尚未显示`
      : '—';

  renderTranscript(info);

  switch (info.status) {
    case 'loading':
      ui.subtitleStatus.textContent = `正在加载 ${info.desiredLabel} 字幕…`;
      ui.subtitleStatus.className = 'foot-status';
      ui.transcriptStatus.textContent = '加载中';
      ui.transcriptStatus.className = 'transcript-status loading';
      setBadge(`正在加载 ${info.desiredLabel} 字幕…`, 'loading');
      ui.retry.hidden = true;
      break;
    case 'ready':
      ui.subtitleStatus.textContent = `${info.desiredLabel} 字幕已就绪（${info.cues.length} 条）`;
      ui.subtitleStatus.className = 'foot-status';
      ui.transcriptStatus.textContent = `已载入 ${info.cues.length} 条`;
      ui.transcriptStatus.className = 'transcript-status ok';
      ui.retry.hidden = true;
      if (info.activeLang === info.desiredLang) setBadge(null);
      break;
    case 'error':
      ui.subtitleStatus.textContent = `${info.desiredLabel} 字幕加载失败：${info.error}`;
      ui.subtitleStatus.className = 'foot-status error';
      ui.transcriptStatus.textContent = '失败';
      ui.transcriptStatus.className = 'transcript-status error';
      ui.retry.hidden = false;
      setBadge(`${info.desiredLabel} 字幕加载失败，播放继续`, 'error');
      break;
    default:
      break;
  }

  ui.inspectorLoad.textContent = languageLoadSummary(info);
  ui.inspectorLoad.className = 'inspector-value';
  if (info.status === 'error') ui.inspectorLoad.className = 'inspector-value error';
  if (info.status === 'ready') ui.inspectorLoad.className = 'inspector-value ok';

  // A language switch must take effect in this frame, not on the next video
  // tick: drop the previous language's text synchronously so the frame can
  // never be read together with the old captions.
  if (evt.type === 'cleared' || evt.type === 'pending' || (evt.type === 'loading' && !info.activeLang)) {
    app.renderedCueKey = '';
    ui.captionLayer.innerHTML = '';
    ui.inspectorCue.textContent = '（新语言尚未就绪）';
  }
  if (evt.type === 'loading' || evt.type === 'error') {
    app.langLoadedAt = null;
  }
  if (evt.type === 'loaded' || evt.type === 'installed') {
    app.langLoadedAt = performance.now();
  }
}

function languageLoadSummary(info) {
  const parts = Object.entries(info.langStatus).map(([code, status]) => {
    const label = info.labels[code] ?? code;
    const word = status === 'ready' ? '已载入' : status === 'loading' ? '加载中' : status === 'error' ? '失败' : '待加载';
    return `${label} ${word}`;
  });
  return parts.join(' · ');
}

function renderTranscript(info) {
  const cacheKey = `${info.activeLang}|${info.cues.length}`;
  if (cacheKey === app.cuesCacheKey) {
    return;
  }
  app.cuesCacheKey = cacheKey;
  ui.transcriptList.innerHTML = '';
  if (!info.cues.length) {
    const li = document.createElement('li');
    li.className = 'placeholder';
    li.textContent = info.desiredLang ? '该语言字幕尚未就绪' : '未选择字幕语言';
    ui.transcriptList.append(li);
    return;
  }
  for (const cue of info.cues) {
    const li = document.createElement('li');
    li.className = 'cue-row';
    li.dataset.cueId = cue.id;
    const timeCell = document.createElement('span');
    timeCell.className = 'cue-time';
    timeCell.textContent = `${cue.start.toFixed(1)}–${cue.end.toFixed(1)}`;
    const textCell = document.createElement('span');
    textCell.className = 'cue-text';
    textCell.textContent = cue.text;
    if (cue.overlapsPrev) {
      const flag = document.createElement('span');
      flag.className = 'cue-flag';
      flag.textContent = '与上一条有重叠';
      textCell.append(document.createElement('br'), flag);
    }
    const jump = document.createElement('button');
    jump.type = 'button';
    jump.className = 'cue-jump';
    jump.textContent = '定位到此处';
    jump.addEventListener('click', () => {
      probe.push('ui.transcript.jump', { cueId: cue.id, to: cue.start });
      app.player?.seek(cue.start + 0.01);
    });
    li.append(timeCell, textCell, jump);
    ui.transcriptList.append(li);
  }
}

function markTranscriptCurrent(cueId, info) {
  const rows = ui.transcriptList.querySelectorAll('.cue-row');
  for (const row of rows) {
    const match = row.dataset.cueId === cueId;
    row.classList.toggle('current', match);
    if (match) row.scrollIntoView({ block: 'nearest' });
  }
  if (cueId) {
    const key = `${info.activeLang}|${cueId}`;
    if (key !== app.lastCueKey) {
      app.lastCueKey = key;
      const cue = info.cues.find((c) => c.id === cueId);
      if (cue) probe.push('caption.render', { lang: info.activeLang, cueId, videoTime: round3(ui.video.currentTime), text: cue.text });
    }
  }
}

function updateInspectorCue(info, primary) {
  ui.inspectorCue.textContent = primary ? primary.text : '（该秒无字幕）';
}

/* ---------------------------------------------------------- slow replay */

// One click reproduces the complaint end to end on the slow network: switch to a
// language that is not cached, and sample every painted frame until the caption
// for the current second appears. The frame samples are written into the panel
// and into the probe so the real-Chrome report carries the same numbers.
async function runReplay() {
  if (!app.subs || !app.player || app.replaying) return;
  app.replaying = true;
  ui.replayBtn.disabled = true;
  ui.replayLog.innerHTML = '';
  app.replayResult = null;
  const addRow = (label, value, cls = '') => {
    const li = document.createElement('li');
    const l = document.createElement('span');
    l.className = 'rlabel';
    l.textContent = label;
    const v = document.createElement('span');
    v.className = `rvalue ${cls}`.trim();
    v.textContent = value;
    li.append(l, v);
    ui.replayLog.append(li);
  };

  const info = app.subs.getState();
  const cachedCodes = Object.entries(info.langStatus)
    .filter(([, status]) => status === 'ready')
    .map(([code]) => code);
  const candidates = app.course.languages.map((l) => l.code).filter((code) => !cachedCodes.includes(code));
  const target = candidates[0] ?? app.course.languages.find((l) => l.code !== info.desiredLang)?.code;

  addRow('开始', `当前 ${info.activeLabel ?? '—'} · 播放头 ${round3(ui.video.currentTime).toFixed(2)}s`);
  const clickTarget = target;
  const clickVideoTime = round3(ui.video.currentTime);
  if (!clickTarget) {
    addRow('结论', '所有语言都已缓存，无需慢网加载', '');
    app.replaying = false;
    ui.replayBtn.disabled = false;
    probe.push('replay.skipped', { reason: 'all-languages-cached' });
    return;
  }

  // Force slow network and evict nothing: a language that was never opened is
  // the honest "not loaded yet" case. If all are cached, reload the page state
  // by picking a course again would be required; here we simply say so.
  await setNet('slow');
  addRow('网络', '已切到慢网（字幕约 950 ms）');

  const label = info.labels[clickTarget] ?? clickTarget;
  const samples = [];
  let running = true;
  const sample = () => {
    if (!running) return;
    samples.push({
      atMs: Math.round(performance.now() * 10) / 10,
      videoTime: round3(ui.video.currentTime),
      captions: [...ui.captionLayer.querySelectorAll('.caption-line')].map((el) => el.textContent),
      activeLang: app.subs.getState().activeLang,
      status: app.subs.getState().status,
      paused: ui.video.paused,
    });
    requestAnimationFrame(sample);
  };

  if (ui.video.paused) {
    app.player.play();
    addRow('播放', '短片处于暂停，已继续播放');
  }

  probe.push('replay.start', { target: clickTarget, videoTime: clickVideoTime, cachedCodes });
  const clickAt = performance.now();
  requestAnimationFrame(sample);
  app.subs.select(clickTarget);
  addRow('点选', `${label}（${clickTarget}）· 画面 ${clickVideoTime.toFixed(2)}s`);

  let firstEmpty = null;
  let firstNew = null;
  const deadline = performance.now() + 12000;
  while (performance.now() < deadline) {
    await new Promise((r) => setTimeout(r, 60));
    const state = app.subs.getState();
    const nowSamples = samples;
    if (!firstEmpty) {
      const e = nowSamples.find((s) => s.atMs >= clickAt && s.captions.length === 0);
      if (e) firstEmpty = e;
    }
    if (!firstNew) {
      const n = nowSamples.find((s) => s.atMs >= clickAt && s.activeLang === clickTarget && s.captions.length > 0);
      if (n) firstNew = n;
    }
    if (firstNew && state.status === 'ready') break;
    if (state.status === 'error') break;
  }
  running = false;

  app.replaying = false;
  ui.replayBtn.disabled = false;

  if (firstEmpty) {
    addRow('旧字幕清空', `点选后 ${Math.round((firstEmpty.atMs - clickAt) * 10) / 10} ms（画面 ${firstEmpty.videoTime}s）`);
  } else {
    addRow('旧字幕清空', '点选瞬间就已是空字幕');
  }
  const landedAt = firstNew ? firstNew.atMs : null;
  const stateNow = app.subs.getState();
  if (stateNow.status === 'ready' && !firstNew) {
    // The file arrived inside a silent gap between cues. That is correct: there
    // is nothing to show at this second. Report it instead of calling it a miss.
    const installEvt = probe.events?.find?.((e) => e.kind === 'subtitle.install' && e.lang === clickTarget);
    const gapSample = samples.find((s) => s.atMs >= clickAt && s.activeLang === clickTarget && s.status === 'ready');
    addRow('字幕文件已就绪', `点选后 ${Math.round((samples[samples.length - 1].atMs - clickAt) * 10) / 10} ms`, 'ok');
    if (gapSample) {
      addRow(
        '当前秒无字幕',
        `画面 ${gapSample.videoTime}s 落在两条字幕之间，正确行为是不显示`,
        'ok',
      );
    }
    app.replayResult = {
      target: clickTarget,
      clickVideoTime,
      latencyMs: null,
      gap: true,
      firstEmpty,
      samples: samples.length,
    };
    probe.push('replay.result', {
      target: clickTarget,
      clickVideoTime,
      latencyMs: null,
      gap: true,
      clearMs: firstEmpty ? Math.round((firstEmpty.atMs - clickAt) * 10) / 10 : 0,
      videoTime: gapSample?.videoTime ?? round3(ui.video.currentTime),
      samples: samples.length,
    });
  } else if (firstNew) {
    const latency = Math.round((firstNew.atMs - clickAt) * 10) / 10;
    addRow(
      '新字幕落到当前秒',
      `点选后 ${latency} ms · 画面 ${firstNew.videoTime}s · ${firstNew.captions.join(' / ')}`,
      'ok',
    );
    app.replayResult = {
      target: clickTarget,
      clickVideoTime,
      latencyMs: latency,
      firstEmpty,
      firstNew,
      samples: samples.length,
    };
    probe.push('replay.result', {
      target: clickTarget,
      clickVideoTime,
      latencyMs: latency,
      clearMs: firstEmpty ? Math.round((firstEmpty.atMs - clickAt) * 10) / 10 : 0,
      videoTime: firstNew.videoTime,
      captions: firstNew.captions,
      samples: samples.length,
    });
  } else {
    const state = app.subs.getState();
    addRow('新字幕落到当前秒', state.status === 'error' ? `加载失败：${state.error}` : '等待超时', 'error');
    probe.push('replay.timeout', { target: clickTarget, status: state.status, samples: samples.length });
  }
  if (landedAt) {
    addRow('采样帧数', `${samples.length} 帧（每个动画帧都记录）`);
  }
}

/* ------------------------------------------------------------ network UI */

async function setNet(net) {
  probe.push('net.set', { net });
  await fetch(`/api/sim?net=${net}`);
  ui.netLabel.textContent = net === 'slow' ? '网络：慢' : '网络：快';
  ui.netFast.setAttribute('aria-pressed', String(net === 'fast'));
  ui.netSlow.setAttribute('aria-pressed', String(net === 'slow'));
}

ui.netFast.addEventListener('click', () => setNet('fast'));
ui.netSlow.addEventListener('click', () => setNet('slow'));

/* ------------------------------------------------------------------ boot */

async function boot() {
  probe.push('boot');
  try {
    app.courses = await loadCourses();
    renderCatalog(app.courses);
  } catch (err) {
    ui.courseList.setAttribute('aria-busy', 'false');
    ui.courseList.innerHTML = '';
    const li = document.createElement('li');
    li.className = 'placeholder';
    li.textContent = `课程列表加载失败：${err.message}`;
    ui.courseList.append(li);
    probe.push('catalog.failed', { message: err.message });
  }
  ui.loadNote.textContent = '首屏仅加载课程列表';
}

boot();

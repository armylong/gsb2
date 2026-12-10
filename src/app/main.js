// Page wiring. Kept deliberately small: the interesting behaviour lives in
// logs/store.js (ordering), app/playback.js (clock + stalled batches),
// app/stalls.js (the two reproducible slowdowns), app/probe.js (collection).

import { LogStore } from '../logs/store.js';
import { Playback, localMidnight } from './playback.js';
import { Probe } from './probe.js';
import { RulesLoader } from './rules.js';
import { RulesPanel } from './rules-panel.js';
import { fetchSlowRules, evaluateRules, blockFor, defaultStalls } from './stalls.js';
import { SOURCE_LABELS, STEP_LABELS, MINUTE } from '../logs/catalog.js';

const $ = (id) => document.getElementById(id);

const store = new LogStore();
const probe = new Probe({ enabled: true });
const rulesLoader = new RulesLoader();

let filter = { from: null, to: null, label: '整轮' };
let view = 'occurred';
let roundNo = 1;
let stalls = defaultStalls();
let pendingStall = null;
let renderScheduled = false;

const playback = new Playback({
  store,
  onTick: (status) => render(status),
  onDeliver: ({ batch }) => {
    for (const event of batch) probe.line(event);
    // Coalesce renders: a burst (the stall flush) must not schedule dozens of
    // paints that then compete with the long task we are trying to measure.
    if (!renderScheduled) {
      renderScheduled = true;
      requestAnimationFrame(() => {
        renderScheduled = false;
        render(playback.status());
      });
    }
  },
  onFlush: (note) => {
    toast(note.kind === 'download' ? '慢下载结束：批量补发' : '慢执行结束：批量补发');
  },
  roundWallMs: 28_000,
});

const rulesPanel = new RulesPanel({
  loader: rulesLoader,
  onChange: () => renderRules(),
});

/* ---------------------------------------------------------------- controls */

$('play-btn').addEventListener('click', () => {
  playback.toggle();
  render(playback.status());
});

$('restart-btn').addEventListener('click', () => {
  startRound();
});

$('skip-end-btn').addEventListener('click', () => {
  playback.skipToEnd();
  render(playback.status());
});

$('next-round-btn').addEventListener('click', () => {
  roundNo = Math.max(1, Number($('round-input').value) || 1) + 1;
  $('round-input').value = String(roundNo);
  startRound();
});

$('collect-toggle').addEventListener('change', (e) => {
  const on = probe.setEnabled(e.target.checked);
  $('collect-led').textContent = on ? '开' : '关';
  $('collect-led').classList.toggle('on', on);
  $('collect-led').classList.toggle('off', !on);
  render(playback.status());
});

$('stall-download-btn').addEventListener('click', () => runDownloadStall());
$('stall-execute-btn').addEventListener('click', () => runExecuteStall());

$('filter-apply').addEventListener('click', () => {
  const from = toEpochOffset($('filter-from').value);
  const to = toEpochOffset($('filter-to').value);
  if (from == null || to == null || to <= from) {
    toast('过滤时段无效');
    return;
  }
  filter = {
    from: playback.baseEpoch + from,
    to: playback.baseEpoch + to,
    label: `${$('filter-from').value}–${$('filter-to').value}`,
  };
  render(playback.status());
});

$('filter-clear').addEventListener('click', () => {
  filter = { from: null, to: null, label: '整轮' };
  render(playback.status());
});

$('order-select').addEventListener('change', (e) => {
  view = e.target.value;
  render(playback.status());
});

$('rules-open').addEventListener('click', async () => {
  const btn = $('rules-open');
  btn.disabled = true;
  try {
    await rulesPanel.open({ exampleId: 'irrigation' });
  } finally {
    btn.disabled = false;
    btn.hidden = true;
  }
});

/* --------------------------------------------------------------- the stalls */

/**
 * Slow download: a second rules chunk streams in over ~3s while playback keeps
 * logging. The exporter cannot ship the backlog until the fetch resolves, so
 * the batch arrives at once afterwards. Resource timing shows a long fetch;
 * there is no long task.
 */
async function runDownloadStall() {
  if (!playback.active || playback.finished) {
    toast('本轮已结束，先「重放本轮」再触发卡顿');
    return;
  }
  if (pendingStall) return;
  // "After the rules have been downloaded": the initial explanation must
  // already be loaded before a slow *download* is meaningful here.
  if (!rulesLoader.loadedIds.length) {
    toast('先点「打开规则」下载一次规则');
    return;
  }
  if (rulesLoader.cache.has('rules-perf-download')) {
    // The extra chunk already came down this page load; a second slow-download
    // would not reproduce anything new. Clear it by reloading the page.
    toast('补充规则已下载过，刷新页面后再试慢下载');
    return;
  }
  pendingStall = 'download';
  // Logs only pile up while the clock runs; a paused round would hold nothing.
  if (!playback.playing) playback.resume();
  playback.beginHold('download');
  $('stall-download-btn').disabled = true;
  const t0 = performance.now();
  try {
    const slow = await fetchSlowRules('download', { chunkMs: 40, bytes: 48_000 });
    probe.span('stall:download', slow.t0, slow.t1, { kind: 'download', bytes: slow.text.length });
    // The chunk is genuinely evaluated; evaluation is deliberately light so the
    // dominant cost here is transfer, not CPU.
    const evaluated = evaluateRules(slow.text, { heavyMs: 0 });
    probe.span('stall:download.eval', evaluated.t0, evaluated.t1, { kind: 'download.eval' });
    // Cache it so the rule panel can show the downloaded summary.
    rulesLoader.cache.set('rules-perf-download', {
      meta: { id: 'perf-download', title: '下载来的规则补充', chunk: 'rules-perf-download' },
      parsed: {
        title: '下载来的规则补充',
        body: `联网补充规则 ${Math.round(slow.text.length / 1024)} KB，流程耗时 ${Math.round(slow.durationMs)} ms，同步解析 ${Math.round(evaluated.durationMs)} ms。`,
        cases: [{ id: 'slow', title: '说明', body: '这段内容来自慢下载，随后被同步解析；卡顿前后记录会用发生时间归位。' }],
        note: '',
      },
      record: { downloadMs: slow.durationMs, parseMs: evaluated.durationMs, evalMs: 0, bytes: slow.text.length },
    });
  } finally {
    const note = playback.endHold();
    pendingStall = null;
    $('stall-download-btn').disabled = false;
    showStallResult('download', t0, note);
  }
}

/**
 * Slow execution: no fetch, no I/O. A synchronous pass over the already
 * downloaded rules blocks the main thread ~2.5s. Lines logged during the block
 * are queued and flushed when it returns. The probe sees one longtask.
 */
function runExecuteStall() {
  if (!playback.active || playback.finished) {
    toast('本轮已结束，先「重放本轮」再触发卡顿');
    return;
  }
  if (pendingStall) return;
  if (!rulesLoader.loadedIds.length) {
    toast('先点「打开规则」下载一次规则');
    return;
  }
  pendingStall = 'execute';
  // Hold first; everything due during the block accumulates and is flushed on
  // release. Resume if paused so there is something to pile up. The block itself is started on the next macrotask so the browser
  // can paint the "holding" state before the thread goes away.
  if (!playback.playing) playback.resume();
  playback.beginHold('execute');
  $('stall-execute-btn').disabled = true;
  const t0 = performance.now();
  const executeMs = stalls.find((s) => s.kind === 'execute')?.heavyMs || 2500;
  // Enough rule lines to make the synchronous pass real work; the content is
  // derived from the already downloaded bundle, so nothing new is fetched.
  const downloaded = [...rulesLoader.cache.values()].map((v) => v.record?.bytes || 0).reduce((a, b) => a + b, 0);
  const rulesText = 'rule shade.extend => open\n'.repeat(Math.max(4000, downloaded));
  setTimeout(() => {
    const evaluated = evaluateRules(rulesText, { heavyMs: executeMs });
    const t1 = performance.now();
    probe.span('stall:execute', evaluated.t0, t1, { kind: 'execute', heavyMs: executeMs });
    const note = playback.endHold();
    pendingStall = null;
    $('stall-execute-btn').disabled = false;
    showStallResult('execute', t0, note);
  }, 0);
}

function showStallResult(kind, wallStart, note) {
  const wallMs = Math.round(performance.now() - wallStart);
  const held = note?.flushed ?? 0;
  const el = $('stall-readout');
  el.classList.remove('muted');
  el.innerHTML =
    `最后一次卡顿：<b>${kind === 'download' ? '慢下载' : '慢执行'}</b> · ` +
    `${kind === 'download' ? '主线程没有长任务，耗时全在 fetch' : '没有新请求，耗时全在一次长任务'}；` +
    `<br>${wallMs} ms，期间积压 <b>${held}</b> 条，释放后按发生时间归位。`;
}

/* ------------------------------------------------------------------ rounds */

let roundBaseEpoch = localMidnight();

function startRound(roundOverride, { autoplay = true } = {}) {
  // A new round number or a replay of the same round both start a new run id;
  // the old one is retired by LogStore.startRun into "上一轮".
  if (Number.isFinite(roundOverride)) {
    roundNo = roundOverride;
    $('round-input').value = String(roundNo);
  }
  // Every round replays the same calendar day, aligned to local midnight, so
  // the time filter (HH:MM) is exactly an occurrence offset and the clock
  // labels match the filter inputs.
  roundBaseEpoch = localMidnight();
  playback.start({ round: roundNo, roundWallMs: 28_000, baseEpoch: roundBaseEpoch, autoplay });
  filter = { from: null, to: null, label: '整轮' };
  probe.setRun(playback.runId);
  probe.reset();
  render(playback.status());
}

/* ----------------------------------------------------------------- render */

function render(status) {
  const s = status || playback.status();
  $('run-badge').textContent = s.runId ? `${s.runId}` : '—';
  $('footer-run').textContent = s.runId || '—';
  $('play-btn').textContent = s.playing ? '暂停' : '播放';
  $('progress-fill').style.width = `${Math.round(s.progress * 100)}%`;
  $('progress-text').textContent = `${Math.round(s.progress * 100)}% · 第 ${s.round ?? '?'} 轮`;
  $('delivery-text').textContent = `已收 ${s.deliveredLines} / ${s.totalLines}${s.heldLines ? ` · 积压 ${s.heldLines}` : ''}`;
  $('clock-occurred').textContent = `发生在 ${fmtEpoch(s.epochNow)}`;
  $('clock-arrived').textContent = `播放头 ${fmtElapsed(s.elapsedMs)}`;

  const cur = store.current;
  const shade = shadeStateAt(cur, s.epochNow);
  if (shade) {
    $('shade').dataset.state = shade.state;
    $('shade-label').textContent = shade.state === 'open' ? '遮阳已展开' : '遮阳已收回';
    $('shade-op').textContent = `${shade.label} · ${fmtEpoch(shade.occurredAt)}`;
  } else {
    $('shade').dataset.state = 'unknown';
    $('shade-label').textContent = '尚无操作';
    $('shade-op').textContent = '回放会在这里给出实际显示';
  }

  renderTimeline(s);
  renderRuns();
  renderProbe(s);
}

let lastScrollTop = 0;

function renderTimeline(status) {
  const timeline = $('timeline');
  const empty = $('timeline-empty');
  const run = store.current;
  if (!run) {
    timeline.innerHTML = '';
    empty.hidden = false;
    return;
  }
  const opts = { from: filter.from ?? undefined, to: filter.to ?? undefined };
  // Both views are gated by the playhead's occurrence clock. Arrival stamps
  // are occurrence-clock values too (the held batch is stamped at the moment
  // its hold ended), so one gate is enough.
  const lastSeen = status.epochNow;
  let html = '';

  if (view === 'arrival') {
    const batches = run.arrivalBatches(opts).filter((b) => b.arrivedAt <= lastSeen + 1);
    for (const batch of batches) {
      const visible = batch.lines;
      html += `<div class="row line${batch.delayed ? ' late' : ''}">`;
      html += `<span class="when">${fmtEpoch(batch.arrivedAt)}</span><span class="who">到达批次</span>`;
      html += `<span class="what">${visible.map(lineChip).join('')}</span>`;
      html += `<span class="tags">${batch.delayed ? '<span class="tag stall">延迟</span>' : ''}<span class="tag">${visible.length} 条</span></span>`;
      html += `</div>`;
    }
    if (!html) html = '<div class="empty">该时段没有记录</div>';
    timeline.innerHTML = html;
    empty.hidden = true;
    const total = run.arrivalBatches(opts).length;
    $('filter-summary').textContent = `${filter.from ? `按到达顺序 · ${filter.label}（按收到时间过滤）` : '按到达顺序 · 整轮'} · ${batches.length}/${total} 批`;
    return;
  }

  const rows = run.rows(opts);
  const ops = rows.filter((r) => r.type === 'operation');
  const hiddenAfter = rows.filter((r) => r.at > lastSeen).length;
  for (const row of rows) {
    if (row.at > lastSeen) continue; // not yet happened
    if (row.type === 'line') {
      const e = row.line;
      const cls = e.kind === 'stall' ? 'row stall' : 'row line';
      html += `<div class="${cls}${row.delayed ? ' late' : ''}">`;
      html += `<span class="when">${fmtEpoch(e.occurredAt)}</span>`;
      html += `<span class="who">${SOURCE_LABELS[e.source] || e.source}</span>`;
      html += `<span class="what"><span class="value">${esc(e.label)}</span>${e.kind === 'stall' ? `<span class="step">补发 ${e.batchSize} 条</span>` : ''}</span>`;
      html += `<span class="tags">${row.delayed ? '<span class="tag late">迟到</span>' : ''}${e.heldByStall ? '<span class="tag stall">批补</span>' : ''}</span>`;
      html += `</div>`;
      continue;
    }
    const close = row.command?.shadeState === 'close';
    html += `<div class="row operation${close ? ' close' : ''}${row.delayed ? ' late' : ''}">`;
    html += `<span class="when">${fmtEpoch(row.at)}</span><span class="who">操作 · 第 ${ops.indexOf(row) + 1} 次</span>`;
    html += `<span class="what">${row.lines
      .map(
        (e) =>
          `<span class="step-line"><span class="step">${STEP_LABELS[e.step] || e.step}</span> <span class="value">${esc(e.value)}</span></span>`
      )
      .join('')}</span>`;
    html += `<span class="tags">`;
    if (row.delayed) html += `<span class="tag late">迟到</span>`;
    if (row.orphan) html += `<span class="tag orphan">指令在该时段外</span>`;
    html += `</span></div>`;
  }
  timeline.innerHTML = html || '<div class="empty">回放开始后这里会出现记录</div>';
  empty.hidden = rows.length > 0;
  // Follow the newest line unless the user has scrolled up to inspect.
  if (timeline.scrollTop + timeline.clientHeight >= timeline.scrollHeight - 48 && lastScrollTop !== timeline.scrollTop) {
    timeline.scrollTop = timeline.scrollHeight;
  }
  lastScrollTop = timeline.scrollTop;
  const hidden = hiddenAfter > 0 ? ` · ${hiddenAfter} 行尚未发生` : '';
  $('filter-summary').textContent = filter.from
    ? `按发生顺序 · ${filter.label} · 显示 ${rows.filter((r) => r.at <= lastSeen).length} 行${hidden}`
    : `按发生顺序 · 整轮 · 显示 ${rows.filter((r) => r.at <= lastSeen).length} 行${hidden}`;
}

function lineChip(e) {
  const label = STEP_LABELS[e.step] || e.label || e.kind;
  return `<span class="step-line"><span class="step">${SOURCE_LABELS[e.source] || e.source} · ${esc(label)}</span> <span class="value">${esc(e.value ?? '')}</span></span>`;
}

function renderRuns() {
  fillRun('current', store.current);
  fillRun('previous', store.previous);
}

function fillRun(role, run) {
  const p = role === 'current' ? 'current' : 'previous';
  const idEl = $(`${p}-run-id`);
  if (!run) {
    idEl.textContent = '—';
    for (const k of ['events', 'late', 'held', 'align']) $(`${p}-${k}`).textContent = '—';
    return;
  }
  const stats = run.stats();
  const align = run.alignment();
  idEl.textContent = run.runId;
  $(`${p}-events`).textContent = stats.events;
  $(`${p}-late`).textContent = stats.late;
  $(`${p}-held`).textContent = stats.heldByStall;
  $(`${p}-align`).textContent =
    align.missingDisplay === 0 && align.orphans === 0 ? '完整'
      : `${align.missingDisplay} 缺显示 / ${align.orphans} 缺指令`;
}

function renderProbe(status) {
  const snap = probe.snapshot();
  $('stat-fps').textContent = snap.enabled ? snap.fps.toFixed(1) : '未采集';
  $('stat-gap').textContent = snap.enabled ? `${snap.medianFrameGapMs} ms` : '—';
  $('stat-dropped').textContent = snap.enabled ? snap.droppedFrames : '—';
  $('stat-longtask').textContent = snap.enabled ? `${snap.longTaskTotalMs} ms / ${snap.longTasks.length} 次` : '—';
  $('stat-cost').textContent = snap.enabled ? `${snap.collectionCostMs} ms · ${snap.collectCalls} 次` : '—';
  $('collect-led').textContent = snap.enabled ? '开' : '关';
  $('collect-led').classList.toggle('on', snap.enabled);
  $('collect-led').classList.toggle('off', !snap.enabled);
}

function renderRules() {
  const current = rulesPanel.current;
  const tabs = $('rules-tabs');
  tabs.hidden = false;

  // Tabs exist so examples can be switched on demand; clicking one triggers
  // its own lazy download (or an instant hit if cached).
  tabs.innerHTML = '';
  for (const ex of rulesPanel.examples) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = ex.title;
    btn.setAttribute('aria-pressed', String(current?.exampleId === ex.id));
    if (rulesLoader.cache.has(ex.chunk)) btn.classList.add('cached');
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      try {
        await rulesPanel.switch(ex.id);
      } finally {
        btn.disabled = false;
      }
    });
    tabs.appendChild(btn);
    // Downloaded stall chunk shows up as an extra tab.
  }
  if (rulesLoader.cache.has('rules-perf-download')) {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.textContent = '下载来的规则补充';
    btn.setAttribute('aria-pressed', String(current?.exampleId === 'perf-download'));
    btn.addEventListener('click', () => {
      rulesPanel.showCached('perf-download', rulesLoader.cache.get('rules-perf-download'));
    });
    tabs.appendChild(btn);
  }

  $('rules-placeholder').hidden = Boolean(current);
  $('rules-body').hidden = !current;
  if (!current) return;
  $('rules-title').textContent = current.title;
  $('rules-timing').textContent = `下载 ${current.timings.downloadMs} ms · 打开 ${current.timings.totalMs} ms${current.first ? ' · 首次' : ' · 缓存'}`;
  $('rules-text').textContent = current.body;
  const cases = $('rules-cases');
  cases.innerHTML = current.cases
    .map((c) => `<div class="case"><h3>${esc(c.title || c.id)}</h3><p>${esc(c.body)}</p></div>`)
    .join('');
}

/* ------------------------------------------------------------------ helpers */

function shadeStateAt(run, epochNow) {
  if (!run) return null;
  // Use occurrence time, not arrival: the display panel must show what the
  // shade was doing at the playhead even if that line arrived late.
  const events = run.ordered({ to: epochNow + 1 });
  let lastDisplay = null;
  for (const e of events) {
    if (e.kind === 'display') lastDisplay = e;
    if (e.kind === 'command' && !lastDisplay) lastDisplay = e; // optimistic before apply
  }
  if (!lastDisplay) return null;
  return {
    state: lastDisplay.shadeState,
    label: lastDisplay.label,
    occurredAt: lastDisplay.occurredAt,
  };
}

function toEpochOffset(hhmm) {
  if (!hhmm) return null;
  const [h, m] = hhmm.split(':').map(Number);
  if (!Number.isFinite(h) || !Number.isFinite(m) || h > 23 || m > 59) return null;
  return h * 60 * MINUTE + m * MINUTE;
}



function fmtEpoch(epoch) {
  if (!Number.isFinite(epoch)) return '—';
  const d = new Date(epoch);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function fmtElapsed(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function esc(s) {
  return String(s ?? '').replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
}

let toastTimer = 0;
function toast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.hidden = true; }, 2200);
}

/* ------------------------------------------------------------------- boot */

roundNo = 1;
startRound();

// Expose a small handle for the real-Chrome verification scripts; nothing in
// the app itself depends on it.
window.__shadeReplay = {
  playback,
  store,
  probe,
  rulesLoader,
  rulesPanel,
  startRound,
  defaults: defaultStalls,
  fetchSlowRules,
  evaluateRules,
  blockFor,
  version: '1',
  profile: typeof __PROFILE__ !== 'undefined' ? __PROFILE__ : 'dev',
};

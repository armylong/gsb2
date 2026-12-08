/**
 * 概况页：读取同一份 data/flight-session.json，渲染 KPI、剖面总览、
 * 高度分布直方图与阶段明细表。本模块只在 index.html 加载，
 * 不引用任何 replay/ 下的回放代码或画布资源。
 */
import {
  computeOverviewStats,
  formatClock,
  formatMmSs,
  sampleAt,
  PHASE_KIND_META,
} from '../shared/flight-data.js';

const DATA_URL = './data/flight-session.json';
const SVG_NS = 'http://www.w3.org/2000/svg';

function el(tag, attrs = {}, parent) {
  const node = document.createElementNS(SVG_NS, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  if (parent) parent.appendChild(node);
  return node;
}

function setText(id, text) {
  const node = document.getElementById(id);
  if (node) node.textContent = text;
}

function vsText(v) {
  const sign = v > 0.05 ? '+' : v < -0.05 ? '' : '±';
  return `${sign}${v.toFixed(2)}`;
}

async function loadDataset() {
  const res = await fetch(DATA_URL, { cache: 'no-store' });
  if (!res.ok) throw new Error(`数据请求失败 HTTP ${res.status}`);
  return res.json();
}

function renderMeta(dataset, stats) {
  const m = dataset.meta;
  setText('meta-session', m.sessionId);
  setText('meta-date', m.dataDate);
  setText('meta-trainee', m.traineeAlias);
  setText('meta-duration', `${formatMmSs(stats.duration)}（${Math.round(stats.duration / 60)} 分钟）`);
  setText('meta-samples', stats.sampleCount.toLocaleString('zh-CN'));
  setText('meta-hz', `${stats.sampleHz} Hz`);

  setText('kpi-duration', (stats.duration / 60).toFixed(0));
  setText('kpi-duration-sub', `${formatClock(stats.duration)} 任务时间`);
  setText('kpi-samples', stats.sampleCount.toLocaleString('zh-CN'));
  setText('kpi-samples-sub', `每 ${1 / stats.sampleHz}s 一个航迹点`);
  setText('kpi-max-alt', stats.maxAlt.toFixed(0));
  setText('kpi-max-alt-sub', `${formatClock(stats.maxAltT)} · ${stats.maxAltPhase}`);
  setText('kpi-climb', stats.climbTotal.toLocaleString('zh-CN'));
  setText('kpi-climb-sub', `最大上升率 +${stats.maxVS.toFixed(2)} m/s`);
  setText('kpi-descent', stats.descentTotal.toLocaleString('zh-CN'));
  setText('kpi-descent-sub', `最大下降率 ${stats.minVS.toFixed(2)} m/s`);
  setText('kpi-max-vs', `+${stats.maxVS.toFixed(2)}`);
  setText('kpi-vs-sub', `下降极值 ${stats.minVS.toFixed(2)} m/s · 平均空速 ${stats.avgIas} km/h`);
}

/* ---------------- 剖面总览 SVG + 悬停/点击 ---------------- */

function renderProfileChart(dataset, stats) {
  const svg = document.getElementById('overview-profile');
  const tip = document.getElementById('profile-tip');
  const card = document.getElementById('profile-card');
  const W = 1000;
  const H = 360;
  const M = { l: 52, r: 18, t: 16, b: 48 };
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const tMax = dataset.meta.durationSec;
  const aMax = dataset.meta.altitudeAxisMaxM;
  const x = (t) => M.l + (t / tMax) * pw;
  const y = (a) => M.t + ph - (a / aMax) * ph;

  // 阶段带
  for (const p of dataset.phases) {
    el('rect', {
      x: x(p.start), y: M.t, width: Math.max(1, x(p.end) - x(p.start)), height: ph,
      fill: p.kind === 'climb' || p.kind === 'takeoff' ? '#2a78d6' : '#0b0b0b',
      opacity: p.kind === 'climb' || p.kind === 'takeoff' ? 0.045 : 0.03,
    }, svg);
  }

  // 横向网格 + y 标签
  for (let a = 0; a <= aMax; a += 150) {
    el('line', { x1: M.l, x2: W - M.r, y1: y(a), y2: y(a), stroke: a === 0 ? '#c3c2b7' : '#e1e0d9', 'stroke-width': a === 0 ? 1.4 : 1 }, svg);
    const txt = el('text', { x: M.l - 8, y: y(a) + 4, 'text-anchor': 'end', 'font-size': 11, fill: '#898781', 'font-variant-numeric': 'tabular-nums' }, svg);
    txt.textContent = a;
  }
  // 纵向网格 + x 标签
  for (let t = 0; t <= tMax; t += 300) {
    el('line', { x1: x(t), x2: x(t), y1: M.t, y2: M.t + ph, stroke: '#eceae2', 'stroke-width': 1 }, svg);
    const txt = el('text', { x: x(t), y: H - 26, 'text-anchor': 'middle', 'font-size': 11, fill: '#898781', 'font-variant-numeric': 'tabular-nums' }, svg);
    txt.textContent = formatMmSs(t);
  }
  const yTitle = el('text', { x: 14, y: M.t + ph / 2, 'text-anchor': 'middle', 'font-size': 11.5, fill: '#52514e', transform: `rotate(-90 14 ${M.t + ph / 2})` }, svg);
  yTitle.textContent = '海拔高度 (m)';
  const xTitle = el('text', { x: M.l + pw / 2, y: H - 6, 'text-anchor': 'middle', 'font-size': 11.5, fill: '#52514e' }, svg);
  xTitle.textContent = '任务时间 (mm:ss)';

  // 剖面面积 + 线
  const pts = dataset.samples.map((s) => [x(s[0]), y(s[1])]);
  const lineD = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p[0].toFixed(1)},${p[1].toFixed(1)}`).join(' ');
  const areaD = `${lineD} L${x(tMax).toFixed(1)},${y(0)} L${x(0).toFixed(1)},${y(0)} Z`;
  el('path', { d: areaD, fill: '#2a78d6', opacity: 0.08 }, svg);
  el('path', { d: lineD, fill: 'none', stroke: '#2a78d6', 'stroke-width': 2, 'stroke-linejoin': 'round', 'stroke-linecap': 'round' }, svg);

  // 最高点标记
  const mx = x(stats.maxAltT);
  const my = y(stats.maxAlt);
  el('circle', { cx: mx, cy: my, r: 4.5, fill: '#eb6834', stroke: '#fff', 'stroke-width': 2 }, svg);
  const maxLabel = el('text', { x: mx, y: my - 10, 'text-anchor': 'middle', 'font-size': 11.5, 'font-weight': 700, fill: '#52514e' }, svg);
  maxLabel.textContent = `最高 ${stats.maxAlt.toFixed(0)}m`;

  // 悬停十字线 + 点
  const cross = el('line', { y1: M.t, y2: M.t + ph, stroke: '#eb6834', 'stroke-width': 1.2, 'stroke-dasharray': '4 3', opacity: 0 }, svg);
  const hoverDot = el('circle', { r: 5.5, fill: '#eb6834', stroke: '#fff', 'stroke-width': 2.5, opacity: 0 }, svg);

  function eventToT(ev) {
    const rect = svg.getBoundingClientRect();
    const vx = ((ev.clientX - rect.left) / rect.width) * W;
    return Math.min(tMax, Math.max(0, ((vx - M.l) / pw) * tMax));
  }

  function showTip(ev, t) {
    const s = sampleAt(dataset.samples, t);
    const phase = dataset.phases[s.phaseIndex] || {};
    cross.setAttribute('x1', x(t)); cross.setAttribute('x2', x(t));
    cross.setAttribute('opacity', '0.7');
    hoverDot.setAttribute('cx', x(t));
    hoverDot.setAttribute('cy', y(s.alt));
    hoverDot.setAttribute('opacity', '1');

    tip.innerHTML =
      `<div class="tip-title">${formatClock(t)} · ${phase.label || ''}</div>` +
      `<div class="tip-row"><span>高度</span><span>${s.alt.toFixed(1)} m</span></div>` +
      `<div class="tip-row"><span>升降率</span><span>${vsText(s.vs)} m/s</span></div>` +
      `<div class="tip-row"><span>空速 / 航向</span><span>${s.ias.toFixed(0)} km/h · ${Math.round(s.hdg)}°</span></div>` +
      `<div class="tip-row" style="margin-top:4px;color:#9ec5f4"><span>点击 → 回放跳到此刻</span></div>`;
    const cardRect = card.getBoundingClientRect();
    const tipW = 210;
    let left = ev.clientX - cardRect.left + 14;
    if (left + tipW > cardRect.width - 8) left = ev.clientX - cardRect.left - tipW - 14;
    let top = ev.clientY - cardRect.top + 12;
    top = Math.min(top, cardRect.height - 150);
    tip.style.left = `${Math.max(6, left)}px`;
    tip.style.top = `${Math.max(6, top)}px`;
    tip.classList.add('visible');
  }

  svg.addEventListener('pointermove', (ev) => showTip(ev, eventToT(ev)));
  svg.addEventListener('pointerleave', () => {
    tip.classList.remove('visible');
    cross.setAttribute('opacity', '0');
    hoverDot.setAttribute('opacity', '0');
  });
  svg.addEventListener('click', (ev) => {
    const t = eventToT(ev);
    window.location.href = `./replay.html?t=${t.toFixed(1)}`;
  });
}

/* ---------------- 高度分布直方图 ---------------- */

function renderHistogram(dataset, stats) {
  const svg = document.getElementById('alt-hist');
  const tip = document.getElementById('hist-tip');
  const card = svg.closest('.chart-card');
  const W = 460;
  const H = 360;
  const M = { l: 46, r: 14, t: 20, b: 46 };
  const pw = W - M.l - M.r;
  const ph = H - M.t - M.b;
  const bins = stats.bins;
  const maxCount = Math.max(...bins.map((b) => b.count));
  const y = (c) => M.t + ph - (c / maxCount) * ph;
  const slot = pw / bins.length;
  const barW = Math.min(34, slot * 0.68);

  // y 网格（3 档）
  for (let i = 0; i <= 2; i++) {
    const c = Math.round((maxCount / 2) * i);
    const yy = y(c);
    el('line', { x1: M.l, x2: W - M.r, y1: yy, y2: yy, stroke: i === 0 ? '#c3c2b7' : '#e1e0d9', 'stroke-width': i === 0 ? 1.4 : 1 }, svg);
    const txt = el('text', { x: M.l - 7, y: yy + 4, 'text-anchor': 'end', 'font-size': 10.5, fill: '#898781', 'font-variant-numeric': 'tabular-nums' }, svg);
    txt.textContent = c;
  }
  const yTitle = el('text', { x: 13, y: M.t + ph / 2, 'text-anchor': 'middle', 'font-size': 11, fill: '#52514e', transform: `rotate(-90 13 ${M.t + ph / 2})` }, svg);
  yTitle.textContent = '采样点数';

  bins.forEach((b, i) => {
    const cx = M.l + slot * i + slot / 2;
    const h = Math.max(1.5, M.t + ph - y(b.count));
    const rect = el('rect', {
      x: cx - barW / 2, y: y(b.count), width: barW, height: h,
      rx: 3, fill: i === bins.length - 1 ? '#86b6ef' : '#2a78d6',
      'data-bin': i,
    }, svg);
    rect.style.cursor = 'pointer';

    const label = el('text', { x: cx, y: H - 26, 'text-anchor': 'middle', 'font-size': 10, fill: '#898781', 'font-variant-numeric': 'tabular-nums' }, svg);
    label.textContent = `${b.from}`;
    if (i === bins.length - 1) {
      const endLabel = el('text', { x: cx, y: H - 14, 'text-anchor': 'middle', 'font-size': 10, fill: '#898781' }, svg);
      endLabel.textContent = `≥${b.from}m`;
    }

    const pct = ((b.count / stats.sampleCount) * 100).toFixed(1);
    const dwellMin = ((b.count * (1 / dataset.meta.sampleHz)) / 60).toFixed(1);
    rect.addEventListener('pointermove', (ev) => {
      tip.innerHTML =
        `<div class="tip-title">${b.from}–${b.to} m${i === bins.length - 1 ? ' 以上' : ''}</div>` +
        `<div class="tip-row"><span>采样点</span><span>${b.count} 点（${pct}%）</span></div>` +
        `<div class="tip-row"><span>对应停留</span><span>${dwellMin} 分钟</span></div>`;
      const cardRect = card.getBoundingClientRect();
      tip.style.left = `${Math.min(cardRect.width - 190, ev.clientX - cardRect.left + 12)}px`;
      tip.style.top = `${Math.max(6, ev.clientY - cardRect.top - 70)}px`;
      tip.classList.add('visible');
    });
    rect.addEventListener('pointerleave', () => tip.classList.remove('visible'));
  });

  const xTitle = el('text', { x: M.l + pw / 2, y: H - 2, 'text-anchor': 'middle', 'font-size': 11, fill: '#52514e' }, svg);
  xTitle.textContent = '高度区间下界 (m)';
}

/* ---------------- 阶段表 ---------------- */

function renderPhaseTable(dataset, stats) {
  const tbody = document.querySelector('#phase-table tbody');
  tbody.innerHTML = '';
  for (const p of stats.phaseStats) {
    const kind = PHASE_KIND_META[p.kind] || { label: p.kind, color: '#898781' };
    const tr = document.createElement('tr');
    tr.dataset.phaseId = p.id;
    const vsClass = p.avgVS > 0.05 ? 'delta-up' : p.avgVS < -0.05 ? 'delta-down' : 'muted';
    tr.innerHTML =
      `<td><span class="kind-tag"><span class="kind-dot" style="background:${kind.color}"></span>${p.label}</span></td>` +
      `<td class="num">${formatMmSs(p.start)} – ${formatMmSs(p.end)}</td>` +
      `<td class="num">${p.duration}s</td>` +
      `<td class="num">${p.minAlt.toFixed(0)} – ${p.maxAlt.toFixed(0)}</td>` +
      `<td class="num ${vsClass}">${p.avgVS > 0 ? '+' : ''}${p.avgVS.toFixed(2)}</td>` +
      `<td class="num">${p.sampleCount}</td>` +
      `<td style="text-align:right"><a class="row-link" href="./replay.html?t=${p.start}" data-testid="phase-jump-${p.id}">回放此段 →</a></td>`;
    tbody.appendChild(tr);
  }
}

/* ---------------- 启动 ---------------- */

async function main() {
  const loading = document.getElementById('overview-loading');
  const content = document.getElementById('overview-content');
  try {
    const dataset = await loadDataset();
    const stats = computeOverviewStats(dataset);
    window.__overviewData = dataset;
    window.__overviewStats = stats;
    renderMeta(dataset, stats);
    renderProfileChart(dataset, stats);
    renderHistogram(dataset, stats);
    renderPhaseTable(dataset, stats);
    loading.hidden = true;
    content.hidden = false;
    window.__overviewReady = true;
    console.info('[overview] data ready:', dataset.meta.sessionId, stats.sampleCount, 'samples');
  } catch (err) {
    console.error('[overview] failed:', err);
    loading.innerHTML =
      `<div class="error-box"><strong>概况数据加载失败：</strong>${String(err.message || err)}<br>` +
      `请在仓库根目录运行 <code>npm start</code>（或 <code>python3 -m http.server 8943</code>）后通过 ` +
      `<a href="http://127.0.0.1:8943/">http://127.0.0.1:8943/</a> 访问；直接双击 file:// 打开会被浏览器拦截本地 JSON 请求。</div>`;
  }
}

main();

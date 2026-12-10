// 抽屉图文里的 SVG 插图生成器。
// 插图数据同样来自 src/core/signal.js 的确定性信号模型，
// 所以长稿里的“故障图”和主页滚动颜色条展示的是同一批生成信号。
import {
  SignalModel,
  LUT,
  GRID_ROWS,
  FREQ_TICKS,
} from '../../core/signal.js';

let UID = 0;
function uid(prefix) {
  UID += 1;
  return `${prefix}-${UID}-${Math.floor(UID * 0 + 1)}`;
}

function lutColor(v) {
  const i = Math.max(0, Math.min(255, Math.round(v * 255)));
  return `rgb(${LUT[i * 3]},${LUT[i * 3 + 1]},${LUT[i * 3 + 2]})`;
}

function svgOpen(w, h, extra = '') {
  return (
    `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" ` +
    `xmlns="http://www.w3.org/2000/svg" ${extra}>`
  );
}

function freqLabelAt(f) {
  // f: 0..1 -> 120..1000 MHz，与主页坐标轴一致
  return Math.round(120 + f * 880);
}

/**
 * 频谱曲线插图：对前 columns 列取平均谱，画面积+折线+峰标记。
 */
export function curveFigure({
  seed = 49445,
  seedOffset = 0,
  columns = 90,
  caption = '',
  markers = [],
  highlightBand = null,
} = {}) {
  const W = 660;
  const H = 230;
  const padL = 40;
  const padR = 14;
  const padT = 16;
  const padB = 30;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const gid = uid('area');

  const model = new SignalModel(seed + seedOffset * 1000 + 7);
  const avg = new Float32Array(GRID_ROWS);
  for (let i = 0; i < columns; i++) {
    const c = model.column(i);
    for (let b = 0; b < GRID_ROWS; b++) avg[b] += c[b];
  }
  for (let b = 0; b < GRID_ROWS; b++) avg[b] /= columns;

  const X = (b) => padL + (b / (GRID_ROWS - 1)) * pw;
  const Y = (v) => padT + (1 - Math.min(1, v * 1.12)) * ph;

  let line = '';
  let area = `M ${padL} ${padT + ph} `;
  for (let b = 0; b < GRID_ROWS; b++) {
    const x = X(b).toFixed(1);
    const y = Y(avg[b]).toFixed(1);
    line += `${b === 0 ? 'M' : 'L'} ${x} ${y} `;
    area += `L ${x} ${y} `;
  }
  area += `L ${padL + pw} ${padT + ph} Z`;

  let grid = '';
  for (let g = 0; g <= 4; g++) {
    const y = padT + (g / 4) * ph;
    grid += `<line x1="${padL}" y1="${y.toFixed(1)}" x2="${padL + pw}" y2="${y.toFixed(1)}" stroke="#2c2c2a" stroke-width="1"/>`;
    grid += `<text x="${padL - 8}" y="${(y + 3.5).toFixed(1)}" text-anchor="end" font-size="10" fill="#898781">${(1 - g / 4).toFixed(2)}</text>`;
  }
  for (const t of FREQ_TICKS) {
    const x = padL + t.at * pw;
    grid += `<line x1="${x.toFixed(1)}" y1="${padT}" x2="${x.toFixed(1)}" y2="${padT + ph}" stroke="#262624" stroke-width="1"/>`;
    grid += `<text x="${x.toFixed(1)}" y="${H - 10}" text-anchor="middle" font-size="10" fill="#898781">${t.label}</text>`;
  }

  let band = '';
  if (highlightBand) {
    const [f0, f1, color, label] = highlightBand;
    const x0 = padL + f0 * pw;
    const x1 = padL + f1 * pw;
    band =
      `<rect x="${x0.toFixed(1)}" y="${padT}" width="${(x1 - x0).toFixed(1)}" height="${ph}" fill="${color}" opacity="0.16"/>` +
      `<rect x="${x0.toFixed(1)}" y="${padT}" width="${(x1 - x0).toFixed(1)}" height="${ph}" fill="none" stroke="${color}" stroke-width="1.2" stroke-dasharray="5 4"/>` +
      `<text x="${((x0 + x1) / 2).toFixed(1)}" y="${padT + 12}" text-anchor="middle" font-size="10.5" fill="${color}" font-weight="700">${label}</text>`;
  }

  let dots = '';
  for (const m of markers) {
    const b = Math.round(m.f * (GRID_ROWS - 1));
    const x = X(b);
    const y = Y(avg[b]);
    dots +=
      `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="4" fill="#0d0d0d" stroke="${m.color || '#f7d13d'}" stroke-width="2"/>` +
      `<text x="${(x + 7).toFixed(1)}" y="${(y - 7).toFixed(1)}" font-size="10.5" fill="${m.color || '#f7d13d'}" font-weight="600">${m.label}</text>`;
  }

  const svg =
    svgOpen(W, H) +
    `<defs><linearGradient id="${gid}" x1="0" y1="0" x2="0" y2="1">` +
    `<stop offset="0%" stop-color="#fca50a" stop-opacity="0.42"/>` +
    `<stop offset="100%" stop-color="#fca50a" stop-opacity="0.02"/></linearGradient></defs>` +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#000004" rx="6"/>` +
    grid +
    band +
    `<path d="${area}" fill="url(#${gid})"/>` +
    `<path d="${line}" fill="none" stroke="#f6d746" stroke-width="1.6" stroke-linejoin="round"/>` +
    dots +
    `<text x="${padL + pw}" y="${H - 10}" text-anchor="end" font-size="10" fill="#898781"></text>` +
    `<text x="${padL}" y="${H - 10}" text-anchor="start" font-size="10" fill="#898781">频率 / MHz</text>` +
    `</svg>`;

  return `<figure class="doc-figure">${svg}<figcaption>${caption}</figcaption></figure>`;
}

/**
 * 瀑布缩略图：低分辨率 SVG 色块网格，直接用信号模型列上色。
 * cellsX × cellsY 个 <rect>，用于复现“长图文里大量绘制节点”的体量。
 */
export function waterfallFigure({
  seed = 49445,
  seedOffset = 0,
  cellsX = 44,
  cellsY = 20,
  startCol = 0,
  caption = '',
  faultWindow = null,
} = {}) {
  const W = 660;
  const H = 240;
  const padL = 38;
  const padR = 12;
  const padT = 14;
  const padB = 28;
  const pw = W - padL - padR;
  const ph = H - padT - padB;
  const cw = pw / cellsX;
  const ch = ph / cellsY;
  const model = new SignalModel(seed + seedOffset * 1000 + 13);

  let rects = '';
  for (let cx = 0; cx < cellsX; cx++) {
    const colIndex = startCol + Math.floor((cx / cellsX) * 120);
    const col = model.column(colIndex);
    for (let cy = 0; cy < cellsY; cy++) {
      // cy=0 对应高频（顶部），与主页 y 轴方向保持一致
      const b = Math.round((1 - cy / (cellsY - 1)) * (GRID_ROWS - 1));
      const v = col[b];
      const x = padL + cx * cw;
      const y = padT + cy * ch;
      rects += `<rect x="${x.toFixed(2)}" y="${y.toFixed(2)}" width="${(cw + 0.4).toFixed(2)}" height="${(ch + 0.4).toFixed(2)}" fill="${lutColor(v)}"/>`;
    }
  }

  let overlay = '';
  if (faultWindow) {
    const { x0, x1, y0, y1, color, label } = faultWindow;
    const rx = padL + x0 * pw;
    const ry = padT + y0 * ph;
    const rw = (x1 - x0) * pw;
    const rh = (y1 - y0) * ph;
    overlay =
      `<rect x="${rx.toFixed(1)}" y="${ry.toFixed(1)}" width="${rw.toFixed(1)}" height="${rh.toFixed(1)}" fill="none" stroke="${color}" stroke-width="1.6"/>` +
      `<text x="${(rx + rw / 2).toFixed(1)}" y="${Math.max(padT + 12, ry - 5).toFixed(1)}" text-anchor="middle" font-size="10.5" fill="${color}" font-weight="700">${label}</text>`;
  }

  let axes = '';
  for (const t of FREQ_TICKS) {
    const x = padL + t.at * pw;
    axes += `<text x="${x.toFixed(1)}" y="${H - 9}" text-anchor="middle" font-size="10" fill="#898781">${t.label}</text>`;
  }
  axes += `<text x="${padL - 7}" y="${padT + 4}" text-anchor="end" font-size="10" fill="#898781">1000</text>`;
  axes += `<text x="${padL - 7}" y="${padT + ph}" text-anchor="end" font-size="10" fill="#898781">120</text>`;

  const svg =
    svgOpen(W, H) +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#10100f" rx="6"/>` +
    `<rect x="${padL}" y="${padT}" width="${pw}" height="${ph}" fill="#000004"/>` +
    rects +
    overlay +
    axes +
    `<text x="${padL + pw}" y="${H - 9}" text-anchor="end" font-size="10" fill="#898781">时间 →</text>` +
    `</svg>`;

  return `<figure class="doc-figure">${svg}<figcaption>${caption}</figcaption></figure>`;
}

/**
 * 装置示意框图（少量节点，用于背景章节）。
 */
export function apparatusFigure({ caption = '' } = {}) {
  const W = 660;
  const H = 200;
  const box = (x, y, w, h, title, sub, fill) =>
    `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="10" fill="${fill}" stroke="rgba(255,255,255,0.22)" stroke-width="1.2"/>` +
    `<text x="${x + w / 2}" y="${y + h / 2 - 3}" text-anchor="middle" font-size="13" font-weight="700" fill="#f0efec">${title}</text>` +
    `<text x="${x + w / 2}" y="${y + h / 2 + 15}" text-anchor="middle" font-size="10.5" fill="#898781">${sub}</text>`;
  const arrow = (x1, y1, x2, y2) =>
    `<line x1="${x1}" y1="${y1}" x2="${x2}" y2="${y2}" stroke="#f0a23a" stroke-width="1.8" marker-end="url(#arr)"/>`;
  const svg =
    svgOpen(W, H) +
    `<defs><marker id="arr" markerWidth="9" markerHeight="9" refX="7" refY="4.5" orient="auto">` +
    `<path d="M0,0 L8,4.5 L0,9 Z" fill="#f0a23a"/></marker></defs>` +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#10100f" rx="6"/>` +
    box(24, 70, 120, 60, '光谱探头', '120–1000 MHz', '#23231f') +
    box(184, 70, 130, 60, '前端采集', '2.0 GS/s · 12 bit', '#23231f') +
    box(354, 70, 130, 60, '信号生成/回放', '种子 49445', '#2a2722') +
    box(524, 70, 112, 60, '瀑布显示', '240 列窗口', '#2a2722') +
    arrow(144, 100, 182, 100) +
    arrow(314, 100, 352, 100) +
    arrow(484, 100, 522, 100) +
    `<text x="330" y="34" text-anchor="middle" font-size="12.5" fill="#c9c8c1">实验链路：探头 → 采集 → 确定性信号源 → 实时滚动颜色条</text>` +
    `<text x="330" y="176" text-anchor="middle" font-size="11" fill="#898781">故障说明抽屉中的三类异常均由同一信号模型注入，可与主屏逐列对照</text>` +
    `</svg>`;
  return `<figure class="doc-figure">${svg}<figcaption>${caption}</figcaption></figure>`;
}

/**
 * 故障时间线条形图。
 */
export function timelineFigure({ caption = '' } = {}) {
  const W = 660;
  const H = 210;
  const padL = 96;
  const padR = 20;
  const padT = 26;
  const padB = 34;
  const pw = W - padL - padR;
  const rows = [
    { name: '固定干扰线', start: 0, len: 1, color: '#f6d746', note: '全程存在' },
    { name: '周期扫频 chirp', start: 0, len: 1, color: '#dd513a', note: '160 列周期' },
    { name: '饱和削顶', start: 0.0, len: 0.022, color: '#e66767', note: '每 360 列前 8 列' },
    { name: '探测器掉线', start: 0.556, len: 0.122, color: '#e66767', note: '200–244 列窗口' },
    { name: '瞬态 burst', start: 0.833, len: 0.033, color: '#f0a23a', note: '300–312 列' },
  ];
  const rh = 24;
  const gap = 14;
  let bars = '';
  rows.forEach((r, i) => {
    const y = padT + i * (rh + gap);
    const x = padL + r.start * pw;
    const w = Math.max(6, r.len * pw);
    bars +=
      `<text x="${padL - 10}" y="${y + 16}" text-anchor="end" font-size="11.5" fill="#c9c8c1">${r.name}</text>` +
      `<rect x="${padL}" y="${y}" width="${pw}" height="${rh}" rx="6" fill="#1d1d1c" stroke="rgba(255,255,255,0.08)"/>` +
      `<rect x="${x.toFixed(1)}" y="${y}" width="${w.toFixed(1)}" height="${rh}" rx="6" fill="${r.color}" opacity="0.9"/>` +
      `<text x="${(x + w + 8).toFixed(1)}" y="${y + 16}" font-size="10.5" fill="#898781">${r.note}</text>`;
  });
  let axis = '';
  for (let k = 0; k <= 4; k++) {
    const x = padL + (k / 4) * pw;
    axis += `<text x="${x}" y="${H - 12}" text-anchor="middle" font-size="10" fill="#898781">${(k * 9).toFixed(0)} s</text>`;
  }
  const svg =
    svgOpen(W, H) +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#10100f" rx="6"/>` +
    bars +
    axis +
    `</svg>`;
  return `<figure class="doc-figure">${svg}<figcaption>${caption}</figcaption></figure>`;
}

/**
 * 台账发生频次条形图（纯 SVG 节点）。
 */
export function frequencyBarsFigure({ caption = '' } = {}) {
  const W = 660;
  const H = 210;
  const padL = 150;
  const padR = 40;
  const padT = 20;
  const padB = 30;
  const pw = W - padL - padR;
  const data = [
    { name: '固定干扰线', n: 128, color: '#f6d746' },
    { name: '饱和削顶', n: 12, color: '#e66767' },
    { name: '探测器掉线', n: 9, color: '#e66767' },
    { name: '瞬态 burst', n: 11, color: '#f0a23a' },
    { name: '漂移峰失锁', n: 5, color: '#3987e5' },
  ];
  const max = 130;
  const rh = 26;
  const gap = 12;
  let bars = '';
  data.forEach((d, i) => {
    const y = padT + i * (rh + gap);
    const w = (d.n / max) * pw;
    bars +=
      `<text x="${padL - 10}" y="${y + 18}" text-anchor="end" font-size="11.5" fill="#c9c8c1">${d.name}</text>` +
      `<rect x="${padL}" y="${y}" width="${pw}" height="${rh}" rx="6" fill="#1d1d1c"/>` +
      `<rect x="${padL}" y="${y}" width="${w.toFixed(1)}" height="${rh}" rx="6" fill="${d.color}"/>` +
      `<text x="${(padL + w + 8).toFixed(1)}" y="${y + 18}" font-size="11.5" fill="#f0efec" font-weight="700">${d.n}</text>`;
  });
  const svg =
    svgOpen(W, H) +
    `<rect x="0" y="0" width="${W}" height="${H}" fill="#10100f" rx="6"/>` +
    bars +
    `<text x="${padL + pw}" y="${H - 8}" text-anchor="end" font-size="10.5" fill="#898781">最近 24 h 发生次数</text>` +
    `</svg>`;
  return `<figure class="doc-figure">${svg}<figcaption>${caption}</figcaption></figure>`;
}

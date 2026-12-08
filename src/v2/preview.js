// 乙版（正例）入口：首屏只加载预览必需的代码（本文件 + 潮位场数据模块）。
// 等深线的计算与绘图代码（contour-main.js / contour-worker.js / marching.js）
// 只在第一次打开等深线页时才动态加载。

import { GRID, STATIONS, CURRENT_STATION, stationSeries, tideHeight } from '../shared/field.js';

const view = document.querySelector('#view');
const timeSlider = document.querySelector('#time');
const timeOut = document.querySelector('#timeOut');
const station = STATIONS[CURRENT_STATION];
document.querySelector('#stationInfo').textContent = `当前测点：${station.name}（${station.id}）`;

let currentT = Number(timeSlider.value);
let contourMod = null;   // 动态加载后的等深线模块（加载一次后常驻）
let contourOpen = false;

window.__idle = true;
window.__drawn = false;

// ---------- 预览（轻量：只采样测点曲线 + 低分辨率缩略图） ----------
function showPreview() {
  contourOpen = false;
  view.innerHTML = `
    <div class="row">
      <div>
        <p>海区缩略图（当前时间片水深）：</p>
        <canvas id="mini" width="320" height="200"></canvas>
      </div>
      <div>
        <p>本测点 48 小时潮位曲线：</p>
        <canvas id="curve" width="320" height="140"></canvas>
        <p><button id="openContour">打开等深线大图</button></p>
      </div>
    </div>
    <p class="note">读法提示：颜色越浅水越浅；红线是所选阈值的等深线，同一条线上水深相等，线越密水深变化越急。</p>`;
  drawMini();
  drawCurve();
  view.querySelector('#openContour').addEventListener('click', openContour);
}

function drawMini() {
  const cv = view.querySelector('#mini');
  const ctx = cv.getContext('2d');
  const nx = 96, ny = 60;
  const img = ctx.createImageData(nx, ny);
  let mn = Infinity, mx = -Infinity;
  const g = new Float32Array(nx * ny);
  for (let j = 0; j < ny; j++) for (let i = 0; i < nx; i++) {
    const v = tideHeight(i / (nx - 1), j / (ny - 1), currentT);
    g[j * nx + i] = v;
    if (v < mn) mn = v; if (v > mx) mx = v;
  }
  const span = mx - mn || 1;
  for (let i = 0; i < g.length; i++) {
    const u = (g[i] - mn) / span;
    img.data[i * 4] = 8 + 232 * u;
    img.data[i * 4 + 1] = 48 + 182 * u;
    img.data[i * 4 + 2] = 107 + 73 * u;
    img.data[i * 4 + 3] = 255;
  }
  const tmp = document.createElement('canvas');
  tmp.width = nx; tmp.height = ny;
  tmp.getContext('2d').putImageData(img, 0, 0);
  ctx.imageSmoothingEnabled = true;
  ctx.drawImage(tmp, 0, 0, cv.width, cv.height);
  for (const s of STATIONS) {
    ctx.fillStyle = s === station ? '#ffdd00' : '#ffffff';
    ctx.beginPath();
    ctx.arc(s.x * cv.width, s.y * cv.height, s === station ? 5 : 3, 0, 7);
    ctx.fill();
  }
}

function drawCurve() {
  const cv = view.querySelector('#curve');
  const ctx = cv.getContext('2d');
  const series = stationSeries(station);
  let mn = Infinity, mx = -Infinity;
  for (const v of series) { if (v < mn) mn = v; if (v > mx) mx = v; }
  ctx.clearRect(0, 0, cv.width, cv.height);
  ctx.strokeStyle = '#0b3d66';
  ctx.lineWidth = 1.6;
  ctx.beginPath();
  for (let t = 0; t < series.length; t++) {
    const x = (t / (series.length - 1)) * cv.width;
    const y = cv.height - ((series[t] - mn) / (mx - mn)) * (cv.height - 14) - 7;
    t === 0 ? ctx.moveTo(x, y) : ctx.lineTo(x, y);
  }
  ctx.stroke();
  const cx = (currentT / (series.length - 1)) * cv.width;
  ctx.strokeStyle = '#c81e1e';
  ctx.beginPath(); ctx.moveTo(cx, 0); ctx.lineTo(cx, cv.height); ctx.stroke();
}

// ---------- 打开等深线：此时才加载计算/绘图代码 ----------
async function openContour() {
  if (!contourMod) contourMod = await import('./contour-main.js');
  contourOpen = true;
  contourMod.mount(view, {
    getT: () => currentT,
    onExit: showPreview,
  });
}

// ---------- 全局时间滑块：永远只更新“想要哪一片”，计算由等深线模块自行合并 ----------
timeSlider.addEventListener('input', () => {
  currentT = Number(timeSlider.value);
  timeOut.textContent = `第 ${currentT} 片`;
  if (!contourOpen) { drawMini(); drawCurve(); }
  if (contourMod) contourMod.setTime(currentT); // 关闭状态下也只记录目标，回来自动算当前片
});
timeOut.textContent = `第 ${currentT} 片`;

showPreview();

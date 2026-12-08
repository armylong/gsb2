// 甲版（反例）：预览、等深线 UI、计算、绘图全部静态引入 —— 首屏就把所有脚本发下去；
// 等深线计算直接在主线程跑，每个 input 事件排一个 setTimeout，不合并、不判过期；
// 退出等深线页后，已经排队的计算照样执行，继续堵主线程。

import { GRID, STATIONS, CURRENT_STATION, stationSeries } from '../shared/field.js';
import { sampleGrid, contourSegments, depthImage, strokeSegments } from '../shared/marching.js';

const view = document.querySelector('#view');
const timeSlider = document.querySelector('#time');
const timeOut = document.querySelector('#timeOut');
const station = STATIONS[CURRENT_STATION];
document.querySelector('#stationInfo').textContent = `当前测点：${station.name}（${station.id}）`;

let currentT = Number(timeSlider.value);
let mode = 'preview';
let pending = 0; // 已排队未执行的计算数
window.__idle = true;
window.__drawn = false;

function updateIdle() {
  window.__idle = pending === 0;
  if (window.__idle) window.__idleAt = performance.now();
}

// ---------- 预览 ----------
function showPreview() {
  mode = 'preview';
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
  view.querySelector('#openContour').addEventListener('click', showContour);
}

function drawMini() {
  const cv = view.querySelector('#mini');
  const ctx = cv.getContext('2d');
  const nx = 96, ny = 60;
  const g = sampleGrid(nx, ny, currentT);
  const img = depthImage(g, nx, ny);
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

// ---------- 等深线 ----------
let contourCtx = null;
let threshold = 2.5;

function showContour() {
  mode = 'contour';
  view.innerHTML = `
    <p>
      <label>等深线阈值 <input id="thr" type="range" min="0.5" max="4.5" step="0.25" value="${threshold}"><output id="thrOut">${threshold.toFixed(2)} m</output></label>
      <button id="back">返回预览</button>
    </p>
    <p id="status"></p>
    <canvas id="big" width="${GRID.nx}" height="${GRID.ny}" style="max-width:100%"></canvas>`;
  contourCtx = view.querySelector('#big').getContext('2d');
  view.querySelector('#back').addEventListener('click', showPreview);
  view.querySelector('#thr').addEventListener('input', (e) => {
    threshold = Number(e.target.value);
    view.querySelector('#thrOut').textContent = `${threshold.toFixed(2)} m`;
    scheduleCompute();
  });
  scheduleCompute();
}

// 反例核心：每个输入事件都排一份完整计算，不合并、不取消、不判断结果是否过期；
// 退出本页后队列照样跑完（继续占主线程）。
function scheduleCompute() {
  const t = currentT, thr = threshold;
  pending++;
  updateIdle();
  const status = view.querySelector('#status');
  if (status) status.textContent = `排队计算中（待算 ${pending} 份）…`;
  setTimeout(() => {
    const g = sampleGrid(GRID.nx, GRID.ny, t);          // 重：25 万次采样
    const segs = contourSegments(g, GRID.nx, GRID.ny, thr); // 重：25 万格等值线提取
    const img = depthImage(g, GRID.nx, GRID.ny);
    if (mode === 'contour' && contourCtx) {
      contourCtx.putImageData(img, 0, 0);
      strokeSegments(contourCtx, segs);
      window.__drawn = true;
      const s = view.querySelector('#status');
      if (s) s.textContent = `已绘制：第 ${t} 片 / 阈值 ${thr.toFixed(2)} m`;
    }
    pending--;
    updateIdle();
  }, 0);
}

// ---------- 全局时间滑块 ----------
timeSlider.addEventListener('input', () => {
  currentT = Number(timeSlider.value);
  timeOut.textContent = `第 ${currentT} 片`;
  if (mode === 'preview') { drawMini(); drawCurve(); }
  else scheduleCompute();
});
timeOut.textContent = `第 ${currentT} 片`;

showPreview();

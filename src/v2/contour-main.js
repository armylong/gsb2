// 乙版等深线控制器（动态加载，只加载一次，之后常驻）。
// 要点：
//  - 计算在 Web Worker 里跑，主线程只负责发目标和画结果；
//  - 连续拖时间只保留最后一个目标（worker 空闲时才发最新目标，旧的排队请求直接丢弃）；
//  - 旧计算回来时对不上当前目标就丢弃，不画；
//  - 退出等深线页不取消、不阻塞：worker 继续算，时间滑块立即可用；
//  - 重新打开时状态栏直接显示正在算的是哪一片，上次结果立即重绘。

import { GRID } from '../shared/field.js';
import { strokeSegments } from '../shared/marching.js';

const worker = new Worker(new URL('./contour-worker.js', import.meta.url), { type: 'module' });

const desired = { t: 12, threshold: 2.5 }; // 当前想要的结果
let inFlight = null;   // { seq, t, threshold }
let lastResult = null; // { t, threshold, segs, bmp }
let seq = 0;
let view = null;       // 打开时挂上的视图 { ctx, status, thrOut }

function updateIdle() {
  const caughtUp = lastResult && lastResult.t === desired.t && lastResult.threshold === desired.threshold;
  window.__idle = !inFlight && caughtUp;
  if (window.__idle) window.__idleAt = performance.now();
}

function pump() {
  if (inFlight) return;
  if (lastResult && lastResult.t === desired.t && lastResult.threshold === desired.threshold) {
    updateIdle();
    return;
  }
  inFlight = { seq: ++seq, t: desired.t, threshold: desired.threshold };
  refreshStatus();
  worker.postMessage(inFlight);
  updateIdle();
}

worker.onmessage = (e) => {
  const msg = e.data;
  inFlight = null;
  const stillWanted = msg.t === desired.t && msg.threshold === desired.threshold;
  if (stillWanted) {
    if (lastResult) lastResult.bmp.close();
    lastResult = msg;
    if (view) drawResult();
  } else {
    msg.bmp.close(); // 旧结果：对当前目标无用，丢弃不画
  }
  refreshStatus();
  pump(); // 若期间目标又变了，接着算最新的那一份
  updateIdle();
};

function drawResult() {
  const { ctx, canvas } = view;
  ctx.drawImage(lastResult.bmp, 0, 0, canvas.width, canvas.height);
  strokeSegments(ctx, lastResult.segs);
  window.__drawn = true;
}

function refreshStatus() {
  if (!view) return;
  if (inFlight) {
    view.status.textContent = `正在计算：第 ${inFlight.t} 片 / 阈值 ${inFlight.threshold.toFixed(2)} m`;
  } else if (lastResult) {
    view.status.textContent = `就绪：第 ${lastResult.t} 片 / 阈值 ${lastResult.threshold.toFixed(2)} m`;
  }
}

export function mount(container, { getT, onExit }) {
  desired.t = getT();
  container.innerHTML = `
    <p>
      <label>等深线阈值 <input id="thr" type="range" min="0.5" max="4.5" step="0.25" value="${desired.threshold}"><output id="thrOut">${desired.threshold.toFixed(2)} m</output></label>
      <button id="back">返回预览</button>
    </p>
    <p id="status"></p>
    <canvas id="big" width="${GRID.nx}" height="${GRID.ny}" style="max-width:100%"></canvas>`;
  const canvas = container.querySelector('#big');
  view = {
    canvas,
    ctx: canvas.getContext('2d'),
    status: container.querySelector('#status'),
  };
  container.querySelector('#back').addEventListener('click', () => {
    view = null; // 退出不取消计算：worker 继续，结果缓存着，回来直接重绘
    onExit();
  });
  container.querySelector('#thr').addEventListener('input', (e) => {
    desired.threshold = Number(e.target.value);
    container.querySelector('#thrOut').textContent = `${desired.threshold.toFixed(2)} m`;
    refreshStatus();
    pump();
  });
  if (lastResult) drawResult(); // 有旧结果先画上，算新的到了再覆盖
  refreshStatus();              // 正在算的话，状态栏标明是哪一片
  pump();
}

export function setTime(t) {
  desired.t = t;
  refreshStatus();
  pump();
}

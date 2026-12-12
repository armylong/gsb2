// 校版台主控。
import { TileLoader, TILE_STATE } from "./loader.js";
import { Pane } from "./pane.js";
import {
  loadReviews, saveReviews, upsertReview, deleteReview,
  loadActive, saveActive, clearActive, newReview,
} from "./review-store.js";

const manifest = await fetch("/api/manifest", { cache: "no-store" }).then(r => r.json());
const loader = new TileLoader(manifest);

const canvasL = document.getElementById("canvas-left");
const canvasR = document.getElementById("canvas-right");
const paneL = new Pane("left", canvasL, loader, manifest);
const paneR = new Pane("right", canvasR, loader, manifest);
const panes = { left: paneL, right: paneR };

let linked = true;
let currentArt = null;          // 当前联动点(图纸坐标)
let snappedMark = null;
let activeReview = null;
let arrivalsRunning = false;

// ---- 版本下拉 ----
function fillSelect(sel, selected) {
  sel.innerHTML = "";
  for (const v of manifest.versions) {
    const o = document.createElement("option");
    o.value = v.id;
    o.textContent = `${v.id} · ${v.label}`;
    sel.appendChild(o);
  }
  sel.value = selected;
}
const selL = document.getElementById("sel-left");
const selR = document.getElementById("sel-right");
fillSelect(selL, "A");
fillSelect(selR, "B");
paneL.setVersion("A");
paneR.setVersion("B");

// ---- 恢复上次复核会话 ----
const saved = loadActive();
if (saved) {
  if (manifest.versions.some(v => v.id === saved.left) &&
      manifest.versions.some(v => v.id === saved.right)) {
    selL.value = saved.left; selR.value = saved.right;
    paneL.setVersion(saved.left); paneR.setVersion(saved.right);
    currentArt = saved.cursorArt ?? null;
    activeReview = saved.review ?? null;
  }
}

function persistActive() {
  saveActive({
    left: paneL.versionId, right: paneR.versionId,
    cursorArt: currentArt, review: activeReview,
  });
}

// ---- 选择版本(钉住; 不影响已存复核单) ----
selL.addEventListener("change", () => { paneL.setVersion(selL.value); refreshLink(); persistActive(); });
selR.addEventListener("change", () => { paneR.setVersion(selR.value); refreshLink(); persistActive(); });

// ---- 视图交互 ----
for (const [side, canvas] of [["left", canvasL], ["right", canvasR]]) {
  let dragging = false, last = null, moved = false;
  canvas.addEventListener("pointerdown", e => {
    dragging = true; moved = false; last = { x: e.clientX, y: e.clientY };
    canvas.setPointerCapture(e.pointerId);
  });
  canvas.addEventListener("pointermove", e => {
    const rect = canvas.getBoundingClientRect();
    const sx = e.clientX - rect.left, sy = e.clientY - rect.top;
    if (dragging) {
      const dx = e.clientX - last.x, dy = e.clientY - last.y;
      if (Math.abs(dx) + Math.abs(dy) > 2) moved = true;
      panes[side].panBy(dx, dy);
      if (linked) panes[side === "left" ? "right" : "left"].syncViewFrom(panes[side]);
      last = { x: e.clientX, y: e.clientY };
      perfNote();
    } else {
      hoverReadout(side, sx, sy);
    }
  });
  canvas.addEventListener("pointerup", e => {
    dragging = false;
    if (!moved) {
      const rect = canvas.getBoundingClientRect();
      clickLocate(side, e.clientX - rect.left, e.clientY - rect.top);
    }
  });
  canvas.addEventListener("wheel", e => {
    e.preventDefault();
    const rect = canvas.getBoundingClientRect();
    const factor = Math.exp(-e.deltaY * 0.0015);
    const p = panes[side];
    p.zoomAt(e.clientX - rect.left, e.clientY - rect.top, factor);
    if (linked) panes[side === "left" ? "right" : "left"].syncViewFrom(p);
    perfNote();
  }, { passive: false });
}

// ---- 定位: 一侧点击 -> 图纸坐标 -> 两侧联动 ----
function nearestMark(ax, ay) {
  let best = null, bd = 1e18;
  for (const m of manifest.marks) {
    const d = Math.hypot(m.x - ax, m.y - ay);
    if (d < bd) { bd = d; best = m; }
  }
  // 吸附半径随缩放变化(屏幕约 14px)
  const pane = paneL;
  const rad = 14 / pane.scale;
  return bd <= rad ? best : null;
}

function clickLocate(side, sx, sy) {
  const pane = panes[side];
  const art = pane.screenToArt(sx, sy);
  snappedMark = nearestMark(art.x, art.y);
  currentArt = snappedMark ? { x: snappedMark.x, y: snappedMark.y } : art;
  refreshLink();
  persistActive();
}

function hoverReadout(side, sx, sy) {
  const pane = panes[side];
  const art = pane.screenToArt(sx, sy);
  updateReadout(panes.left, paneL === pane ? art : (currentArt ?? art));
  updateReadout(panes.right, paneR === pane ? art : (currentArt ?? art));
}

function refreshLink() {
  if (currentArt && linked) {
    paneL.cursorArt = currentArt;
    paneR.cursorArt = currentArt;
  } else {
    paneL.cursorArt = paneR.cursorArt = null;
  }
  if (currentArt) {
    updateReadout(paneL, currentArt);
    updateReadout(paneR, currentArt);
    document.getElementById("info-link").textContent =
      `联动点 图纸坐标 (${Math.round(currentArt.x)}, ${Math.round(currentArt.y)})` +
      (snappedMark ? ` · 吸附定位点 #${snappedMark.id}` : "");
  }
  paneL.scheduleDraw(); paneR.scheduleDraw();
}

function updateReadout(pane, art) {
  const r = pane.readoutAt(art.x, art.y);
  const el = document.getElementById(`readout-${pane.side}`);
  const stateEl = document.getElementById(`state-${pane.side}`);
  let stateHtml, cls;
  if (!r.covered) {
    stateHtml = "未扫到(该版本覆盖区外)"; cls = "miss";
  } else if (r.tileState === TILE_STATE.PENDING) {
    stateHtml = "细图未到 · 当前显示粗图"; cls = "pending";
  } else {
    stateHtml = "已到细图"; cls = "ok";
  }
  el.innerHTML =
    `<span class="${cls}">${stateHtml}</span>\n` +
    `版本 ${r.versionId} · 原图读数 native (${r.native.x}, ${r.native.y}) · ` +
    `图纸 (${r.art.x}, ${r.art.y}) · 金字塔 L${r.level}`;
  stateEl.textContent = `覆盖${r.covered ? "内" : "外"} / ${r.tileState}`;
  stateEl.className = "pane-state " + (r.covered ? (r.tileState === TILE_STATE.PENDING ? "pending" : "ok") : "miss");
}

// ---- 按钮 ----
document.getElementById("btn-fit").addEventListener("click", () => {
  paneL.fitOverview(); paneR.fitOverview();
});
document.getElementById("btn-sync").addEventListener("click", e => {
  linked = !linked;
  e.target.textContent = "联动定位:" + (linked ? "开" : "关");
  e.target.classList.toggle("active", linked);
  refreshLink();
});

// ---- 模拟补扫到达 ----
const btnArrivals = document.getElementById("btn-arrivals");
async function setArrivals(on) {
  await fetch(`/api/control/arrivals/${on ? "start" : "stop"}`, { method: "POST" });
  arrivalsRunning = on;
  btnArrivals.textContent = "模拟补扫:" + (on ? "运行中" : "停");
  btnArrivals.classList.toggle("active", on);
}
btnArrivals.addEventListener("click", () => setArrivals(!arrivalsRunning));

// 轮询到达状态: 仅在模拟补扫运行时启用, 停止后零轮询流量。
// 用服务端快照对账(pending->present 单向迁移), 然后驱动一次重绘。
setInterval(async () => {
  if (!arrivalsRunning) return;
  try {
    const snap = await fetch("/api/state", { cache: "no-store" }).then(r => r.json());
    for (const vid of Object.keys(snap)) {
      loader.reconcile(vid, snap[vid].pending);
    }
    paneL.scheduleDraw(); paneR.scheduleDraw();
  } catch { /* 离线静默 */ }
}, 500);

// ---- 复核单抽屉 ----
const drawer = document.getElementById("drawer");
document.getElementById("btn-review").addEventListener("click", () => {
  drawer.hidden = !drawer.hidden;
  renderReviewPanel();
});
document.getElementById("btn-drawer-close").addEventListener("click", () => { drawer.hidden = true; });

function ensureReview() {
  // 复核单在首次圈点时创建, 并钉住"此刻"两版; 之后下拉换版/补扫都不改它。
  if (!activeReview) {
    activePinned.left = paneL.versionId;
    activePinned.right = paneR.versionId;
    activeReview = newReview(activePinned.left, activePinned.right);
  }
  return activeReview;
}

const activePinned = { left: null, right: null };

document.getElementById("btn-add-spot").addEventListener("click", () => {
  if (!currentArt) { alert("先在任一视图上点选要圈住的位置"); return; }
  const rv = ensureReview();
  const note = document.getElementById("spot-note").value.trim();
  const rl = paneL.readoutAt(currentArt.x, currentArt.y);
  const rr = paneR.readoutAt(currentArt.x, currentArt.y);
  rv.spots.push({
    id: "S" + (rv.spots.length + 1),
    art: { x: Math.round(currentArt.x), y: Math.round(currentArt.y) },
    markId: snappedMark?.id ?? null,
    note,
    left: { version: rl.versionId, native: rl.native, covered: rl.covered, tileState: rl.tileState },
    right: { version: rr.versionId, native: rr.native, covered: rr.covered, tileState: rr.tileState },
  });
  paneL.markers = rv.spots.map(s => ({ x: s.art.x, y: s.art.y }));
  paneR.markers = rv.spots.map(s => ({ x: s.art.x, y: s.art.y }));
  paneL.scheduleDraw(); paneR.scheduleDraw();
  persistActive(); renderReviewPanel();
});

document.getElementById("btn-save-review").addEventListener("click", () => {
  if (!activeReview || activeReview.spots.length === 0) { alert("还没有圈点"); return; }
  upsertReview(activeReview);
  persistActive(); renderReviewPanel();
});

function renderReviewPanel() {
  const rv = activeReview;
  const meta = document.getElementById("review-meta");
  const spotList = document.getElementById("spot-list");
  if (!rv) {
    meta.textContent = "尚未创建复核单。在图上定位后点「圈住当前位置」。";
    spotList.innerHTML = "";
  } else {
    meta.innerHTML =
      `复核单 <b>${rv.id}</b><br>钉住版本: 左 <b>${rv.leftVersion}</b> · 右 <b>${rv.rightVersion}</b>` +
      (rv.createdAt ? `<br>创建于 ${rv.createdAt}` : "");
    spotList.innerHTML = rv.spots.map(s => {
      const tag = side => !s[side].covered
        ? '<span class="tag miss">未扫到</span>'
        : s[side].tileState === TILE_STATE.PENDING
          ? '<span class="tag pending">细图未到</span>'
          : '<span class="tag ok">细图</span>';
      return `<li><div class="spot-row">
        <b>${s.id}</b> 图纸(${s.art.x},${s.art.y}) ${s.markId ? "定位点#" + s.markId : ""}
        ${s.note ? "· " + escapeHtml(s.note) : ""}
      </div>
      <div style="margin-top:3px">左 ${s.left.version} native(${s.left.native.x},${s.left.native.y}) ${tag("left")}
       · 右 ${s.right.version} native(${s.right.native.x},${s.right.native.y}) ${tag("right")}</div>
      <div class="spot-row" style="margin-top:4px">
        <button data-goto="${s.id}">回到此位置</button>
        <button data-del="${s.id}">删除</button>
      </div></li>`;
    }).join("");
    spotList.querySelectorAll("[data-goto]").forEach(b => b.addEventListener("click", () => {
      const s = rv.spots.find(x => x.id === b.dataset.goto);
      currentArt = { x: s.art.x, y: s.art.y };
      snappedMark = manifest.marks.find(m => m.id === s.markId) ?? null;
      refreshLink(); persistActive();
    }));
    spotList.querySelectorAll("[data-del]").forEach(b => b.addEventListener("click", () => {
      rv.spots = rv.spots.filter(x => x.id !== b.dataset.del);
      paneL.markers = paneR.markers = rv.spots.map(s => ({ x: s.art.x, y: s.art.y }));
      paneL.scheduleDraw(); paneR.scheduleDraw();
      persistActive(); renderReviewPanel();
    }));
  }
  const savedList = document.getElementById("review-list");
  savedList.innerHTML = loadReviews().map(r =>
    `<li><div class="spot-row"><b>${r.id}</b> 左${r.leftVersion}/右${r.rightVersion} · ${r.spots.length}点
      <button data-open="${r.id}">打开</button>
      <button data-rm="${r.id}">删除</button></div></li>`).join("");
  savedList.querySelectorAll("[data-open]").forEach(b => b.addEventListener("click", () => {
    const r = loadReviews().find(x => x.id === b.dataset.open);
    activeReview = JSON.parse(JSON.stringify(r)); // 深拷贝, 不污染已存记录
    selL.value = r.leftVersion; selR.value = r.rightVersion;
    paneL.setVersion(r.leftVersion); paneR.setVersion(r.rightVersion);
    paneL.markers = paneR.markers = r.spots.map(s => ({ x: s.art.x, y: s.art.y }));
    if (r.spots[0]) { currentArt = { ...r.spots[0].art }; snappedMark = null; refreshLink(); }
    persistActive(); renderReviewPanel();
  }));
  savedList.querySelectorAll("[data-rm]").forEach(b => b.addEventListener("click", () => {
    deleteReview(b.dataset.rm); renderReviewPanel();
  }));
  const hasReview = !!(rv && rv.spots.length);
  for (const id of ["btn-preview", "btn-export-zip", "btn-export-html"])
    document.getElementById(id).disabled = !hasReview;
  document.getElementById("preview-slot").innerHTML = "";
}

function escapeHtml(s) {
  return s.replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

// ---- 预览/导出: 仅在点击时动态加载 exporter, 平时零相关流量 ----
let exporterMod = null;
async function ensureExporter() {
  if (!exporterMod) exporterMod = await import("./exporter.js");
  return exporterMod;
}
document.getElementById("btn-preview").addEventListener("click", async () => {
  const { buildExport } = await ensureExporter();
  const { html } = await buildExport(activeReview, loader, manifest);
  const slot = document.getElementById("preview-slot");
  slot.innerHTML = "";
  const iframe = document.createElement("iframe");
  iframe.srcdoc = html;
  slot.appendChild(iframe);
});
document.getElementById("btn-export-html").addEventListener("click", async () => {
  const { buildExport } = await ensureExporter();
  const { html } = await buildExport(activeReview, loader, manifest);
  download(new Blob([html], { type: "text/html" }), `${activeReview.id}.html`);
});
document.getElementById("btn-export-zip").addEventListener("click", async () => {
  const { buildExport } = await ensureExporter();
  const { zip } = await buildExport(activeReview, loader, manifest);
  download(zip, `${activeReview.id}.zip`);
});
function download(blob, name) {
  const a = document.createElement("a");
  a.href = URL.createObjectURL(blob);
  a.download = name; a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

// ---- 性能埋点(供自动化核对) ----
const perf = { events: 0, latencies: [], lastTs: 0 };
function perfNote() {
  const now = performance.now();
  perf.events++;
  if (perf.lastTs) perf.latencies.push(now - perf.lastTs);
  perf.lastTs = now;
}
window.__proof = {
  manifest, loader, paneL, paneR,
  clickLocate, refreshLink, setArrivals,
  perf,
  async resetServer() {
    await fetch("/api/control/reset", { method: "POST" });
    loader.arrived.forEach(s => s.clear());
  },
  setView(side, artX, artY, scale) {
    const p = panes[side];
    p.scale = scale;
    // 让图纸点 (artX, artY) 落在屏幕中心, 而非视口左上角
    p.origin = { x: artX - p.w / (2 * scale), y: artY - p.h / (2 * scale) };
    loader.bumpGen();
    p.scheduleDraw();
  },
  setCursorArt(ax, ay) {
    currentArt = { x: ax, y: ay };
    snappedMark = null;
    refreshLink();
  },
  pan(side, dx, dy) {
    const p = panes[side];
    p.panBy(dx, dy);
    if (linked) panes[side === "left" ? "right" : "left"].syncViewFrom(p);
    perfNote();
  },
  zoom(side, factor) {
    const p = panes[side];
    p.zoomAt(p.w / 2, p.h / 2, factor);
    if (linked) panes[side === "left" ? "right" : "left"].syncViewFrom(p);
    perfNote();
  },
  // 等两侧都完成一次实际重绘(联动跟随的严格计时口径)
  async waitBothPainted(prevL, prevR) {
    const go = async (pane, prev) => {
      let guard = 0;
      while (pane.frameCount <= prev && guard++ < 50) await pane.scheduleDraw();
    };
    await Promise.all([go(paneL, prevL), go(paneR, prevR)]);
  },
  readout(side, artX, artY) { return panes[side].readoutAt(artX, artY); },
  getReview: () => activeReview,
  waitForRaf: () => new Promise(r => requestAnimationFrame(() => r())),
};

// 初始总览; 之后只有容器尺寸真正变化时才同步画布大小, 不重置用户视图
function initFit() {
  paneL.resize(); paneR.resize();
  paneL.fitOverview(); paneR.fitOverview();
  refreshLink();
}
let lastStageSize = "";
new ResizeObserver(() => {
  const el = document.querySelector(".stage");
  const sig = `${el.clientWidth}x${el.clientHeight}`;
  if (sig === lastStageSize) return;
  lastStageSize = sig;
  paneL.resize(); paneR.resize();
}).observe(document.querySelector(".stage"));
initFit();

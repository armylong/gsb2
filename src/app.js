// App shell. Connects the check-in form (always available) to the store, and
// wires the "open map" entry to the lazily imported map controller.
//
// The map module (mapview.js -> map.js -> map-core.js) is *not* imported here
// at module scope: the click is the only thing that fetches it.

import { parseSeatCode } from "./seatcode.js";
import { createStore } from "./store.js";

const els = {
  note: document.getElementById("venue-note"),
  form: document.getElementById("checkin-form"),
  input: document.getElementById("seat-input"),
  undo: document.getElementById("undo-btn"),
  status: document.getElementById("form-status"),
  records: document.getElementById("records"),
  emptyRecords: document.getElementById("empty-records"),
  count: document.getElementById("checked-count"),
  openMap: document.getElementById("open-map"),
  closeMap: document.getElementById("close-map"),
  mapPanel: document.getElementById("map-panel"),
  mapRoot: document.getElementById("map-root"),
  mapNote: document.getElementById("map-note"),
  mapStatus: document.getElementById("map-status"),
  zoomIn: document.getElementById("zoom-in"),
  zoomOut: document.getElementById("zoom-out"),
  zoomReset: document.getElementById("zoom-reset"),
};

// Bench/readout hooks. Kept tiny and inert in production.
const bench = (window.__checkinBench = {
  marks: [],
  status: [],
  ready: false,
  records: [],
});

function mark(name, detail) {
  bench.marks.push({ name, t: performance.now(), detail: detail || null });
}

const venue = await loadVenue();
els.note.textContent = `${venue.name} · 共 ${venue.totalSeats} 个座位 · 三区（正厅/楼座/顶层）`;

const store = createStore({
  venue,
  storage: safeStorage(),
  now: () => performance.now(),
});

bench.store = {
  submit: (action, raw, source) => store.submit((r) => parseSeatCode(r, venue), { action, raw, source }),
  state: () => ({
    count: store.state().count,
    records: store.state().records.map(recordView),
  }),
  parse: (raw) => parseSeatCode(raw, venue),
};
bench.parse = (raw) => parseSeatCode(raw, venue);

// ---- check-in form ------------------------------------------------------

const parse = (raw) => parseSeatCode(raw, venue);

function submit(action) {
  const raw = els.input.value;
  const record = store.submit(parse, { action, raw, source: action === "undo" ? "undo" : "form" });
  showRecordStatus(record);
  // Clear on a successful mutation, so consecutive scans/typing stay fluid;
  // keep the text on failure so the user can correct it.
  if (record.ok && record.applies) {
    els.input.value = "";
  }
  els.input.focus();
  return record;
}

els.form.addEventListener("submit", (event) => {
  event.preventDefault();
  submit("checkin");
});

// Undo works on the current field value; empty field = undo the latest record.
els.undo.addEventListener("click", () => {
  let raw = els.input.value.trim();
  if (!raw) {
    const last = store
      .state()
      .records.find((r) => r.ok && r.applies && r.action === "checkin");
    if (!last) {
      showRecordStatus({ ok: false, message: "没有可撤销的签到" });
      return;
    }
    raw = last.code;
  }
  const record = store.submit(parse, { action: "undo", raw, source: "undo" });
  showRecordStatus(record);
  els.input.value = "";
  els.input.focus();
});

function showRecordStatus(record) {
  const msg = !record.ok
    ? record.message
    : record.action === "checkin"
      ? record.applies
        ? `已签到 ${record.description}`
        : `${record.code} 已是签到状态`
      : record.applies
        ? `已撤销 ${record.code}`
        : `${record.code} 本来就没有签到`;
  els.status.textContent = msg;
  els.status.classList.toggle("ok", record.ok);
  els.status.classList.toggle("err", !record.ok);
  els.status.dataset.seq = String(record.seq);
}

// ---- records + count ----------------------------------------------------

function recordView(r) {
  return {
    seq: r.seq,
    action: r.action,
    ok: r.ok,
    applies: r.applies,
    code: r.code,
    raw: r.raw,
    index: r.index,
    message: r.message || null,
    at: r.at,
  };
}

function renderRecords(state, record) {
  const list = state.records;
  els.count.textContent = `已签到 ${state.count} 人`;
  els.emptyRecords.hidden = list.length > 0;
  bench.records = list.map(recordView);

  const frag = document.createDocumentFragment();
  for (const r of list) {
    const li = document.createElement("li");
    li.className = r.ok ? r.action : "failed";
    li.dataset.seq = String(r.seq);
    const seq = document.createElement("span");
    seq.className = "seq";
    seq.textContent = "#" + r.seq;
    const code = document.createElement("span");
    code.className = "code";
    if (r.ok) {
      code.textContent = (r.action === "checkin" ? "签到 " : "撤销 ") + r.code;
    } else {
      code.textContent = `无效 ${r.raw || "（空）"}`;
    }
    const meta = document.createElement("span");
    meta.className = "meta";
    meta.textContent = r.ok ? (r.applies ? "" : "无变化") : r.message || "";
    li.append(seq, code, meta);
    frag.appendChild(li);
  }
  els.records.replaceChildren(frag);
}

store.subscribe(renderRecords);

// ---- map ---------------------------------------------------------------

let mapController = null;
let pendingOpen = null;
let mapOpen = false;

function setMapStatus(text) {
  els.mapStatus.textContent = text;
}

// Map phase -> short status line, and bench timeline entry.
function onMapStatus(entry) {
  bench.status.push({ ...entry, t: performance.now() });
  const line = {
    "geometry:request": "正在请求座位数据…",
    "geometry:parsed": `座位数据就绪（解析 ${entry.parseMs} ms）`,
    "build:start": "正在处理排座图…",
    "build:done": `排座图处理完成（${entry.ms} ms，${entry.seats} 座）`,
    "render:start": "正在绘制…",
    "render:done": `绘制完成（${entry.ms} ms）`,
    ready: `就绪 · ${entry.seats} 座`,
    "geometry:failed": "座位数据加载失败",
    "geometry:empty": "排座图为空",
    "build:failed": "排座图处理失败",
    "render:failed": "排座图绘制失败",
    "refresh:done": "已按最新签到状态重绘",
    "map:hover": entry.code ? `悬停 ${entry.code}` : "就绪",
    "map:activate": entry.ok ? `${entry.action === "checkin" ? "已签到" : "已撤销"} ${entry.code}` : "操作失败",
    closed: "已收起",
  }[entry.phase];
  if (line) setMapStatus(line);
}

async function openMap(options = {}) {
  const params = new URLSearchParams(location.search);
  const mode = options.mode || params.get("mapMode") || "worker";
  const simulation = options.simulation || params.get("simulate") || "none";
  const oneShot = Boolean(options.oneShot) || params.get("oneShot") === "1";

  els.mapPanel.hidden = false;
  els.openMap.hidden = true;
  els.closeMap.hidden = false;
  mapOpen = true;
  mark("map:open-click", { mode, simulation });
  setMapStatus("正在加载排座图模块…");

  // Deliberately fire-and-forget: opening the map must never make the click
  // handler itself a long task. The bench awaits readiness separately.
  const job = (async () => {
    try {
      // The dynamic import happens here — this is the first request for the
      // map chunk. No map code exists in memory before this line runs.
      mark("map:chunk-request");
      const { createMapController } = await import("./mapview.js");
      mark("map:chunk-loaded");
      if (!mapController) {
        mapController = createMapController({
          root: els.mapRoot,
          store,
          venue,
          status: onMapStatus,
          submitSeat: (action, code) => {
            const record = store.submit(parse, { action, raw: code, source: "map" });
            showRecordStatus(record);
            return record;
          },
        });
      }
      setMapStatus("正在加载排座图…");
      await mapController.open({ mode, simulation, oneShot });
      mark("map:opened", { mode, oneShot });
      bench.ready = true;
    } catch (err) {
      setMapStatus("排座图加载失败，签到不受影响");
      bench.marks.push({ name: "map:error", t: performance.now(), detail: String(err) });
    }
  })();
  pendingOpen = job;
  return job;
}

function closeMap() {
  mapOpen = false;
  els.mapPanel.hidden = true;
  els.openMap.hidden = false;
  els.closeMap.hidden = true;
  if (mapController) mapController.close();
  mark("map:closed");
}

els.openMap.addEventListener("click", () => openMap());
els.closeMap.addEventListener("click", () => closeMap());

// Requirement 2: while the map is open, a store change repaints incrementally
// through the controller's own subscription. After a failed/empty open, the
// retry button calls open() again, which fetches fresh state and paints it.

els.zoomIn.addEventListener("click", () => mapController && mapController.chart && mapController.chart.zoomBy(1.3));
els.zoomOut.addEventListener("click", () => mapController && mapController.chart && mapController.chart.zoomBy(1 / 1.3));
els.zoomReset.addEventListener("click", () => mapController && mapController.chart && mapController.chart.resetView());

// ---- helpers ------------------------------------------------------------

async function loadVenue() {
  const res = await fetch("./fixtures/venue.json", { cache: "no-store" });
  if (!res.ok) throw new Error("venue.json failed: " + res.status);
  return res.json();
}

function safeStorage() {
  try {
    const s = window.localStorage;
    const probe = "__probe__";
    s.setItem(probe, "1");
    s.removeItem(probe);
    return s;
  } catch {
    return null; // private mode / disabled storage: still fully functional
  }
}

// Expose the open/close helpers for the bench, which drives them with real
// clicks where possible and calls this only when a click is impractical.
bench.openMap = openMap;
bench.closeMap = closeMap;
bench.setInput = (value) => {
  els.input.value = value;
};

mark("app:ready");

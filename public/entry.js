import { meteredFetch, meterSnapshot, seedFromPerformance, formatBytes } from "./meter.js";

const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(location.search);
const entryId = params.get("id");
const OFFLINE_CACHE = "lex-offline-v1";

// The offline store is imported lazily so the light reading entrance costs
// only the reading record. It is needed only when something was saved or when
// the user asks to save this entry.
let store = null;
async function getStore() {
  if (!store) store = await import("./offline-store.js");
  return store;
}
async function hasOfflineCache() {
  try {
    return await caches.has(OFFLINE_CACHE);
  } catch {
    return false;
  }
}

const state = {
  light: null,
  detail: null,
  offline: null,
  detailShown: false,
  saving: false,
};

const READING_URL = `/api/entries/${encodeURIComponent(entryId)}/reading`;
const DETAIL_URL = `/api/entries/${encodeURIComponent(entryId)}`;

const byteLen = (obj) => new TextEncoder().encode(JSON.stringify(obj)).length;

function setBanner() {
  const el = $("net-banner");
  if (!navigator.onLine) {
    el.classList.add("show");
    el.textContent = "离线状态：仅显示本机已保存的内容。未保存部分保留状态，联网后可继续。";
  } else {
    el.classList.remove("show");
  }
}

function pill(status) {
  const el = $("d-offline-pill");
  el.className = `d-offline-pill ${status}`;
  el.textContent = status === "complete" ? "可离线使用" : status === "partial" ? "部分离线 · 可重试" : "未保存离线";
}

function showRecover(text) {
  $("recover-text").textContent = text;
  $("recover").classList.add("show");
}

function hideRecover() {
  $("recover").classList.remove("show");
}

function renderMeterMini() {
  const s = meterSnapshot();
  $("meter-mini").innerHTML = "";
  const parts = [
    ["本页浏览", `${formatBytes(s.browse.bytes)} / ${s.browse.requests} 次`],
    ["离线保存", `${formatBytes(s.save.bytes)} / ${s.save.requests} 次`],
    ["缓存命中", `${s.cacheHits} 次`],
  ];
  for (const [label, value] of parts) {
    const span = document.createElement("span");
    span.append(`${label} `);
    const strong = document.createElement("strong");
    strong.textContent = value;
    span.appendChild(strong);
    $("meter-mini").appendChild(span);
  }
}

async function savedJson(kind) {
  if (!(await hasOfflineCache())) return null;
  try {
    const { getEntryRecord, getResourcesForEntry } = await getStore();
    const rec = await getEntryRecord(entryId);
    const res = (rec?.resources || []).find((r) => r.kind === kind);
    if (!res) return null;
    const records = await getResourcesForEntry(entryId);
    if (!records.find((r) => r.kind === kind)?.confirmed) return null;
    const cache = await caches.open(OFFLINE_CACHE);
    const hit = await cache.match(res.url);
    return hit ? await hit.json() : null;
  } catch {
    return null;
  }
}

async function savedAudioUrl(kind) {
  if (!(await hasOfflineCache())) return null;
  try {
    const { getEntryRecord, getResourcesForEntry } = await getStore();
    const rec = await getEntryRecord(entryId);
    const res = (rec?.resources || []).find((r) => r.kind === kind);
    if (!res) return null;
    const records = await getResourcesForEntry(entryId);
    if (!records.find((r) => r.kind === kind)?.confirmed) return null;
    const cache = await caches.open(OFFLINE_CACHE);
    const hit = await cache.match(res.url);
    return hit ? URL.createObjectURL(await hit.blob()) : null;
  } catch {
    return null;
  }
}

function renderLight(light) {
  $("d-word").textContent = light.title;
  $("d-gloss").textContent = light.reading;
  $("light-text").textContent = light.readingDetail || light.reading || "";
  document.title = `${light.title} · 词条读音`;
  const cost = light.cost;
  if (cost) {
    const total = (cost.detailBytes || 0) + (cost.wordBytes || 0) + (cost.sentenceBytes || 0);
    $("detail-cost").textContent = `预计约 ${formatBytes(total)}（详细词条 ${formatBytes(cost.detailBytes || 0)} + 音标/例句/音频 ${formatBytes((cost.wordBytes || 0) + (cost.sentenceBytes || 0))}）`;
  }
}

function renderDetail(d) {
  $("d-word").textContent = d.title;
  $("d-gloss").textContent = d.reading;
  $("d-pos").textContent = d.partOfSpeech || "";
  $("d-phonetic").textContent = d.phonetic || "";
  $("d-meaning").textContent = d.meaning || "";
  $("d-reading-detail").textContent = d.readingDetail || "";
  $("d-example").textContent = d.example || "";
  $("d-translation").textContent = d.translation || "";
  document.title = `${d.title} · 详细读音`;
}

async function loadLight() {
  if (state.light) return state.light;
  const saved = await savedJson("reading");
  if (saved) {
    state.light = saved;
    renderLight(saved);
    hideRecover();
    return saved;
  }
  try {
    const res = await meteredFetch(READING_URL);
    if (!res.ok) throw new Error(`阅读资源 ${res.status}`);
    state.light = await res.json();
    renderLight(state.light);
    hideRecover();
    return state.light;
  } catch (err) {
    $("light-text").textContent = "阅读资源暂时取不到。";
    showRecover("轻量阅读未能加载：可能离线且本条尚未保存。回到列表可选择已保存词条，联网后可重试。");
    throw err;
  }
}

async function renderAudio(detail) {
  const row = $("audio-row");
  row.innerHTML = "";
  for (const [kind, label] of [
    ["word", "单词朗读"],
    ["sentence", "例句朗读"],
  ]) {
    const info = detail.audio?.[kind];
    if (!info) continue;
    const wrap = document.createElement("div");
    wrap.className = "audio-item";
    const lbl = document.createElement("span");
    lbl.className = "a-label";
    lbl.textContent = label;
    const sizeEl = document.createElement("span");
    sizeEl.className = "a-size";
    const btn = document.createElement("button");
    btn.textContent = "播放";
    const offlineUrl = await savedAudioUrl(kind);
    sizeEl.textContent = `${formatBytes(info.bytes)}${offlineUrl ? " · 已存" : ""}`;
    if (offlineUrl) {
      btn.addEventListener("click", () => new Audio(offlineUrl).play().catch(() => {}));
    } else {
      btn.addEventListener("click", async () => {
        btn.disabled = true;
        try {
          const res = await meteredFetch(info.url);
          if (!res.ok) throw new Error(`音频 ${res.status}`);
          new Audio(URL.createObjectURL(await res.blob())).play().catch(() => {});
          $("status-line").textContent = "音频已播放（在线收听，尚未离线保存）。";
          $("status-line").className = "status-line";
        } catch (err) {
          $("status-line").textContent = `音频不可用：${err.message}（离线且未保存）`;
          $("status-line").className = "status-line error";
        } finally {
          btn.disabled = false;
          renderMeterMini();
        }
      });
    }
    wrap.append(lbl, btn, sizeEl);
    row.appendChild(wrap);
  }
}

async function showDetail({ force = false } = {}) {
  if (state.detailShown && !force) return;
  state.detailShown = true;
  let detail = await savedJson("detail");
  if (!detail) {
    try {
      const res = await meteredFetch(DETAIL_URL);
      if (!res.ok) throw new Error(`详细词条 ${res.status}`);
      detail = await res.json();
    } catch (err) {
      state.detailShown = false;
      $("status-line").textContent = `读取失败：${err.message}`;
      $("status-line").className = "status-line error";
      showRecover("详细读音暂时取不到（离线且未保存）。轻量阅读仍然可用；联网后可重试。");
      return;
    }
  }
  state.detail = detail;
  renderDetail(detail);
  $("detail-gate").style.display = "none";
  $("full-detail").classList.add("show");
  $("status-line").textContent = "详细读音已载入。";
  $("status-line").className = "status-line ok";
  await renderAudio(detail);
  renderMeterMini();
}

async function registerServiceWorker() {
  if (!("serviceWorker" in navigator)) return;
  try {
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) return;
    await navigator.serviceWorker.register("/sw.js");
  } catch (err) {
    console.warn("service worker registration failed", err);
  }
}

async function saveCurrentEntry() {
  if (state.saving) return;
  if (!state.detail) {
    $("status-line").textContent = "请先点开详细读音，再保存本条离线。";
    $("status-line").className = "status-line error";
    return;
  }
  state.saving = true;
  const btn = $("save-entry");
  const btnDetail = $("save-entry-detail");
  for (const b of [btn, btnDetail]) {
    b.disabled = true;
    b.textContent = "保存中…";
  }
  try {
    const { saveEntry, ensureShell } = await getStore();
    // Saving from here must also leave the app openable offline: register the
    // worker and cache the shell + list, same as a group save would.
    await registerServiceWorker();
    await ensureShell();
    const light = state.light || (await loadLight());
    const detail = state.detail;
    const audio = detail.audio || {};
    const resources = [
      { kind: "reading", url: READING_URL, bytes: byteLen(light) },
      { kind: "detail", url: DETAIL_URL, bytes: byteLen(detail) },
      { kind: "word", url: audio.word?.url, bytes: audio.word?.bytes || 0 },
      { kind: "sentence", url: audio.sentence?.url, bytes: audio.sentence?.bytes || 0 },
    ];
    const entry = {
      id: entryId,
      title: detail.title,
      resources,
      bytes: resources.reduce((sum, r) => sum + r.bytes, 0),
    };
    const groupId = detail.group || state.offline?.groupId || "loose";
    const result = await saveEntry(entry, groupId);
    if (result.status === "complete") {
      // Everything for this entry is now local; the save buttons say so.
      $("status-line").textContent =
        `已保存离线（完整可用）：新增 ${formatBytes(result.newBytes)}，复用 ${formatBytes(result.reusedBytes)}。`;
      $("status-line").className = "status-line ok";
    } else {
      $("status-line").textContent =
        `已保存离线（部分完成）：新增 ${formatBytes(result.newBytes)}，复用 ${formatBytes(result.reusedBytes)}。可重试补齐。`;
      $("status-line").className = "status-line error";
    }
    await loadOfflineState();
    await renderAudio(detail);
  } catch (err) {
    $("status-line").textContent = `保存失败：${err.message}。已确认部分保留，可重试。`;
    $("status-line").className = "status-line error";
  } finally {
    state.saving = false;
    const saved = state.offline?.status === "complete";
    for (const b of [btn, btnDetail]) {
      b.disabled = saved;
      b.textContent = saved ? "已离线保存" : "保存本条离线";
    }
    renderMeterMini();
  }
}

function syncSaveButtons() {
  const saved = state.offline?.status === "complete";
  for (const b of [$("save-entry"), $("save-entry-detail")]) {
    b.disabled = saved;
    b.textContent = saved ? "已离线保存" : "保存本条离线";
  }
}

async function loadOfflineState() {
  if (!(await hasOfflineCache())) {
    state.offline = { status: "none" };
    pill("none");
    syncSaveButtons();
    return state.offline;
  }
  const { entryState } = await getStore();
  state.offline = await entryState(entryId);
  pill(state.offline.status);
  syncSaveButtons();
  return state.offline;
}

$("open-detail").addEventListener("click", () => showDetail());
$("save-entry").addEventListener("click", () => saveCurrentEntry());
$("save-entry-detail").addEventListener("click", () => saveCurrentEntry());
$("retry").addEventListener("click", async () => {
  hideRecover();
  try {
    await loadLight();
    await loadOfflineState();
    if (state.detailShown) await showDetail({ force: true });
  } catch {
    /* recovery text already updated */
  }
});
window.addEventListener("online", () => {
  setBanner();
  hideRecover();
});
window.addEventListener("offline", setBanner);

async function boot() {
  seedFromPerformance();
  setBanner();
  if (!entryId) {
    $("light-text").textContent = "缺少词条 id。";
    return;
  }
  await loadOfflineState();
  try {
    await loadLight();
  } catch {
    /* recovery UI already shown */
  }
  // Saved entries open fully from the local cache, no network.
  if (state.offline?.status === "complete") await showDetail();
  renderMeterMini();
}

window.__lexiconEntry = {
  snapshot: () => ({ meter: meterSnapshot(), offline: state.offline, online: navigator.onLine }),
  ready: false,
  lightReady: false,
};

boot().finally(() => {
  window.__lexiconEntry.ready = true;
});

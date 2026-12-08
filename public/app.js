import { meterState, resetMeter, seedFromPerformance, meteredFetch, formatBytes, meterSnapshot } from "./meter.js";

const $ = (id) => document.getElementById(id);
const OFFLINE_CACHE = "lex-offline-v1";

// The offline store (IndexedDB helpers, ~14 KB) is imported lazily: a cold
// reading visit never has saved data, so it must not pay for it.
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
  reading: null,
  offline: {},
  cache: null,
  jobs: new Map(),
  outcomes: new Map(), // groupId -> last save outcome, survives re-render
  swRegistered: false,
};

seedFromPerformance();

function setBanner() {
  const el = $("net-banner");
  if (!navigator.onLine) {
    el.classList.add("show");
    el.textContent = "离线状态：下面标为「可离线」的词条及其音频都能打开；其它条目保留状态，联网后可继续。";
  } else {
    el.classList.remove("show");
  }
}

// Registered only on the first offline save, so a cold browse never pays for
// service-worker install or activation.
async function ensureServiceWorker() {
  if (state.swRegistered) return;
  if (!("serviceWorker" in navigator)) return;
  try {
    // An already-registered worker (or one currently installing/activating) is
    // reused as-is; registering again would re-fetch sw.js on every save.
    const existing = await navigator.serviceWorker.getRegistration();
    if (existing) {
      state.swRegistered = true;
      return;
    }
    await navigator.serviceWorker.register("/sw.js");
    await navigator.serviceWorker.ready;
    state.swRegistered = true;
  } catch (err) {
    console.warn("service worker registration failed", err);
  }
}

function renderMeter() {
  const browse = meterState.browse;
  const save = meterState.save;
  const peak = Math.max(browse.bytes, save.bytes, 1);
  $("browse-num").textContent = `${browse.requests} 次 · ${formatBytes(browse.bytes)}`;
  $("save-num").textContent = `${save.requests} 次 · ${formatBytes(save.bytes)}`;
  $("browse-bar").style.width = `${Math.round((browse.bytes / peak) * 100)}%`;
  $("save-bar").style.width = `${Math.round((save.bytes / peak) * 100)}%`;
  $("browse-note").textContent = meterState.cacheHits ? `缓存命中 ${meterState.cacheHits} 次` : "—";
  for (const kind of ["manifest", "detail", "word", "sentence", "shell", "reading"]) {
    const cell = document.querySelector(`[data-kind="${kind}"]`);
    if (cell) cell.textContent = formatBytes(save.byKind[kind] || 0);
  }
  document.body.dataset.meter = JSON.stringify(meterSnapshot());
}

async function renderCache() {
  if (!(await hasOfflineCache())) {
    $("cache-shell").textContent = "—";
    $("cache-detail").textContent = "—";
    $("cache-audio").textContent = "—";
    $("cache-total").textContent = "0 B";
    state.cache = { totalBytes: 0, totalResources: 0, categories: null };
    document.body.dataset.cache = JSON.stringify(state.cache);
    return;
  }
  const { measureCache } = await getStore();
  try {
    state.cache = await measureCache();
  } catch (err) {
    console.warn("cache measure failed", err);
    return;
  }
  const cat = state.cache.categories;
  $("cache-shell").textContent = `${cat.shell.resources + cat.reading.resources} 项 · ${formatBytes(cat.shell.bytes + cat.reading.bytes)}`;
  $("cache-detail").textContent = `${cat.detail.resources} 项 · ${formatBytes(cat.detail.bytes)}`;
  $("cache-audio").textContent = `${cat.audio.resources} 项 · ${formatBytes(cat.audio.bytes)}`;
  $("cache-total").textContent = formatBytes(state.cache.totalBytes);
  document.body.dataset.cache = JSON.stringify(state.cache);
}

function setProgress(groupId, text, ratio) {
  state.outcomes.set(groupId, { text, ratio });
  const card = document.querySelector(`[data-group-id="${groupId}"]`);
  if (!card) return;
  const el = card.querySelector('[data-role="progress"]');
  el.innerHTML = "";
  el.appendChild(document.createTextNode(text));
  if (ratio != null) {
    const bar = document.createElement("div");
    bar.className = "bar";
    const fill = document.createElement("span");
    fill.style.width = `${Math.round(ratio * 100)}%`;
    bar.appendChild(fill);
    el.appendChild(bar);
  }
}

async function render() {
  const lib = $("library");
  if (!state.reading) return;

  // Only look up saved state when something was ever saved.
  let groupRecords = new Map();
  if (await hasOfflineCache()) {
    const { offlineSummary, getAllGroupRecords } = await getStore();
    state.offline = await offlineSummary();
    groupRecords = new Map((await getAllGroupRecords()).map((g) => [g.groupId, g]));
  } else {
    state.offline = {};
  }
  const offline = state.offline;

  lib.innerHTML = "";
  for (const group of state.reading.groups) {
    const entries = state.reading.entries.filter((e) => e.group === group.id);
    const complete = entries.filter((e) => offline[e.id]?.status === "complete").length;
    const partial = entries.filter((e) => offline[e.id]?.status === "partial").length;
    const record = groupRecords.get(group.id);

    const card = document.createElement("section");
    card.className = "group";
    card.dataset.groupId = group.id;
    card.dataset.entryCount = String(entries.length);

    const head = document.createElement("div");
    head.className = "group-head";
    head.innerHTML = `
      <div>
        <div class="group-title"></div>
        <div class="group-meta" data-role="group-meta"></div>
      </div>
      <div class="save-controls">
        <button class="btn" data-role="save"></button>
        <button class="btn stop" data-role="stop" hidden>停止</button>
        <button class="btn secondary" data-role="clear" hidden>清除本组</button>
      </div>
      <div class="progress" data-role="progress"></div>
    `;
    head.querySelector(".group-title").textContent = group.name;
    head.querySelector('[data-role="group-meta"]').textContent =
      `${entries.length} 条 · 已离线 ${complete} 条${partial ? ` · 部分可用 ${partial}` : ""}`;

    const saveBtn = head.querySelector('[data-role="save"]');
    const stopBtn = head.querySelector('[data-role="stop"]');
    const clearBtn = head.querySelector('[data-role="clear"]');
    const groupComplete = record && complete === entries.length;
    saveBtn.textContent = groupComplete ? "已完成离线" : record ? "重试缺失" : "保存离线";
    saveBtn.disabled = Boolean(groupComplete);
    if (record) {
      clearBtn.hidden = false;
      clearBtn.addEventListener("click", () => clearGroup(group.id));
    }
    saveBtn.addEventListener("click", () => runGroupSave(group.id, record ? "resume" : "start"));
    stopBtn.addEventListener("click", () => state.jobs.get(group.id)?.abort());

    const outcome = state.outcomes.get(group.id);
    if (outcome) {
      const progress = head.querySelector('[data-role="progress"]');
      progress.textContent = outcome.text;
      if (outcome.ratio != null) {
        const bar = document.createElement("div");
        bar.className = "bar";
        const fill = document.createElement("span");
        fill.style.width = `${Math.round(outcome.ratio * 100)}%`;
        bar.appendChild(fill);
        progress.appendChild(bar);
      }
    }

    const list = document.createElement("ul");
    list.className = "entries";
    for (const e of entries) {
      const st = offline[e.id];
      const status = st?.status || "none";
      const row = document.createElement("li");
      row.className = "entry-row";
      row.dataset.entryId = e.id;
      const label = status === "complete" ? "可离线" : status === "partial" ? "部分可用" : "在线可读";
      const size = st?.totalBytes
        ? `${formatBytes(st.confirmedBytes || 0)} / ${formatBytes(st.totalBytes)}`
        : "";
      row.innerHTML = `
        <span class="dot ${status === "complete" ? "complete" : status === "partial" ? "partial" : "pending"}"></span>
        <span class="entry-main">
          <a class="entry-title" href="/entry.html?id=${encodeURIComponent(e.id)}"></a>
          <span class="entry-gloss"></span>
        </span>
        <span class="entry-side">
          <span class="state ${status === "complete" ? "complete" : status === "partial" ? "partial" : "pending"}">${label}</span>
          <span>${size}</span>
        </span>
      `;
      row.querySelector(".entry-title").textContent = e.title;
      row.querySelector(".entry-gloss").textContent = e.reading;
      list.appendChild(row);
    }

    card.append(head, list);
    lib.appendChild(card);
  }

  renderMeter();
  await renderCache();
}

async function runGroupSave(groupId, mode) {
  const card = document.querySelector(`[data-group-id="${groupId}"]`);
  if (!card) return;
  const saveBtn = card.querySelector('[data-role="save"]');
  const stopBtn = card.querySelector('[data-role="stop"]');
  const clearBtn = card.querySelector('[data-role="clear"]');
  const total = Number(card.dataset.entryCount) || 1;
  const { saveGroup, offlineSummary } = await getStore();

  await ensureServiceWorker();

  const controller = new AbortController();
  state.jobs.set(groupId, controller);
  saveBtn.disabled = true;
  stopBtn.hidden = false;
  clearBtn.hidden = true;

  // Bytes already confirmed before this run, to report reuse honestly.
  const before = await offlineSummary();
  const reused = Object.entries(before)
    .filter(([, st]) => st.groupId === groupId)
    .reduce((n, [, st]) => n + (st.confirmedBytes || 0), 0);

  let done = 0;
  const started = performance.now();
  try {
    const result = await saveGroup(groupId, {
      signal: controller.signal,
      onProgress: (ev) => {
        if (ev.type === "entry-start") {
          setProgress(groupId, `正在保存 ${ev.title}（${done + 1}/${total}）`, done / total);
        } else if (ev.type === "entry") {
          done += 1;
          const tag = ev.status === "partial" ? "（部分）" : "";
          setProgress(groupId, `已确认 ${ev.title}${tag} · ${formatBytes(ev.newBytes)} 新增`, done / total);
        }
      },
    });
    const elapsed = ((performance.now() - started) / 1000).toFixed(1);
    const newBytes = result.results.reduce((n, r) => n + r.newBytes, 0);
    setProgress(
      groupId,
      `保存完成：${result.results.length} 条 · 新增 ${formatBytes(newBytes)} · 复用 ${formatBytes(reused)} · ${elapsed}s`,
      1
    );
    state.lastSave = {
      groupId,
      mode,
      entries: result.results.length,
      newBytes,
      reusedBytes: result.results.reduce((n, r) => n + r.reusedBytes, 0),
      elapsedMs: Math.round(performance.now() - started),
    };
  } catch (err) {
    if (err?.name === "AbortError" || controller.signal.aborted) {
      setProgress(groupId, "已中断：已确认的资源保留，点「重试缺失」只会补齐缺的部分。", null);
      state.lastSave = { groupId, mode, aborted: true, completedEntries: done, startedAt: started };
    } else {
      setProgress(groupId, `保存失败：${err.message}。已确认部分保留，可重试。`, null);
      state.lastSave = { groupId, mode, failed: err.message, completedEntries: done };
    }
  } finally {
    state.jobs.delete(groupId);
    saveBtn.disabled = false;
  }
  await render();
}

async function clearGroup(groupId) {
  const { clearGroupData } = await getStore();
  await clearGroupData(groupId);
  await render();
}

$("refresh-cache").addEventListener("click", async () => {
  await renderCache();
  renderMeter();
});

$("clear-all").addEventListener("click", async () => {
  if (!confirm("将清空本机保存的离线词条、音频与离线入口。继续？")) return;
  const store = await getStore();
  await store.clearAllOffline();
  if ("serviceWorker" in navigator) {
    for (const reg of await navigator.serviceWorker.getRegistrations()) await reg.unregister();
  }
  state.swRegistered = false;
  resetMeter();
  await render();
});

window.addEventListener("online", () => {
  setBanner();
  render();
});
window.addEventListener("offline", setBanner);

async function fetchReading() {
  try {
    const res = await meteredFetch("/api/reading");
    if (!res.ok) throw new Error(`reading ${res.status}`);
    return await res.json();
  } catch (err) {
    const cache = await caches.open(OFFLINE_CACHE);
    const hit = await cache.match("/api/reading");
    if (hit) return await hit.json();
    throw err;
  }
}

async function boot() {
  setBanner();
  try {
    state.reading = await fetchReading();
    $("header-meta").textContent = `${state.reading.groups.length} 组 · ${state.reading.entries.length} 条`;
  } catch (err) {
    $("library").innerHTML = "";
    const banner = document.createElement("div");
    banner.className = "net-banner show";
    banner.textContent = `阅读列表暂时取不到（${err.message}）。若本机有已保存的词条，请联网后刷新。`;
    $("library").appendChild(banner);
    return;
  }
  await render();
}

window.__lexicon = {
  snapshot: () => ({
    meter: meterSnapshot(),
    cache: state.cache,
    offline: state.offline,
    lastSave: state.lastSave,
    online: navigator.onLine,
  }),
  resetMeter,
  ready: false,
};

boot().finally(() => {
  window.__lexicon.ready = true;
});

// 主控制器：把选点代次、切片按需加载、三视图同步、审计与改正单重绘接起来。
import './styles.css';
import type { AuditSample, ChunkData, NoticeRecord, Selection } from './types';
import { Coordinator, type ResolvedPoint } from './lib/coordinator';
import { MapView } from './lib/mapView';
import { SectionView } from './lib/sectionView';

const coord = new Coordinator();
const $ = <T extends HTMLElement>(id: string): T => document.getElementById(id) as T;
const $$ = <T extends HTMLElement>(sel: string): T => document.querySelector(sel) as T;

let mapView: MapView;
let sectionView: SectionView;
let sectionChunks: ChunkData[] = [];

// 供 Playwright 读取同次运行的真实指标（不靠界面回显）
export interface AppApi {
  selectAt: (index: number, source?: string) => void;
  getAudit: () => AuditSample[];
  clearAudit: () => void;
  getSelection: () => Selection;
  getMode: () => 'live' | 'pinned';
  getNotices: () => NoticeRecord[];
  getHash: () => string;
  getStore: () => {
    staleDropped: number;
    chunksLoaded: number;
    bytesLoaded: number;
    noticesApplied: number;
    noticeTotal: number;
  };
  pin: () => string;
  unpin: () => void;
  switchLine: (l: number) => void;
  switchVoyage: (v: number) => void;
  dataLayerAt: (
    line: number,
    voyage: number,
    index: number,
  ) => { version: number; offset: number; pointId: number };
  screenOfWorld: (x: number, y: number) => { x: number; y: number };
  worldOfScreen: (sx: number, sy: number) => { x: number; y: number };
}

declare global {
  interface Window {
    app: AppApi;
  }
}

async function boot(): Promise<void> {
  await coord.init();
  const store = coord.store;

  // 下拉框
  const lineSelect = $<HTMLSelectElement>('lineSelect');
  const voyageSelect = $<HTMLSelectElement>('voyageSelect');
  store.manifest.lines.forEach((l, i) => {
    lineSelect.add(new Option(l.name, String(i)));
  });
  store.manifest.voyages.forEach((v) => {
    voyageSelect.add(new Option(v.name, String(v.id)));
  });
  lineSelect.value = String(coord.selection.line);
  voyageSelect.value = String(coord.selection.voyage);
  lineSelect.addEventListener('change', () => coord.switchLine(Number(lineSelect.value)));
  voyageSelect.addEventListener('change', () => coord.switchVoyage(Number(voyageSelect.value)));

  mapView = new MapView(
    $<HTMLCanvasElement>('mapCanvas'),
    store,
    () => coord.selection.line,
    (wx, wy) => handleMapPick(wx, wy),
  );
  sectionView = new SectionView($<HTMLCanvasElement>('sectionCanvas'), store);

  // 选点请求：唯一入口，所有来源（点击/键盘/压测 API）都走这里
  coord.requestEvents.on(({ reqId, selection }) => {
    lineSelect.value = String(selection.line);
    voyageSelect.value = String(selection.voyage);
    void loadAndRender(reqId, selection, 'request');
  });

  coord.viewEvents.on(() => {
    sectionChunks = [];
  });

  // 改正单：实时视图仅当落点涉及当前测线的断面窗口时才重绘；
  // 12 份/秒全部照收、照记账、照更新版本表，无关区段不浪费渲染。
  // 固定视图纹丝不动。
  coord.noticeEvents.on((n) => {
    if (coord.isPinned) return;
    if (n.line !== coord.selection.line) return;
    const segStart = n.seg * store.p.segPoints;
    const inWindow =
      coord.selection.index >= segStart - sectionView.windowPoints &&
      coord.selection.index < segStart + store.p.segPoints + sectionView.windowPoints;
    if (!inWindow) return;
    const reqId = coord.beginRefresh('notice');
    void loadAndRender(reqId, coord.selection, 'notice');
    updateTransferStats();
  });

  coord.syncEvents.on(({ point }) => {
    renderReadings(point);
    renderAudit();
  });

  $('pinBtn').addEventListener('click', () => {
    coord.pinCurrent();
    refreshModeBanner();
  });
  $('unpinBtn').addEventListener('click', () => {
    coord.unpin();
    refreshModeBanner();
  });
  $('exportAudit').addEventListener('click', () => {
    const blob = new Blob([JSON.stringify(coord.audit, null, 2)], { type: 'application/json' });
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'sync-audit.json';
    a.click();
  });
  $('copyLink').addEventListener('click', async () => {
    await navigator.clipboard.writeText(location.href);
  });
  $('rawBtn').addEventListener('click', async () => {
    const raw = await store.fetchRaw(coord.selection.line, coord.selection.voyage);
    alert(`已下载原始深度 ${raw.length} 个 Float32（普通浏览不会自动拉取）`);
    updateTransferStats();
  });
  $('echoBtn').addEventListener('click', async () => {
    const buf = await store.fetchEcho(coord.selection.line, coord.selection.voyage);
    alert(`已下载模拟原始回波 ${buf.byteLength} 字节（仅手动触发）`);
    updateTransferStats();
  });

  // 键盘沿线移动（压测可用 20Hz 调 selectAt）
  window.addEventListener('keydown', (e) => {
    const step = e.shiftKey ? 100 : 1;
    if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') {
      const dir = e.key === 'ArrowRight' ? step : -step;
      selectAt(coord.selection.index + dir, 'keyboard');
    }
  });

  window.app = {
    /** 压测/自动化入口：按沿线点号选点 */
    selectAt: (index: number, source = 'api') => selectAt(index, source),
    getAudit: () => coord.audit.slice(),
    clearAudit: () => coord.clearAudit(),
    getSelection: () => ({ ...coord.selection }),
    getMode: () => coord.mode,
    getNotices: () => store.notices.slice(),
    getHash: () => location.hash,
    getStore: () => ({
      staleDropped: store.staleDropped,
      chunksLoaded: store.chunksLoaded,
      bytesLoaded: store.bytesLoaded,
      noticesApplied: store.notices.length,
      noticeTotal: store.noticeTotal,
    }),
    pin: () => coord.pinCurrent(),
    unpin: () => coord.unpin(),
    switchLine: (l: number) => coord.switchLine(l),
    switchVoyage: (v: number) => coord.switchVoyage(v),
    /** 独立核对用：按点号直接返回数据层版本/深度，绕过界面状态 */
    dataLayerAt: (line: number, voyage: number, index: number) => {
      const version = store.effectiveVersionAt(line, index, voyage);
      const seg = Math.floor(index / store.p.segPoints);
      const offset =
        version === 0 ? 0 : store.corrections[line][store.offsetIndex(seg, version, voyage)];
      return { version, offset, pointId: coord.computePointId({ line, voyage, index }) };
    },
    /** 测试辅助：世界坐标 → 平面图 CSS 像素 */
    screenOfWorld: (x: number, y: number) => mapView.screenOfWorld(x, y),
    worldOfScreen: (sx: number, sy: number) => mapView.worldOfScreen(sx, sy),
  } as AppApi;

  refreshModeBanner();
  // 冷开：触发首个选点同步（hash 里可能带固定链接）
  coord.requestSelection(coord.selection, 'boot');
  updateTransferStats();
}

function selectAt(index: number, source: string): void {
  const sel: Selection = { ...coord.selection, index };
  coord.requestSelection(sel, source);
}

function handleMapPick(wx: number, wy: number): void {
  const tolerance = mapView.screenToWorldPixels(18);
  const idx = coord.pickOnCurrentLine(wx, wy, tolerance);
  const hint = $('mapHint');
  if (idx === null) {
    hint.textContent = '点击位置离当前测线过远：不会用另一条测线的点替换。可用顶部下拉切换测线。';
    return;
  }
  hint.textContent = '';
  selectAt(idx, 'map-click');
}

/** 加载选点所需切片与断面窗口切片，代次不符则整体放弃 */
async function loadAndRender(reqId: number, selection: Selection, _trigger: string): Promise<void> {
  const store = coord.store;
  const gen = coord.gen;
  const { line, voyage, index } = selection;
  const centerChunk = store.chunkOfIndex(index);
  const half = Math.floor(sectionView.windowPoints / 2 / store.p.chunkPoints) + 1;
  const loChunk = Math.max(0, centerChunk - half);
  const hiChunk = Math.min(store.p.chunkPerLine - 1, centerChunk + half);

  const needed: number[] = [];
  for (let c = loChunk; c <= hiChunk; c++) needed.push(c);
  const cold = needed.some((c) => !isCached(line, voyage, c));

  const loaded: ChunkData[] = [];
  for (const c of needed) {
    if (!store.isChunkAvailable(line, c)) continue; // 缺测切片不请求
    const data = await store.fetchChunk(line, voyage, c, gen);
    if (gen !== coord.gen) return; // 迟到响应丢弃（刷新不换代，不受影响）
    if (data) loaded.push(data);
  }
  sectionChunks = loaded.sort((a, b) => a.chunk - b.chunk);
  sectionView.setChunks(sectionChunks);

  let center: ChunkData | null = null;
  if (store.isChunkAvailable(line, centerChunk)) {
    center = (await store.fetchChunk(line, voyage, centerChunk, gen)) ?? null;
    if (gen !== coord.gen) return;
  }
  const point: ResolvedPoint | null = coord.resolve(reqId, center, cold);
  if (!point) return;
  mapView.draw(point);
  sectionView.draw(point);
}

function isCached(line: number, voyage: number, chunk: number): boolean {
  return sectionChunks.some((c) => c.line === line && c.voyage === voyage && c.chunk === chunk);
}

function renderReadings(point: ResolvedPoint): void {
  const tbody = $$<HTMLTableSectionElement>('#readingsTable tbody');
  const store = coord.store;
  const sel = point.selection;
  const lineName = store.manifest.lines[sel.line].name;
  const voyageName = store.manifest.voyages[sel.voyage].name;
  const rows: [string, string][] = [
    ['点号（三视图一致）', String(point.pointId)],
    ['所属测线', `${lineName} (L${sel.line})`],
    ['航次', voyageName],
    ['沿线点序号', String(sel.index)],
    ['沿线距离 s', `${point.s.toFixed(3)} m`],
    ['平面坐标 X / Y', `${point.x.toFixed(3)} / ${point.y.toFixed(3)}`],
    ['原始深度', point.rawDepth === null ? '—（缺测）' : `${point.rawDepth.toFixed(4)} m`],
    [
      '生效改正版本',
      point.effectiveVersion === 0 ? '—（区段未到）' : `v${point.effectiveVersion}${coord.isPinned ? '（固定）' : '（实时最新）'}`,
    ],
    ['改正偏移', point.correctionOffset === 0 ? '0.0000 m' : `${point.correctionOffset.toFixed(4)} m`],
    [
      '生效深度',
      point.effectiveDepth === null
        ? '<span class="bad">缺测：等待该区段改正单</span>'
        : `<b>${point.effectiveDepth.toFixed(4)} m</b>`,
    ],
    ['视图模式', coord.isPinned ? '固定复核（版本冻结）' : '实时最新'],
  ];
  tbody.innerHTML = rows.map(([k, v]) => `<tr><td>${k}</td><td>${v}</td></tr>`).join('');

  // 同点另一航次对照：按另一航次的切片独立取数（同 s 两航次读数不同）
  const otherVoyage = sel.voyage === 0 ? 1 : 0;
  const otherVersion = store.effectiveVersionAt(sel.line, sel.index, otherVoyage);
  const cmp = $$<HTMLTableSectionElement>('#compareTable tbody');
  const seg = Math.floor(sel.index / store.p.segPoints);
  const otherOffset =
    otherVersion === 0 ? 0 : store.corrections[sel.line][store.offsetIndex(seg, otherVersion, otherVoyage)];
  cmp.innerHTML = `
    <tr><td>对照航次</td><td>${store.manifest.voyages[otherVoyage].name}</td></tr>
    <tr><td>同位置点号</td><td>${coord.computePointId({ line: sel.line, voyage: otherVoyage, index: sel.index })}</td></tr>
    <tr><td>对照生效版本</td><td>${otherVersion === 0 ? '—（缺测）' : `v${otherVersion}`}</td></tr>
    <tr><td>对照偏移</td><td>${otherOffset.toFixed(4)} m</td></tr>
    <tr><td>对照生效深度</td><td id="otherDepthCell">取数中…</td></tr>`;
  void (async () => {
    const cell = document.getElementById('otherDepthCell');
    if (!cell || otherVersion === 0) {
      if (cell) cell.textContent = '—（缺测）';
      return;
    }
    const gen = coord.gen;
    const ch = store.chunkOfIndex(sel.index);
    const data = await store.fetchChunk(sel.line, otherVoyage, ch, gen);
    if (gen !== coord.gen || !data) return;
    const i = sel.index - ch * store.p.chunkPoints;
    if (cell) cell.textContent = `${(data.depths[i] + otherOffset).toFixed(4)} m`;
  })();
}

function renderAudit(): void {
  const stats = $('auditStats');
  const samples = coord.audit;
  const warm = samples.filter((s) => !s.cold);
  const sorted = warm.map((s) => s.latencyMs).sort((a, b) => a - b);
  const p95 = sorted.length ? sorted[Math.floor(sorted.length * 0.95)] : 0;
  const mean = sorted.length ? sorted.reduce((a, b) => a + b, 0) / sorted.length : 0;
  stats.innerHTML = `
    <span>样本 <b>${samples.length}</b></span>
    <span>热路径 p95 <b class="${p95 <= 120 ? 'good' : 'bad'}">${p95.toFixed(1)} ms</b></span>
    <span>热路径均值 <b>${mean.toFixed(1)} ms</b></span>
    <span>冷取次数 <b>${samples.filter((s) => s.cold).length}</b></span>
    <span>迟到丢弃 <b>${coord.store.staleDropped}</b></span>
    <span>已加载切片 <b>${coord.store.chunksLoaded}</b></span>`;

  const tbody = $$<HTMLTableSectionElement>('#auditTable tbody');
  const tail = samples.slice(-25).reverse();
  tbody.innerHTML = tail
    .map((s: AuditSample) =>
      [
        `<tr>`,
        `<td>${s.reqId}</td>`,
        `<td class="${s.latencyMs <= 120 ? 'good' : 'bad'}">${s.latencyMs.toFixed(1)}</td>`,
        `<td>${s.source}</td>`,
        `<td>${s.mode}</td>`,
        `<td>${s.pointId}</td>`,
        `<td>${s.effectiveVersion ?? '缺'}</td>`,
        `<td>${s.effectiveDepth === null ? '缺测' : s.effectiveDepth.toFixed(3)}</td>`,
        `<td>${s.cold ? '是' : ''}</td>`,
        `<td>${s.staleDropped}</td>`,
        `</tr>`,
      ].join(''),
    )
    .join('');
}

function refreshModeBanner(): void {
  const banner = $('modeBanner');
  if (coord.isPinned && coord.pinned) {
    banner.hidden = false;
    $('pinBtn').hidden = true;
    $('unpinBtn').hidden = false;
    const d = new Date(coord.pinned.pinnedAt).toLocaleTimeString();
    $('pinMeta').textContent =
      `固化于 ${d}，已收改正单 ${coord.pinned.noticeCount} 份，链接内含全线段版本表。`;
  } else {
    banner.hidden = true;
    $('pinBtn').hidden = false;
    $('unpinBtn').hidden = true;
  }
}

async function updateTransferStats(): Promise<void> {
  // ResourceTiming：实际网络传输量核对（含压缩后传输大小）
  const entries = performance.getEntriesByType('resource') as PerformanceResourceTiming[];
  let transfer = 0;
  let decoded = 0;
  const files: string[] = [];
  for (const e of entries) {
    transfer += e.transferSize || 0;
    decoded += e.decodedBodySize || 0;
    files.push(e.name.split('/data/').pop()?.split('?')[0] ?? e.name);
  }
  const box = $('transferBox');
  box.innerHTML = `实际传输（ResourceTiming）：<b>${(transfer / 1024).toFixed(1)} KiB</b>
    （解码后 ${(decoded / 1024).toFixed(1)} KiB）· 切片 ${coord.store.chunksLoaded} 个
    · 回波/原始深度仅在手动点击后出现：${files.some((f) => f.startsWith('echoes') || f.startsWith('raw')) ? '已手动下载' : '未下载'}`;
}

boot().catch((err) => {
  console.error(err);
  document.body.insertAdjacentHTML('afterbegin', `<pre style="color:#ff7b72;padding:16px">${String(err)}</pre>`);
});
